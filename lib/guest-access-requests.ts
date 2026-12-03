import "server-only";

import { randomBytes } from "node:crypto";
import { db } from "./db";
import { buildAuditSummary, logAudit, type AuditEntry } from "./audit";
import { isAppRole } from "./auth-rules";
import { isMissingRelation, pgErrorCode } from "./pg-errors";
import { notify } from "./notifications";
import { dedupeKey } from "./notification-rules";
import { parsePurgedAt } from "./rejected-purge";
import { AccessExpiryNotReadyError, loadGuestFiles, lockedGuestShare, writeGuestShare } from "./guest-shares";
import { ACCESS_EXPIRY_MIGRATION, mergeGuestGrant } from "./access-expiry-rules";
import { guestFileExpiresAt, guestFileLevel, guestShareRefusal, guestShareWords, type GuestShareLevel } from "./guest-share-rules";
import {
  GUEST_ACCESS_GUESTS_ONLY,
  GUEST_ACCESS_NOT_READY,
  GUEST_ACCESS_TYPE,
  decisionsFor,
  guestAccessAnswerTitle,
  guestAccessStatus,
  guestAccessTitle,
  planGuestAccess,
  type GuestAccessDecision,
  type GuestAccessDecisionInput,
  type GuestAccessInput,
  type GuestAccessSkip,
} from "./guest-access-request-rules";

