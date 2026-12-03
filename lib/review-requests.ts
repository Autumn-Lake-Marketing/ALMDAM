import "server-only";

import { buildAuditSummary, logAudit } from "./audit";
import { isAppRole, type AppRole } from "./auth-rules";
import type { Access } from "./access-grant-rules";
import { db } from "./db";
import { getFeatureFlags } from "./feature-flags";
import { notify } from "./notifications";
import { dedupeKey } from "./notification-rules";
import { isMissingRelation } from "./pg-errors";
import { parsePurgedAt } from "./rejected-purge";
import { decideReview, type DecisionOutcome } from "./review-decisions";
import { reviewTransition } from "./mcp-review-rules";
import {
  askPersonName,
  canAskForReview,
  canBeAskedToReview,
  reviewAskState,
  sortReviewAsks,
  type ReviewAskView,
  parseReviewText,
  REVIEW_COMMENT_MAX,
  REVIEW_MESSAGE_MAX,
  REVIEW_REQUESTS_MIGRATION_MESSAGE,
  requestActionAllowed,
  reviewRequestTargetOk,
  type RequestAction,
  type ReviewRequestOutcome,
  type ReviewRequestRow,
} from "./review-request-rules";

export type { ReviewRequestRow } from "./review-request-rules";

/**
 * Per-file review requests (decisions of Oct 25, 2026, item 9). Rules and wording live in
 * lib/review-request-rules.ts. Tables: supabase/migrations/20261025120200_review_requests.sql.
 * Before that migration every read is empty and asking says to apply it.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const ROW_SELECT = `select r.id::text as id, r.asset_id::text as asset_id, r.reviewer_user_id::text as reviewer_user_id,
          r.reviewer_email, r.requested_by_user_id::text as requested_by_user_id, r.requested_by_email,
          r.message, r.status, r.outcome, r.created_at::text as created_at, r.closed_at::text as closed_at,
          r.closed_by_email,
          coalesce((select json_agg(json_build_object('id', c.id::text, 'author_email', c.author_email, 'body', c.body,
                                                      'created_at', c.created_at::text) order by c.created_at, c.id)
                      from asset_library.review_request_comments c where c.request_id = r.id), '[]'::json) as comments
     from asset_library.review_requests r`;

/**
 * Requests on one file, newest first. People who can ask for reviews see every request; anyone
 * else sees only the ones that ask them. [] before the migration.
 */