/**
 * The database side of Guests asking for access to files (batch 10-28, item 3; rules in
 * lib/guest-access-request-rules.ts). A request is an asset_requests row of type guest_access with
 * one asset_request_files row per file. Everyone who works the Requests queue answers it on the
 * request page; approving writes asset_guest_shares (lib/guest-shares.ts reads it on the Guest's
 * next request). Before 20261101120000_guest_access_requests.sql is applied, asking answers 409.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type GuestAccessActor = { id: string; email: string; role: string; displayName?: string | null };

export type GuestAccessCreateResult =
  | { ok: true; requestId: string | null; requested: string[]; skipped: GuestAccessSkip[] }
  | { ok: false; error: string; status: number };

/** Ids of the files this Guest is waiting to hear about. [] before the migration. */
export async function pendingGuestAccessIds(userId: string, assetIds: readonly string[]): Promise<string[]> {
  const ids = assetIds.filter((id) => UUID_RE.test(id));
  if (!UUID_RE.test(userId) || ids.length === 0) return [];
  try {
    const { rows } = await db().query<{ asset_id: string }>(
      `select asset_id::text as asset_id from asset_library.asset_request_files
        where requester_user_id = $1::uuid and decision = 'pending' and asset_id = any($2::uuid[])`,
      [userId, ids],
    );
    return rows.map((row) => row.asset_id);
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

/**
 * A Guest asks to see files clean (`viewer`) or clean with downloads (`full`). Files already shared
 * at that level, already asked for, or not shareable are skipped with a reason; the rest become one
 * request in the queue, and everyone who works the queue gets a bell notice.
 */
export async function createGuestAccessRequest(actor: GuestAccessActor, input: GuestAccessInput): Promise<GuestAccessCreateResult> {
  if (actor.role !== "guest") return { ok: false, error: GUEST_ACCESS_GUESTS_ONLY, status: 403 };
  if (!UUID_RE.test(actor.id)) return { ok: false, error: "Sign in again, then try again.", status: 401 };

  const client = await db().connect();
  let created: { id: string; title: string; requested: string[]; skipped: GuestAccessSkip[] } | null = null;
  try {
    await client.query("begin");
    // One ask at a time per Guest, so two quick clicks never make two requests for the same file.
    await client.query("select pg_advisory_xact_lock(hashtext('guest_access:' || $1::text))", [actor.id]);
    const { rows: files } = await client.query<{ id: string; status: string | null; purged_at: string | null; filename: string | null }>(
      `select x.id::text as id, a.status::text as status, to_jsonb(a)->>'purged_at' as purged_at, a.filename
         from unnest($1::uuid[]) with ordinality as x(id, n)
         left join asset_library.assets a on a.id = x.id
        order by x.n`,
      [input.assetIds],
    );
    const { rows: pendingRows } = await client.query<{ asset_id: string }>(
      `select asset_id::text as asset_id from asset_library.asset_request_files
        where requester_user_id = $1::uuid and decision = 'pending' and asset_id = any($2::uuid[])`,
      [actor.id, input.assetIds],
    );
    const pending = new Set(pendingRows.map((row) => row.asset_id));
    const grants = await loadGuestFiles(actor.id);
    const who = { role: "guest" as const, guestFiles: grants };
    const plan = planGuestAccess(
      files.map((file) => ({
        id: file.id,
        status: file.status,
        purged: Boolean(parsePurgedAt(file.purged_at)),
        shared: guestFileLevel(who, file.id),
        pending: pending.has(file.id),
      })),
      input.level,
    );
    if (plan.ask.length === 0) {
      await client.query("rollback");
      return { ok: true, requestId: null, requested: [], skipped: plan.skipped };
    }
    const firstName = files.find((file) => file.id === plan.ask[0])?.filename ?? null;
    const title = guestAccessTitle(plan.ask.length, firstName);
    const { rows: inserted } = await client.query<{ id: string }>(
      `insert into asset_library.asset_requests
         (request_type, title, details, identifiable_residents, intended_uses, source,
          requester_user_id, requester_email, requester_name, status_token, target_asset_id)
       values ($1, $2, $3, 'no', '{}'::text[], 'staff', $4::uuid, lower($5), $6, $7, $8::uuid)
       returning id::text as id`,
      [
        GUEST_ACCESS_TYPE,
        title,
        input.message,
        actor.id,
        actor.email,
        actor.displayName?.trim().slice(0, 120) || null,
        randomBytes(18).toString("base64url"),
        plan.ask.length === 1 ? plan.ask[0] : null,
      ],
    );
    const requestId = inserted[0].id;
    const { rows: rowsIn } = await client.query<{ asset_id: string }>(
      `insert into asset_library.asset_request_files (request_id, asset_id, requester_user_id, level)
       select $1::uuid, x.id, $2::uuid, $3 from unnest($4::uuid[]) as x(id)
       on conflict (asset_id, requester_user_id) where decision = 'pending' do nothing
       returning asset_id::text as asset_id`,
      [requestId, actor.id, input.level, plan.ask],
    );
    if (rowsIn.length === 0) {
      await client.query("rollback");
      return {
        ok: true,
        requestId: null,
        requested: [],
        skipped: [...plan.skipped, ...plan.ask.map((id) => ({ id, reason: "You already asked for this file. An approver will answer soon." }))],
      };
    }
    await client.query("commit");
    const requested = rowsIn.map((row) => row.asset_id);
    created = { id: requestId, title, requested, skipped: plan.skipped };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    // Before the migration: no file table (42P01) or the old type check (23514).
    if (isMissingRelation(error) || pgErrorCode(error) === "23514") return { ok: false, error: GUEST_ACCESS_NOT_READY, status: 409 };
    throw error;
  } finally {
    client.release();
  }

  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "request.create",
    entityType: "request",
    entityId: created.id,
    assetId: created.requested.length === 1 ? created.requested[0] : null,
    count: created.requested.length,
    summary: buildAuditSummary({ action: "request.create", actorEmail: actor.email, detail: GUEST_ACCESS_TYPE }),
    after: { request_type: GUEST_ACCESS_TYPE, files: created.requested.length, level: input.level, status: "new" },
  });
  try {
    await notify({
      kind: "request_update",
      recipients: { capability: "requests" },
      requestNotice: "submitted",
      displayTitle: created.title,
      linkPath: `/requests/${created.id}`,
      entity: { type: "request", id: created.id },
      dedupeKey: dedupeKey("request_update", [created.id, "submitted"]),
    });
  } catch {
    // A notice is a courtesy; the request is saved.
  }
  return { ok: true, requestId: created.id, requested: created.requested, skipped: created.skipped };
}

export type GuestAccessFileRow = {
  asset_id: string;
  level: GuestShareLevel;
  decision: GuestAccessDecision;
  decided_at: string | null;
  decided_by_email: string | null;
  filename: string;
  mime_type: string;
  status: string;
  restriction_reason: string | null;
  expired_at: string | null;
  purged_at: string | null;
  cloudinary_url: string;
  cloudinary_public_id: string;
  /** The Guest's current level on the file (direct share or collection), for the queue. */
  current_level: GuestShareLevel | null;
  /** When that access ends (ISO), or null (never, or none). */
  current_expires_at: string | null;
};

/** The files of one guest_access request, in the order they were asked for. [] before the migration. */
export async function listGuestAccessFiles(requestId: string, requesterUserId: string | null): Promise<GuestAccessFileRow[]> {
  if (!UUID_RE.test(requestId)) return [];
  try {
    const { rows } = await db().query<Omit<GuestAccessFileRow, "current_level" | "current_expires_at">>(
      `select f.asset_id::text as asset_id, f.level, f.decision, f.decided_at::text as decided_at, f.decided_by_email,
              a.filename, a.mime_type, a.status::text as status, a.restriction_reason, a.expired_at::text as expired_at,
              to_jsonb(a)->>'purged_at' as purged_at, a.cloudinary_url, a.cloudinary_public_id
         from asset_library.asset_request_files f
         join asset_library.assets a on a.id = f.asset_id
        where f.request_id = $1::uuid
        order by f.created_at, lower(a.filename), f.asset_id`,
      [requestId],
    );
    const grants = requesterUserId && UUID_RE.test(requesterUserId) ? await loadGuestFiles(requesterUserId) : [];
    const who = { role: "guest" as const, guestFiles: grants };
    return rows.map((row) => ({
      ...row,
      level: row.level === "full" ? "full" : "viewer",
      decision: row.decision === "approved" || row.decision === "denied" ? row.decision : "pending",
      current_level: guestFileLevel(who, row.asset_id),
      current_expires_at: guestFileExpiresAt(who, row.asset_id),
    }));
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

export type GuestDecisionActor = { id: string; email: string };

export type GuestDecisionResult =
  | {
      ok: true;
      approved: string[];
      denied: string[];
      failed: { id: string; reason: string }[];
      status: "new" | "in_progress" | "fulfilled" | "declined";
    }
  | { ok: false; error: string; status: number };

/**
 * Approves or denies files of one guest_access request (some, or every pending one). One locked
 * transaction: approving shares the file with the Guest at the asked level (never lowering a
 * stronger share); a file that cannot be shared any more (no longer approved or restricted, deleted,
 * or the person is no longer an active Guest) stays pending with the reason. When the last file is
 * decided the request closes and the Guest gets one bell notice with the outcome.
 */
export async function decideGuestAccess(
  requestId: string,
  input: GuestAccessDecisionInput,
  actor: GuestDecisionActor,
  reason: string | null = null,
  expiresAt: string | null = null,
): Promise<GuestDecisionResult> {
  if (!UUID_RE.test(requestId)) return { ok: false, error: "That request was not found.", status: 404 };
  const client = await db().connect();
  const audits: AuditEntry[] = [];
  let outcome: {
    approved: string[];
    denied: string[];
    failed: { id: string; reason: string }[];
    status: "new" | "in_progress" | "fulfilled" | "declined";
    closedNow: boolean;
    requester: string | null;
    title: string;
    totals: { approved: number; denied: number };
    singleAsset: string | null;
  } | null = null;
  try {
    await client.query("begin");
    const { rows: requests } = await client.query<{ id: string; request_type: string; status: string; requester_user_id: string | null; title: string }>(
      `select id::text as id, request_type, status, requester_user_id::text as requester_user_id, title
         from asset_library.asset_requests where id = $1::uuid for update`,
      [requestId],
    );
    const request = requests[0];
    if (!request) {
      await client.query("rollback");
      return { ok: false, error: "That request was not found.", status: 404 };
    }
    if (request.request_type !== GUEST_ACCESS_TYPE) {
      await client.query("rollback");
      return { ok: false, error: "This request is not a guest's access request.", status: 400 };
    }
    const { rows: files } = await client.query<{ asset_id: string; level: string; decision: string; status: string; filename: string; purged_at: string | null }>(
      `select f.asset_id::text as asset_id, f.level, f.decision, a.status::text as status, a.filename,
              to_jsonb(a)->>'purged_at' as purged_at
         from asset_library.asset_request_files f
         join asset_library.assets a on a.id = f.asset_id
        where f.request_id = $1::uuid
        order by f.created_at, f.asset_id
        for update of f`,
      [requestId],
    );
    const pendingIds = files.filter((file) => file.decision === "pending").map((file) => file.asset_id);
    const wanted = decisionsFor(input, pendingIds);
    if (wanted.length === 0) {
      await client.query("rollback");
      return { ok: false, error: "Every file in this request was already answered.", status: 409 };
    }
    const { rows: people } = await client.query<{ id: string; email: string; role: string; active: boolean; display_name: string | null }>(
      `select id::text as id, email, role::text as role, active, to_jsonb(u)->>'display_name' as display_name
         from asset_library.app_users u where id = $1::uuid`,
      [request.requester_user_id],
    );
    const person = people[0] ?? null;
    const target = person && isAppRole(person.role) ? { role: person.role, active: Boolean(person.active) } : null;
    const approved: string[] = [];
    const denied: string[] = [];
    const failed: { id: string; reason: string }[] = [];
    for (const item of wanted) {
      const file = files.find((row) => row.asset_id === item.assetId)!;
      const level: GuestShareLevel = file.level === "full" ? "full" : "viewer";
      if (item.decision === "deny") {
        await client.query(
          `update asset_library.asset_request_files
              set decision = 'denied', decided_at = now(), decided_by_user_id = $3::uuid, decided_by_email = lower($4)
            where request_id = $1::uuid and asset_id = $2::uuid and decision = 'pending'`,
          [requestId, file.asset_id, UUID_RE.test(actor.id) ? actor.id : null, actor.email],
        );
        denied.push(file.asset_id);
        continue;
      }
      const refusal = guestShareRefusal({
        target,
        level,
        file: { status: file.status, purged: Boolean(parsePurgedAt(file.purged_at)) },
      });
      if (refusal || !person) {
        failed.push({ id: file.asset_id, reason: refusal ?? "That person was not found." });
        continue;
      }
      // Never lowers what the Guest has now; at the same level the later end wins (Oct 29, item 5).
      const current = await lockedGuestShare(client, file.asset_id, person.id);
      const from = current?.level ?? null;
      const merged = mergeGuestGrant(current, { level, expiresAt });
      const to = merged.level;
      if (to !== from || merged.expiresAt !== (current?.expiresAt ?? null)) {
        await writeGuestShare(client, { assetId: file.asset_id, userId: person.id, level: to, expiresAt: merged.expiresAt, actor });
        audits.push({
          actorUserId: actor.id,
          actorEmail: actor.email,
          action: "guest_share.file",
          entityType: "asset",
          entityId: file.asset_id,
          assetId: file.asset_id,
          before: { level: from ?? "none" },
          after: { person: person.id, level: to, request: requestId, expires_at: merged.expiresAt },
          summary: buildAuditSummary({
            action: "guest_share.file",
            actorEmail: actor.email,
            detail: guestShareWords({ subject: person.display_name?.trim() || person.email, from: from ?? "none", to, expiresAt: merged.expiresAt }).slice(0, 160),
          }),
        });
      }
      await client.query(
        `update asset_library.asset_request_files
            set decision = 'approved', decided_at = now(), decided_by_user_id = $3::uuid, decided_by_email = lower($4)
          where request_id = $1::uuid and asset_id = $2::uuid and decision = 'pending'`,
        [requestId, file.asset_id, UUID_RE.test(actor.id) ? actor.id : null, actor.email],
      );
      approved.push(file.asset_id);
    }
    const after = files.map((file): GuestAccessDecision =>
      approved.includes(file.asset_id) ? "approved" : denied.includes(file.asset_id) ? "denied" : file.decision === "approved" || file.decision === "denied" ? file.decision : "pending",
    );
    const status = guestAccessStatus(after);
    const closedNow = (status === "fulfilled" || status === "declined") && request.status !== status;
    await client.query(
      `update asset_library.asset_requests
          set status = $2, updated_at = now(),
              fulfilled_at = case when $2 = 'fulfilled' then coalesce(fulfilled_at, now()) else fulfilled_at end,
              fulfilled_by_email = case when $2 = 'fulfilled' then coalesce(fulfilled_by_email, lower($3)) else fulfilled_by_email end,
              declined_at = case when $2 = 'declined' then coalesce(declined_at, now()) else declined_at end,
              declined_by_email = case when $2 = 'declined' then coalesce(declined_by_email, lower($3)) else declined_by_email end,
              decline_reason = case when $4::text is not null then $4 else decline_reason end
        where id = $1::uuid`,
      [requestId, status, actor.email, reason],
    );
    await client.query("commit");
    outcome = {
      approved,
      denied,
      failed,
      status,
      closedNow,
      requester: person?.id ?? null,
      title: request.title,
      totals: {
        approved: after.filter((d) => d === "approved").length,
        denied: after.filter((d) => d === "denied").length,
      },
      singleAsset: files.length === 1 ? files[0].asset_id : null,
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (error instanceof AccessExpiryNotReadyError) return { ok: false, error: ACCESS_EXPIRY_MIGRATION, status: 409 };
    if (isMissingRelation(error)) return { ok: false, error: GUEST_ACCESS_NOT_READY, status: 409 };
    throw error;
  } finally {
    client.release();
  }

  if (outcome.approved.length > 0 || outcome.denied.length > 0) {
    audits.push({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: outcome.closedNow ? (outcome.status === "fulfilled" ? "request.fulfil" : "request.decline") : "request.access_decision",
      entityType: "request",
      entityId: requestId,
      count: outcome.approved.length + outcome.denied.length,
      summary: buildAuditSummary({
        action: outcome.closedNow ? (outcome.status === "fulfilled" ? "request.fulfil" : "request.decline") : "request.access_decision",
        actorEmail: actor.email,
        detail: `${outcome.approved.length} approved, ${outcome.denied.length} denied`,
      }),
      after: { request_type: GUEST_ACCESS_TYPE, approved: outcome.approved.length, denied: outcome.denied.length, status: outcome.status },
    });
  }
  if (audits.length > 0) logAudit(audits);
  if (outcome.closedNow && outcome.requester) {
    try {
      await notify({
        kind: "request_update",
        recipients: [outcome.requester],
        // Every answer ends the request, so it is sent like "fulfilled" (the bell skips plain
        // "updated" churn); the title says what was approved and declined.
        requestNotice: "fulfilled",
        title: guestAccessAnswerTitle(outcome.totals),
        linkPath: outcome.singleAsset && outcome.status === "fulfilled" ? `/assets/${outcome.singleAsset}` : `/requests/mine/${requestId}`,
        entity: { type: "request", id: requestId },
        dedupeKey: dedupeKey("request_update", [requestId, "answered"]),
      });
    } catch {
      // A notice is a courtesy; the decision is saved.
    }
  }
  return { ok: true, approved: outcome.approved, denied: outcome.denied, failed: outcome.failed, status: outcome.status };
}