export async function listReviewRequestsForAsset(assetId: string, viewer: Access & { id: string }): Promise<ReviewRequestRow[]> {
  if (!UUID_RE.test(assetId)) return [];
  const all = canAskForReview(viewer);
  try {
    const { rows } = await db().query<ReviewRequestRow>(
      `${ROW_SELECT}
        where r.asset_id = $1::uuid ${all ? "" : "and r.reviewer_user_id = $2::uuid"}
        order by r.created_at desc, r.id desc
        limit 50`,
      all ? [assetId] : [assetId, viewer.id],
    );
    return rows;
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

/**
 * The Review queue's view of requests on these files (Oct 27, 2026, item 4), by file id: who was
 * asked, by whom, when, and whether they answered, open requests first. Only for people who can
 * ask for reviews (Approvers and Admins with the Review queue); {} for anyone else and before the
 * migration. Names are display names (read through to_jsonb, so this works before the display
 * name migration too), else the part of the email before the @.
 */
export async function reviewAsksForAssets(
  assetIds: readonly string[],
  viewer: Access,
): Promise<Record<string, ReviewAskView[]>> {
  const ids = [...new Set(assetIds.filter((id) => UUID_RE.test(id)))];
  if (ids.length === 0 || !canAskForReview(viewer)) return {};
  type Row = Pick<ReviewRequestRow, "id" | "asset_id" | "reviewer_email" | "requested_by_email" | "status" | "outcome" | "created_at" | "closed_at"> & {
    reviewer_name: string | null;
    asker_name: string | null;
    comments: { author_email: string; created_at: string }[];
  };
  try {
    const { rows } = await db().query<Row>(
      `select r.id::text as id, r.asset_id::text as asset_id, r.reviewer_email, r.requested_by_email,
              r.status, r.outcome, r.created_at::text as created_at, r.closed_at::text as closed_at,
              to_jsonb(ru)->>'display_name' as reviewer_name,
              to_jsonb(au)->>'display_name' as asker_name,
              coalesce((select json_agg(json_build_object('author_email', c.author_email, 'created_at', c.created_at::text)
                                        order by c.created_at, c.id)
                          from asset_library.review_request_comments c where c.request_id = r.id), '[]'::json) as comments
         from asset_library.review_requests r
         left join asset_library.app_users ru on ru.id = r.reviewer_user_id
         left join asset_library.app_users au on au.id = r.requested_by_user_id
        where r.asset_id = any($1::uuid[])
        order by r.created_at desc, r.id desc
        limit 500`,
      [ids],
    );
    const out: Record<string, ReviewAskView[]> = {};
    for (const row of rows) {
      const { state, answeredAt } = reviewAskState(row);
      (out[row.asset_id] ??= []).push({
        id: row.id,
        assetId: row.asset_id,
        reviewer: askPersonName(row.reviewer_name, row.reviewer_email),
        askedBy: askPersonName(row.asker_name, row.requested_by_email),
        askedAt: row.created_at,
        state,
        answeredAt,
      });
    }
    for (const id of Object.keys(out)) out[id] = sortReviewAsks(out[id]);
    return out;
  } catch (error) {
    if (isMissingRelation(error)) return {};
    throw error;
  }
}

export async function getReviewRequest(id: string): Promise<ReviewRequestRow | null> {
  if (!UUID_RE.test(id)) return null;
  try {
    const { rows } = await db().query<ReviewRequestRow>(`${ROW_SELECT} where r.id = $1::uuid`, [id]);
    return rows[0] ?? null;
  } catch (error) {
    if (isMissingRelation(error)) return null;
    throw error;
  }
}

/** Whether the review request tables exist. */
export async function reviewRequestsReady(): Promise<boolean> {
  try {
    await db().query(`select 1 from asset_library.review_requests limit 1`);
    return true;
  } catch (error) {
    if (isMissingRelation(error)) return false;
    throw error;
  }
}

export type ReviewCandidate = { id: string; email: string; role: AppRole };

/** People who can be asked to review: active, not Guests, not the person asking. */
export async function listReviewCandidates(exceptUserId: string): Promise<ReviewCandidate[]> {
  const { rows } = await db().query<{ id: string; email: string; role: string; active: boolean }>(
    `select id::text as id, email, role::text as role, active
       from asset_library.app_users
      where active and id <> $1::uuid
      order by email`,
    [exceptUserId],
  );
  return rows.flatMap((row) =>
    isAppRole(row.role) && canBeAskedToReview({ role: row.role, active: row.active }) ? [{ id: row.id, email: row.email, role: row.role }] : [],
  );
}

type Actor = Access & { id: string; email: string };

export type ReviewRequestResult =
  | { ok: true; request: ReviewRequestRow | null }
  | { ok: false; status: number; error: string; blockers?: string[] };

function refuse(status: number, error: string, blockers?: string[]): ReviewRequestResult {
  return blockers ? { ok: false, status, error, blockers } : { ok: false, status, error };
}

type AssetState = { id: string; filename: string; status: string; purged: boolean };

async function assetState(assetId: string): Promise<AssetState | null> {
  if (!UUID_RE.test(assetId)) return null;
  const { rows } = await db().query<{ id: string; filename: string; status: string; purged_at: string | null }>(
    `select id::text as id, filename, status::text as status, (to_jsonb(a)->>'purged_at') as purged_at
       from asset_library.assets a where id = $1::uuid`,
    [assetId],
  );
  const row = rows[0];
  return row ? { id: row.id, filename: row.filename, status: row.status, purged: Boolean(parsePurgedAt(row.purged_at)) } : null;
}

/**
 * An Approver or Admin asks one person to review one file. Refused for anyone else, for a file that
 * is not waiting for review, for Guests, inactive people, and oneself, and when that person already
 * has an open request on the file. The person gets a bell notice with a Review button.
 */
export async function createReviewRequest(input: {
  assetId: string;
  reviewerUserId: string;
  message?: unknown;
  actor: Actor;
}): Promise<ReviewRequestResult> {
  const { actor } = input;
  if (!canAskForReview(actor)) return refuse(403, "Only Approvers and Admins can ask someone to review a file.");
  const asset = await assetState(input.assetId);
  if (!asset) return refuse(404, "Not found");
  if (!reviewRequestTargetOk(asset)) {
    return refuse(409, "Only files waiting for review (Pending or sent back) can be sent to someone to review.");
  }
  if (!UUID_RE.test(input.reviewerUserId)) return refuse(400, "Pick who should review it.");
  if (input.reviewerUserId === actor.id) return refuse(400, "Pick someone else: you can review this file yourself.");
  let message: string | null = null;
  if (input.message !== undefined && input.message !== null && input.message !== "") {
    message = parseReviewText(input.message, REVIEW_MESSAGE_MAX);
    if (!message) return refuse(400, `Keep the message to ${REVIEW_MESSAGE_MAX} characters.`);
  }
  const { rows: people } = await db().query<{ id: string; email: string; role: string; active: boolean }>(
    `select id::text as id, email, role::text as role, active from asset_library.app_users where id = $1::uuid`,
    [input.reviewerUserId],
  );
  const person = people[0];
  if (!person || !isAppRole(person.role)) return refuse(404, "That person was not found.");
  if (!canBeAskedToReview({ role: person.role, active: person.active })) {
    return refuse(400, person.active ? "Guests only browse, so they cannot review files." : "That person's account is deactivated.");
  }
  let id: string;
  try {
    const { rows } = await db().query<{ id: string }>(
      `insert into asset_library.review_requests
         (asset_id, reviewer_user_id, reviewer_email, requested_by_user_id, requested_by_email, message)
       values ($1::uuid, $2::uuid, $3, $4::uuid, $5, $6)
       returning id::text as id`,
      [asset.id, person.id, person.email, actor.id, actor.email, message],
    );
    id = rows[0]!.id;
  } catch (error) {
    if (isMissingRelation(error)) return refuse(503, REVIEW_REQUESTS_MIGRATION_MESSAGE);
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
    if (code === "23505") return refuse(409, `${person.email} was already asked to review this file.`);
    throw error;
  }
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "asset.review_request",
    entityType: "asset",
    entityId: asset.id,
    after: { request_id: id, reviewer: person.email },
    summary: buildAuditSummary({ action: "asset.review_request", actorEmail: actor.email, detail: `${asset.filename} → ${person.email}` }),
  });
  await notify({
    kind: "review_request",
    recipients: [person.id],
    linkPath: `/assets/${asset.id}?review=${id}`,
    entity: { type: "asset", id: asset.id },
    displayTitle: asset.filename,
    dedupeKey: dedupeKey("review_request", [id]),
  });
  return { ok: true, request: await getReviewRequest(id) };
}

async function addComment(requestId: string, author: { id: string; email: string }, body: string): Promise<void> {
  await db().query(
    `insert into asset_library.review_request_comments (request_id, author_user_id, author_email, body)
     values ($1::uuid, $2::uuid, $3, $4)`,
    [requestId, author.id, author.email, body],
  );
}

async function closeRequest(requestId: string, status: "done" | "withdrawn", outcome: ReviewRequestOutcome, by: string): Promise<boolean> {
  const { rowCount } = await db().query(
    `update asset_library.review_requests
        set status = $2, outcome = $3, closed_at = now(), closed_by_email = $4
      where id = $1::uuid and status = 'open'`,
    [requestId, status, outcome, by],
  );
  return (rowCount ?? 0) > 0;
}

/**
 * One action on a request, checked on the server every time (requestActionAllowed): the reviewer
 * approves, sends back (with a reason), or comments while it is open; the person who asked, or any
 * Approver or Admin with the Review queue, comments, marks it done, or withdraws it. A decision
 * runs the same gates as Review (lib/review-decisions.ts: privacy checklist, photo releases, PHI
 * flags, expiry) and closes the request in the same transaction.
 */
export async function actOnReviewRequest(input: {
  requestId: string;
  action: RequestAction;
  actor: Actor;
  /** Reject: the reason (same rules as Review). Comment: the text. */
  text?: unknown;
  /** Approve: the reviewer checked the areas a PHI flag points at. */
  phiChecked?: boolean;
}): Promise<ReviewRequestResult> {
  const { actor, action } = input;
  const request = await getReviewRequest(input.requestId);
  if (!request) return refuse(404, "Not found");
  const isReviewer = request.reviewer_user_id === actor.id;
  const isAsker = request.requested_by_user_id === actor.id;
  // Someone with no part in the request learns nothing about it.
  if (!isReviewer && !isAsker && !canAskForReview(actor)) return refuse(404, "Not found");
  if (request.status !== "open") return refuse(409, "This review request is closed.");
  if (!requestActionAllowed({ action, status: request.status, isReviewer, isAsker, access: actor })) {
    return refuse(403, "You cannot do that on this review request.");
  }
  const asset = await assetState(request.asset_id);
  if (!asset) return refuse(404, "Not found");

  if (action === "approve" || action === "reject") {
    if (!reviewRequestTargetOk(asset)) return refuse(409, "This file is no longer waiting for review.");
    // The same status moves Review offers (approve or send back a Pending or sent-back file).
    const move = reviewTransition(action, asset);
    if (!move.ok) return refuse(409, move.reason);
    const outcome: DecisionOutcome = await decideReview({
      id: asset.id,
      action,
      actor: { id: actor.id, email: actor.email, role: actor.role },
      flags: await getFeatureFlags(),
      rejectionReason: action === "reject" ? input.text : undefined,
      phiChecked: input.phiChecked === true,
      reviewRequestId: request.id,
    });
    if (!outcome.ok) return refuse(outcome.status, outcome.error, outcome.blockers);
    logAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: "asset.review_request_close",
      entityType: "asset",
      entityId: asset.id,
      after: { request_id: request.id, outcome: action === "approve" ? "approved" : "rejected" },
      summary: buildAuditSummary({
        action: "asset.review_request_close",
        actorEmail: actor.email,
        detail: `${asset.filename}: ${action === "approve" ? "approved" : "sent back"}`,
      }),
    });
    if (request.requested_by_user_id) {
      await notify({
        kind: "review_request_update",
        recipients: [request.requested_by_user_id],
        title: `${quoted(asset.filename)} was ${action === "approve" ? "approved" : "sent back"} by the reviewer`,
        linkPath: `/assets/${asset.id}`,
        entity: { type: "asset", id: asset.id },
        dedupeKey: dedupeKey("review_request_update", [request.id, "closed"]),
      });
    }
    return { ok: true, request: await getReviewRequest(request.id) };
  }

  if (action === "comment") {
    const body = parseReviewText(input.text, REVIEW_COMMENT_MAX);
    if (!body) return refuse(400, `Write your feedback (up to ${REVIEW_COMMENT_MAX} characters).`);
    await addComment(request.id, actor, body);
    logAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: "asset.review_request_comment",
      entityType: "asset",
      entityId: asset.id,
      after: { request_id: request.id },
      summary: buildAuditSummary({ action: "asset.review_request_comment", actorEmail: actor.email, detail: asset.filename }),
    });
    // Feedback goes to the other side: the reviewer's to whoever asked, anyone else's to the reviewer.
    const to = isReviewer ? request.requested_by_user_id : request.reviewer_user_id;
    if (to && to !== actor.id) {
      await notify({
        kind: isReviewer ? "review_request_update" : "review_request",
        recipients: [to],
        title: isReviewer ? `Feedback on ${quoted(asset.filename)}` : `New reply on your review of ${quoted(asset.filename)}`,
        linkPath: isReviewer ? `/assets/${asset.id}` : `/assets/${asset.id}?review=${request.id}`,
        entity: { type: "asset", id: asset.id },
        dedupeKey: null,
      });
    }
    return { ok: true, request: await getReviewRequest(request.id) };
  }

  const status = action === "withdraw" ? "withdrawn" : "done";
  const outcome: ReviewRequestOutcome = action === "withdraw" ? "withdrawn" : "marked_done";
  if (!(await closeRequest(request.id, status, outcome, actor.email))) return refuse(409, "This review request is closed.");
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "asset.review_request_close",
    entityType: "asset",
    entityId: asset.id,
    after: { request_id: request.id, outcome },
    summary: buildAuditSummary({
      action: "asset.review_request_close",
      actorEmail: actor.email,
      detail: `${asset.filename}: ${action === "withdraw" ? "withdrawn" : "marked done"}`,
    }),
  });
  return { ok: true, request: await getReviewRequest(request.id) };
}

function quoted(name: string): string {
  const clean = name.replace(/\s+/g, " ").trim();
  return `“${clean.length > 60 ? `${clean.slice(0, 59).trimEnd()}…` : clean}”`;
}
