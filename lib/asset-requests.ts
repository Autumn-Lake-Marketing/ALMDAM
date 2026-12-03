import "server-only";
import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { buildAuditSummary, logAudit } from "./audit";
import {
  ACCESS_REQUEST_TITLE,
  assigneeAllowed,
  legacyDeliverableKinds,
  defaultAccessShareExpiry,
  publicSharePath,
  requestCollectionName,
  restrictedAccessShareSummary,
  requestLinkOpen,
  submissionAllowed,
  utcDay,
  addUtcDays,
  type AccessRequestInput,
  type DeliverableKind,
  type PublicRequestInput,
  type RequestLinkInput,
  type RequestListQuery,
  type RequestPatch,
  type RequestStatus,
  type StaffRequestInput,
} from "./asset-request-rules";
import { liftAssetRestriction, isUuid } from "./assets";
import { attachAssetsToCollection, getCollection } from "./collections";
import { db } from "./db";
import { activeUsersWithCapability } from "./access-grants";
import { enforceAssetExpiry } from "./asset-expiry";
import { hashPassword } from "./link-access";
import { assetHasBlockedRelease } from "./embeds";
import { createLibraryShareLink, ShareAccessSchemaError } from "./library-shares";
import { parseLibraryShareBody, restrictedGrantAllowed, type LibraryShareLink } from "./library-share";
import { utcToday } from "./photo-release-rules";
import { dedupeKey } from "./notification-rules";
import { notify, type NotifyRecipient } from "./notifications";
import { enforceReleaseRestrictions } from "./photo-releases";
import { isMissingRelation, pgErrorCode } from "./pg-errors";
import { parseShareAccessBody } from "./share-access-rules";

export type StaffRequest = {
  id: string;
  /** guest_access: a Guest asking to see files clean (lib/guest-access-requests.ts). */
  request_type: "asset" | "access" | "guest_access";
  title: string;
  details: string | null;
  facility_id: string | null;
  facility_name: string | null;
  due_on: string | null;
  identifiable_residents: "yes" | "no" | "unsure";
  intended_uses: string[];
  status: RequestStatus;
  source: "staff" | "public_link";
  requester_user_id: string | null;
  requester_email: string | null;
  requester_name: string | null;
  request_link_id: string | null;
  request_link_name: string | null;
  target_asset_id: string | null;
  assignee_email: string | null;
  internal_notes: string | null;
  fulfilled_collection_id: string | null;
  fulfilled_share_link_id: string | null;
  fulfilled_share_token: string | null;
  fulfilled_share_active: boolean | null;
  fulfilled_at: string | null;
  fulfilled_by_email: string | null;
  decline_reason: string | null;
  declined_at: string | null;
  declined_by_email: string | null;
  deliverable_kind: DeliverableKind | null;
  deliverable_kinds: DeliverableKind[];
  has_example: boolean;
  example_filename: string | null;
  created_at: string;
  updated_at: string;
};

export type RequestLinkRow = {
  id: string;
  token: string;
  name: string;
  facility_id: string | null;
  facility_name: string | null;
  access_mode: "open" | "password";
  /** Access cookies carry it. 1 until 20261011150000_link_password_attempts.sql adds the column. */
  password_version: number;
  expires_at: string | null;
  active: boolean;
  created_by_email: string;
  created_at: string;
  revoked_at: string | null;
};

const STAFF_SELECT_BASE = `r.id::text as id, r.request_type, r.title, r.details,
  r.facility_id::text as facility_id, f.name as facility_name,
  r.due_on::text as due_on, r.identifiable_residents, r.intended_uses,
  r.status, r.source, r.requester_user_id::text as requester_user_id,
  r.requester_email, r.requester_name, r.request_link_id::text as request_link_id,
  l.name as request_link_name, r.target_asset_id::text as target_asset_id,
  r.assignee_email, r.internal_notes, r.fulfilled_collection_id::text as fulfilled_collection_id,
  r.fulfilled_share_link_id::text as fulfilled_share_link_id,
  s.token as fulfilled_share_token, s.active as fulfilled_share_active,
  r.fulfilled_at::text as fulfilled_at, r.fulfilled_by_email,
  r.decline_reason, r.declined_at::text as declined_at, r.declined_by_email,
  r.created_at::text as created_at, r.updated_at::text as updated_at`;

const EXAMPLE_SELECT = `r.deliverable_kinds, r.deliverable_kind, (r.example_object_path is not null) as has_example, r.example_filename,`;

const FROM = `from asset_library.asset_requests r
  left join asset_library.facilities f on f.id = r.facility_id
  left join asset_library.request_links l on l.id = r.request_link_id
  left join asset_library.library_share_links s on s.id = r.fulfilled_share_link_id`;

/** Older databases lack the kind/example columns until the Director applies the migration. */
let exampleColumns = true;

function staffSelect(): string {
  if (!exampleColumns) return STAFF_SELECT_BASE;
  return STAFF_SELECT_BASE.replace(
    "r.decline_reason, r.declined_at::text as declined_at, r.declined_by_email,",
    `r.decline_reason, r.declined_at::text as declined_at, r.declined_by_email,
  ${EXAMPLE_SELECT}`,
  );
}

function withoutExample<T extends StaffRequest>(row: T): T {
  return { ...row, deliverable_kind: null, deliverable_kinds: [], has_example: false, example_filename: null };
}

function withKinds<T extends StaffRequest>(row: T): T {
  const stored = Array.isArray(row.deliverable_kinds) ? row.deliverable_kinds.filter(Boolean) : [];
  const kinds = stored.length > 0 ? stored : legacyDeliverableKinds(row.deliverable_kind);
  return { ...row, deliverable_kinds: kinds };
}

async function queryStaff(sql: string, params: unknown[]): Promise<StaffRequest[]> {
  const text = sql.replace("__SELECT__", staffSelect());
  try {
    const { rows } = await db().query<StaffRequest>(text, params);
    return (exampleColumns ? rows : rows.map(withoutExample)).map(withKinds);
  } catch (error) {
    if (exampleColumns && pgErrorCode(error) === "42703") {
      exampleColumns = false;
      const { rows } = await db().query<StaffRequest>(sql.replace("__SELECT__", staffSelect()), params);
      return rows.map(withoutExample).map(withKinds);
    }
    throw error;
  }
}

function newToken(): string {
  return randomBytes(18).toString("base64url");
}

/** People a request can be assigned to: active, with See Requests (role default or access grant). */
/** Fulfil and status changes refuse a guest's access request with this. */
export const GUEST_ACCESS_ANSWER = "Answer a guest's access request with Approve or Deny on each file.";

export async function listAssignableUsers(): Promise<{ email: string }[]> {
  return (await activeUsersWithCapability("requests")).map((person) => ({ email: person.email }));
}

/** The header's Requests badge is remembered this long, like the Review badge (lib/review-count.ts). */
const NEW_REQUESTS_TTL_MS = 5_000;
let newRequestsCache: { count: number; at: number } | null = null;

/** New requests (the header badge). Cached briefly so the header does not query on every page change. */
export async function countNewAssetRequests(): Promise<number> {
  const now = Date.now();
  if (newRequestsCache && now - newRequestsCache.at < NEW_REQUESTS_TTL_MS) return newRequestsCache.count;
  try {
    const { rows } = await db().query<{ n: number }>(
      `select count(*)::int as n from asset_library.asset_requests where status = 'new'`,
    );
    const count = rows[0]?.n ?? 0;
    newRequestsCache = { count, at: now };
    return count;
  } catch (error) {
    if (isMissingRelation(error)) return 0;
    throw error;
  }
}

/** WHERE clause for the staff queue. `status` is left out for the per-status counts. */
function staffQueueWhere(query: RequestListQuery, opts: { withStatus: boolean }): { where: string; params: unknown[] } {
  const today = utcDay();
  const soon = addUtcDays(today, 3);
  const params: unknown[] = [];
  const where: string[] = ["true"];
  if (opts.withStatus && query.status) {
    params.push(query.status);
    where.push(`r.status = $${params.length}`);
  }
  if (query.facilityId) {
    params.push(query.facilityId);
    where.push(`r.facility_id = $${params.length}::uuid`);
  }
  if (query.type) {
    params.push(query.type);
    where.push(`r.request_type = $${params.length}`);
  }
  if (query.source) {
    params.push(query.source);
    where.push(`r.source = $${params.length}`);
  }
  if (query.due === "overdue") {
    params.push(today);
    where.push(`r.due_on < $${params.length}::date and r.status in ('new', 'in_progress')`);
  } else if (query.due === "soon") {
    params.push(today, soon);
    where.push(
      `r.due_on >= $${params.length - 1}::date and r.due_on <= $${params.length}::date and r.status in ('new', 'in_progress')`,
    );
  }
  return { where: where.join(" and "), params };
}

export async function listStaffRequests(query: RequestListQuery): Promise<StaffRequest[]> {
  const { where, params } = staffQueueWhere(query, { withStatus: true });
  return queryStaff(
    `select __SELECT__ ${FROM}
      where ${where}
      order by case when r.status in ('new', 'in_progress') then 0 else 1 end,
               r.due_on nulls last, r.created_at desc
      limit 200`,
    params,
  );
}

/** How many requests each status tab holds under the other filters (facility, due, type, source). */
export async function countStaffRequestsByStatus(query: RequestListQuery): Promise<Record<RequestStatus, number>> {
  const { where, params } = staffQueueWhere(query, { withStatus: false });
  const { rows } = await db().query<{ status: RequestStatus; n: number }>(
    `select r.status::text as status, count(*)::int as n
       from asset_library.asset_requests r
      where ${where}
      group by r.status`,
    params,
  );
  const counts: Record<RequestStatus, number> = { new: 0, in_progress: 0, fulfilled: 0, declined: 0 };
  for (const row of rows) if (row.status in counts) counts[row.status] = row.n;
  return counts;
}

export async function listMyRequests(userId: string): Promise<StaffRequest[]> {
  if (!isUuid(userId)) return [];
  const rows = await queryStaff(
    `select __SELECT__ ${FROM}
      where r.requester_user_id = $1::uuid
      order by r.created_at desc
      limit 100`,
    [userId],
  );
  return rows.map(hideStaffOnly);
}

export async function getStaffRequest(id: string): Promise<StaffRequest | null> {
  if (!isUuid(id)) return null;
  const rows = await queryStaff(`select __SELECT__ ${FROM} where r.id = $1::uuid`, [id]);
  return rows[0] ?? null;
}

export async function getMyRequest(id: string, userId: string): Promise<StaffRequest | null> {
  if (!isUuid(id) || !isUuid(userId)) return null;
  const rows = await queryStaff(
    `select __SELECT__ ${FROM} where r.id = $1::uuid and r.requester_user_id = $2::uuid`,
    [id, userId],
  );
  const row = rows[0];
  return row ? hideStaffOnly(row) : null;
}

function hideStaffOnly(row: StaffRequest): StaffRequest {
  return { ...row, internal_notes: null, assignee_email: null, fulfilled_by_email: null, declined_by_email: null };
}

export async function getPublicRequestStatus(statusToken: string): Promise<{
  title: string;
  status: string;
  due_on: string | null;
  decline_reason: string | null;
  share_token: string | null;
  request_type: string | null;
  asset_status: string | null;
} | null> {
  const token = statusToken.trim();
  if (!token || token.length > 128) return null;
  const { rows } = await db().query<{
    title: string;
    status: string;
    due_on: string | null;
    decline_reason: string | null;
    share_token: string | null;
    request_type: string | null;
    asset_status: string | null;
  }>(
    `select r.title, r.status, r.due_on::text as due_on, r.decline_reason, s.token as share_token,
            r.request_type, a.status::text as asset_status
       from asset_library.asset_requests r
       left join asset_library.library_share_links s on s.id = r.fulfilled_share_link_id
       left join asset_library.assets a on a.id = r.target_asset_id
      where r.status_token = $1`,
    [token],
  );
  return rows[0] ?? null;
}

export async function requestTargetStatus(assetId: string | null): Promise<string | null> {
  if (!assetId || !isUuid(assetId)) return null;
  try {
    const { rows } = await db().query<{ status: string }>(
      `select status::text as status from asset_library.assets where id = $1::uuid`,
      [assetId],
    );
    return rows[0]?.status ?? null;
  } catch (error) {
    if (isMissingRelation(error)) return null;
    throw error;
  }
}

export async function hasOpenAccessRequest(assetId: string, userId: string): Promise<boolean> {
  if (!isUuid(assetId) || !isUuid(userId)) return false;
  try {
    const { rows } = await db().query<{ id: string }>(
      `select id::text as id
         from asset_library.asset_requests
        where target_asset_id = $1::uuid
          and requester_user_id = $2::uuid
          and request_type = 'access'
          and status in ('new', 'in_progress')
        limit 1`,
      [assetId, userId],
    );
    return Boolean(rows[0]);
  } catch (error) {
    if (isMissingRelation(error)) return false;
    throw error;
  }
}

async function insertRequest(input: {
  request_type: "asset" | "access";
  title: string;
  details: string | null;
  facility_id: string | null;
  due_on: string | null;
  identifiable_residents: "yes" | "no" | "unsure";
  intended_uses: string[];
  source: "staff" | "public_link";
  requester_user_id: string | null;
  requester_email: string | null;
  requester_name: string | null;
  request_link_id: string | null;
  target_asset_id: string | null;
  deliverable_kinds: DeliverableKind[];
}): Promise<string> {
  const statusToken = newToken();
  const params = [
    input.request_type,
    input.title,
    input.details,
    input.facility_id,
    input.due_on,
    input.identifiable_residents,
    input.intended_uses,
    input.source,
    input.requester_user_id,
    input.requester_email,
    input.requester_name,
    input.request_link_id,
    statusToken,
    input.target_asset_id,
    input.deliverable_kinds,
  ];
  try {
    const { rows } = await db().query<{ id: string }>(
      `insert into asset_library.asset_requests
         (request_type, title, details, facility_id, due_on, identifiable_residents, intended_uses,
          source, requester_user_id, requester_email, requester_name, request_link_id,
          status_token, target_asset_id, deliverable_kinds)
       values ($1, $2, $3, $4::uuid, $5::date, $6, $7::text[], $8, $9::uuid, $10, $11, $12::uuid, $13, $14::uuid, $15::text[])
       returning id::text as id`,
      params,
    );
    return rows[0].id;
  } catch (error) {
    if (pgErrorCode(error) !== "42703") throw error;
    const { rows } = await db().query<{ id: string }>(
      `insert into asset_library.asset_requests
         (request_type, title, details, facility_id, due_on, identifiable_residents, intended_uses,
          source, requester_user_id, requester_email, requester_name, request_link_id,
          status_token, target_asset_id)
       values ($1, $2, $3, $4::uuid, $5::date, $6, $7::text[], $8, $9::uuid, $10, $11, $12::uuid, $13, $14::uuid)
       returning id::text as id`,
      params.slice(0, 14),
    );
    return rows[0].id;
  }
}

async function statusTokenFor(id: string): Promise<string> {
  const { rows } = await db().query<{ status_token: string }>(
    `select status_token from asset_library.asset_requests where id = $1::uuid`,
    [id],
  );
  return rows[0]?.status_token ?? "";
}

export async function createStaffAssetRequest(
  input: StaffRequestInput,
  actor: { id: string; email: string },
): Promise<{ id: string }> {
  const id = await insertRequest({
    request_type: "asset",
    title: input.title,
    details: input.details,
    facility_id: input.facility_id,
    due_on: input.due_on,
    identifiable_residents: input.identifiable_residents,
    intended_uses: input.intended_uses,
    source: "staff",
    requester_user_id: actor.id,
    requester_email: actor.email,
    requester_name: null,
    request_link_id: null,
    target_asset_id: null,
    deliverable_kinds: input.deliverable_kinds,
  });
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "request.create",
    entityType: "request",
    entityId: id,
    summary: buildAuditSummary({ action: "request.create", actorEmail: actor.email, detail: "asset" }),
    after: { request_type: "asset", source: "staff", status: "new" },
  });
  await notifyRequest(id, "approvers", "submitted");
  return { id };
}

export async function createAccessRequest(
  input: AccessRequestInput,
  actor: { id: string; email: string },
): Promise<{ id: string }> {
  const id = await insertRequest({
    request_type: "access",
    title: ACCESS_REQUEST_TITLE,
    details: input.details,
    facility_id: null,
    due_on: input.due_on,
    identifiable_residents: "no",
    intended_uses: [],
    source: "staff",
    requester_user_id: actor.id,
    requester_email: actor.email,
    requester_name: null,
    request_link_id: null,
    target_asset_id: input.target_asset_id,
    deliverable_kinds: [],
  });
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "request.create",
    entityType: "request",
    entityId: id,
    assetId: input.target_asset_id,
    summary: buildAuditSummary({ action: "request.create", actorEmail: actor.email, detail: "access" }),
    after: { request_type: "access", source: "staff", status: "new" },
  });
  await notifyRequest(id, "admins", "submitted");
  return { id };
}

export async function createPublicRequest(
  linkId: string,
  facilityId: string | null,
  input: PublicRequestInput,
  ipHash: string,
): Promise<{ id: string; statusToken: string }> {
  const id = await insertRequest({
    request_type: "asset",
    title: input.title,
    details: input.details,
    facility_id: facilityId,
    due_on: input.due_on,
    identifiable_residents: input.identifiable_residents,
    intended_uses: input.intended_uses,
    source: "public_link",
    requester_user_id: null,
    requester_email: input.requester_email,
    requester_name: input.requester_name,
    request_link_id: linkId,
    target_asset_id: null,
    deliverable_kinds: input.deliverable_kinds,
  });
  await db().query(
    `insert into asset_library.request_link_submissions (request_link_id, ip_hash) values ($1::uuid, $2)`,
    [linkId, ipHash],
  );
  const statusToken = await statusTokenFor(id);
  logAudit({
    actorEmail: "public:request-link",
    action: "request.create",
    entityType: "request",
    entityId: id,
    summary: buildAuditSummary({ action: "request.create", actorEmail: "public:request-link", detail: "public_link" }),
    after: { request_type: "asset", source: "public_link", status: "new" },
  });
  await notifyRequest(id, "approvers", "submitted");
  return { id, statusToken };
}

export async function countRecentSubmissions(linkId: string, ipHash: string): Promise<number> {
  const { rows } = await db().query<{ n: number }>(
    `select count(*)::int as n
       from asset_library.request_link_submissions
      where request_link_id = $1::uuid
        and ip_hash = $2
        and created_at > now() - interval '1 hour'`,
    [linkId, ipHash],
  );
  return rows[0]?.n ?? 0;
}

export async function publicSubmitAllowed(linkId: string, ipHash: string): Promise<boolean> {
  return submissionAllowed(await countRecentSubmissions(linkId, ipHash));
}

async function userIdByEmail(email: string): Promise<string | null> {
  const { rows } = await db().query<{ id: string }>(
    `select id::text as id from asset_library.app_users where active and email = $1`,
    [email],
  );
  return rows[0]?.id ?? null;
}

async function requestTitle(id: string): Promise<string | null> {
  const { rows } = await db().query<{ title: string }>(
    `select title from asset_library.asset_requests where id = $1::uuid`,
    [id],
  );
  return rows[0]?.title ?? null;
}

async function notifyRequest(
  id: string,
  recipients: "approvers" | "admins" | string,
  notice: "submitted" | "assigned" | "fulfilled" | "updated" | "due_tomorrow" | "overdue",
  dedupeParts?: string[],
): Promise<void> {
  try {
    // "approvers" here means everyone who works the request queue (See Requests).
    const who: NotifyRecipient =
      recipients === "approvers" ? { capability: "requests" } : recipients === "admins" ? recipients : [recipients];
    const staffFacing =
      notice === "submitted" || notice === "assigned" || notice === "due_tomorrow" || notice === "overdue";
    await notify({
      kind: "request_update",
      recipients: who,
      requestNotice: notice,
      displayTitle: await requestTitle(id),
      linkPath: staffFacing ? `/requests/${id}` : `/requests/mine/${id}`,
      entity: { type: "request", id },
      dedupeKey: dedupeKey("request_update", [id, ...(dedupeParts ?? [notice])]),
    });
  } catch (error) {
    console.error("[requests] notify", error instanceof Error ? error.name : "failed");
  }
}

export async function updateStaffRequest(
  id: string,
  patch: RequestPatch,
  actor: { id: string; email: string },
): Promise<StaffRequest | "closed" | "assignee" | "guest_access" | null> {
  const current = await getStaffRequest(id);
  if (!current) return null;
  // A guest's access request opens and closes with its files' answers, not by hand.
  if (current.request_type === "guest_access" && patch.status && patch.status !== current.status) return "guest_access";
  if (
    (current.status === "fulfilled" || current.status === "declined") &&
    patch.status &&
    patch.status !== current.status
  ) {
    return "closed";
  }
  if ("assignee_email" in patch && patch.assignee_email) {
    const staff = (await activeUsersWithCapability("requests")).map((person) => ({ email: person.email, active: true }));
    if (!assigneeAllowed(patch.assignee_email, staff)) return "assignee";
  }
  const nextStatus = patch.status ?? current.status;
  const declining = nextStatus === "declined" && current.status !== "declined";
  await db().query(
    `update asset_library.asset_requests
        set status = $2,
            assignee_email = case when $3::boolean then $4 else assignee_email end,
            due_on = case when $5::boolean then $6::date else due_on end,
            internal_notes = case when $7::boolean then $8 else internal_notes end,
            decline_reason = case when $9::boolean then $10 else decline_reason end,
            declined_at = case when $11::boolean then now() else declined_at end,
            declined_by_email = case when $11::boolean then $12 else declined_by_email end
      where id = $1::uuid`,
    [
      id,
      nextStatus,
      patch.assignee_email !== undefined,
      patch.assignee_email ?? null,
      patch.due_on !== undefined,
      patch.due_on ?? null,
      patch.internal_notes !== undefined,
      patch.internal_notes ?? null,
      patch.decline_reason !== undefined || declining,
      patch.decline_reason ?? (declining ? null : current.decline_reason),
      declining,
      actor.email,
    ],
  );
  if (patch.status && patch.status !== current.status) {
    logAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: patch.status === "declined" ? "request.decline" : "request.status_change",
      entityType: "request",
      entityId: id,
      assetId: current.target_asset_id,
      summary: buildAuditSummary({
        action: patch.status === "declined" ? "request.decline" : "request.status_change",
        actorEmail: actor.email,
        detail: patch.status,
      }),
      before: { status: current.status },
      after: { status: patch.status },
    });
  }
  if (patch.assignee_email !== undefined && patch.assignee_email !== current.assignee_email) {
    logAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: "request.assign",
      entityType: "request",
      entityId: id,
      summary: buildAuditSummary({ action: "request.assign", actorEmail: actor.email }),
      after: { assigned: Boolean(patch.assignee_email) },
    });
  }
  if (patch.assignee_email && patch.assignee_email !== current.assignee_email) {
    const assigneeId = await userIdByEmail(patch.assignee_email);
    if (assigneeId) await notifyRequest(id, assigneeId, "assigned", ["assign"]);
  }
  return getStaffRequest(id);
}

export async function listRequestLinks(): Promise<RequestLinkRow[]> {
  const { rows } = await db().query<RequestLinkRow>(
    `select l.id::text as id, l.token, l.name, l.facility_id::text as facility_id, f.name as facility_name,
            l.access_mode, coalesce((to_jsonb(l) ->> 'password_version')::int, 1) as password_version,
            l.expires_at::text as expires_at, l.active, l.created_by_email,
            l.created_at::text as created_at, l.revoked_at::text as revoked_at
       from asset_library.request_links l
       left join asset_library.facilities f on f.id = l.facility_id
      order by l.created_at desc`,
  );
  return rows;
}

export async function getRequestLinkByToken(token: string): Promise<RequestLinkRow | null> {
  const t = token.trim();
  if (!t || t.length > 128) return null;
  const { rows } = await db().query<RequestLinkRow>(
    `select l.id::text as id, l.token, l.name, l.facility_id::text as facility_id, f.name as facility_name,
            l.access_mode, coalesce((to_jsonb(l) ->> 'password_version')::int, 1) as password_version,
            l.expires_at::text as expires_at, l.active, l.created_by_email,
            l.created_at::text as created_at, l.revoked_at::text as revoked_at
       from asset_library.request_links l
       left join asset_library.facilities f on f.id = l.facility_id
      where l.token = $1`,
    [t],
  );
  return rows[0] ?? null;
}

export async function getRequestLinkPasswordHash(id: string): Promise<string | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<{ password_hash: string | null }>(
    `select password_hash from asset_library.request_links where id = $1::uuid`,
    [id],
  );
  return rows[0]?.password_hash ?? null;
}

export function requestLinkIsOpen(link: RequestLinkRow, now = Date.now()): boolean {
  return requestLinkOpen(link, now);
}

export async function createRequestLink(
  input: RequestLinkInput,
  actor: { id: string; email: string },
): Promise<RequestLinkRow> {
  const token = newToken();
  const passwordHash = input.access_mode === "password" && input.password ? hashPassword(input.password) : null;
  const { rows } = await db().query<{ id: string }>(
    `insert into asset_library.request_links
       (token, name, facility_id, access_mode, password_hash, expires_at, created_by_email)
     values ($1, $2, $3::uuid, $4, $5, $6, $7)
     returning id::text as id`,
    [token, input.name, input.facility_id, input.access_mode, passwordHash, input.expires_at, actor.email],
  );
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "request_link.create",
    entityType: "request_link",
    entityId: rows[0].id,
    summary: buildAuditSummary({ action: "request_link.create", actorEmail: actor.email }),
    after: { access_mode: input.access_mode },
  });
  const link = await getRequestLinkByToken(token);
  if (!link) throw new Error("Failed to load the new request link.");
  return link;
}

export async function revokeRequestLink(id: string, actor: { id: string; email: string }): Promise<RequestLinkRow | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<{ token: string }>(
    `update asset_library.request_links
        set active = false, revoked_at = coalesce(revoked_at, now())
      where id = $1::uuid
      returning token`,
    [id],
  );
  if (!rows[0]) return null;
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "request_link.revoke",
    entityType: "request_link",
    entityId: id,
    summary: buildAuditSummary({ action: "request_link.revoke", actorEmail: actor.email }),
  });
  return getRequestLinkByToken(rows[0].token);
}

export type FulfilResult = {
  url: string | null;
  collectionId: string | null;
  assetPath: string | null;
  lifted: boolean;
};

type RequestError = { error: string; status: number };

const ALREADY_FULFILLED = "This request was already fulfilled.";
const ALREADY_CLOSED = "This request is already closed.";
const RELEASE_ENDED = "This file's photo release has ended, so it can't be shared.";

/** Row lock on the request; a second fulfil waits here, then sees it is no longer open. */
async function lockOpenRequest(client: PoolClient, id: string): Promise<RequestError | null> {
  const { rows } = await client.query<{ status: string }>(
    `select status::text as status from asset_library.asset_requests where id = $1::uuid for update`,
    [id],
  );
  const status = rows[0]?.status;
  if (!status) return { error: "Unknown request.", status: 404 };
  if (status === "fulfilled") return { error: ALREADY_FULFILLED, status: 409 };
  if (status !== "new" && status !== "in_progress") return { error: ALREADY_CLOSED, status: 409 };
  return null;
}

/**
 * One transaction for the whole fulfil: lock the request, create and mark the delivery collection,
 * create the share link, and close the request. A returned error rolls everything back.
 */
async function inRequestTransaction<T extends object>(
  id: string,
  work: (client: PoolClient) => Promise<T | RequestError>,
): Promise<T | RequestError> {
  const client = await db().connect();
  try {
    await client.query("begin");
    const closed = await lockOpenRequest(client, id);
    if (closed) {
      await client.query("rollback");
      return closed;
    }
    const out = await work(client);
    await client.query("error" in out ? "rollback" : "commit");
    return out;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function insertDeliveryCollection(client: PoolClient, name: string): Promise<string> {
  const { rows } = await client.query<{ id: string }>(
    `insert into asset_library.collections (name, description, cover_asset_id, featured)
     values ($1, null, null, false)
     returning id::text as id`,
    [name],
  );
  return rows[0].id;
}

/** Marks the delivery collection inside the transaction. False when the column is not there yet. */
async function markDeliveryInTransaction(client: PoolClient, collectionId: string, requestId: string): Promise<boolean> {
  await client.query("savepoint mark_request_delivery");
  try {
    const { rowCount } = await client.query(
      `update asset_library.collections
          set request_id = $2::uuid
        where id = $1::uuid
          and request_id is null`,
      [collectionId, requestId],
    );
    await client.query("release savepoint mark_request_delivery");
    return (rowCount ?? 0) > 0;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    await client.query("rollback to savepoint mark_request_delivery");
    return false;
  }
}

async function closeRequestFulfilled(
  client: PoolClient,
  id: string,
  actorEmail: string,
  delivery: { collectionId: string; shareLinkId: string } | null,
): Promise<boolean> {
  const { rowCount } = await client.query(
    `update asset_library.asset_requests
        set status = 'fulfilled',
            fulfilled_collection_id = coalesce($2::uuid, fulfilled_collection_id),
            fulfilled_share_link_id = coalesce($3::uuid, fulfilled_share_link_id),
            fulfilled_at = now(),
            fulfilled_by_email = $4
      where id = $1::uuid
        and status in ('new', 'in_progress')`,
    [id, delivery?.collectionId ?? null, delivery?.shareLinkId ?? null, actorEmail],
  );
  return (rowCount ?? 0) > 0;
}

async function createShareInTransaction(
  client: PoolClient,
  collectionId: string,
  input: Parameters<typeof createLibraryShareLink>[1],
  actorEmail: string,
  access: Parameters<typeof createLibraryShareLink>[3],
): Promise<LibraryShareLink | RequestError> {
  try {
    return await createLibraryShareLink(collectionId, input, actorEmail, access, client);
  } catch (error) {
    if (error instanceof ShareAccessSchemaError) {
      return { error: "Share link access is not available yet.", status: 503 };
    }
    throw error;
  }
}

export async function fulfilAssetRequest(
  id: string,
  choice:
    | { kind: "assets"; assetIds: string[] }
    | { kind: "collection"; collectionId: string }
    | { kind: "access"; mode: "link" | "lift" },
  shareBody: Record<string, unknown> | null,
  actor: { id: string; email: string },
  flags: {
    shareLinksEnabled: boolean;
    passwordEnabled: boolean;
    loginEnabled: boolean;
    blockOnRelease: boolean;
  },
): Promise<{ error: string; status: number } | { result: FulfilResult }> {
  const current = await getStaffRequest(id);
  if (!current) return { error: "Unknown request.", status: 404 };
  if (current.status === "fulfilled") return { error: ALREADY_FULFILLED, status: 409 };
  if (current.status === "declined") return { error: ALREADY_CLOSED, status: 409 };
  // A guest's access request is answered file by file (POST /api/requests/[id]/files).
  if (current.request_type === "guest_access") return { error: GUEST_ACCESS_ANSWER, status: 400 };
  if (current.request_type === "access" || choice.kind === "access") {
    if (current.request_type !== "access" || choice.kind !== "access") {
      return { error: "Choose a private link or lift the restriction.", status: 400 };
    }
    const accessResult = await fulfilAccessRequest(id, current, choice, shareBody, actor, flags);
    return accessResult;
  }

  if (!flags.shareLinksEnabled) return { error: "Share links are turned off.", status: 403 };
  const parsedShare = parseLibraryShareBody(shareBody);
  if ("error" in parsedShare) return { error: parsedShare.error, status: 400 };
  const access = parseShareAccessBody(shareBody, {
    passwordEnabled: flags.passwordEnabled,
    loginEnabled: flags.loginEnabled,
    requirePassword: true,
    defaultGate: "link",
  });
  if ("error" in access) {
    return { error: access.error, status: access.error.endsWith("turned off.") ? 403 : 400 };
  }

  let existingCollectionId: string | null = null;
  if (choice.kind === "collection") {
    const existing = await getCollection(choice.collectionId);
    if (!existing) return { error: "Unknown collection.", status: 404 };
    if (existing.request_id) {
      return { error: "That collection is a request delivery. Choose another collection, or pick the files.", status: 400 };
    }
    existingCollectionId = existing.id;
    await Promise.all([
      enforceAssetExpiry({ collectionId: existing.id }),
      enforceReleaseRestrictions({ collectionId: existing.id }),
    ]);
  } else {
    await Promise.all([
      enforceAssetExpiry({ assetIds: choice.assetIds }),
      enforceReleaseRestrictions({ assetIds: choice.assetIds }),
    ]);
  }
  const assetIds = choice.kind === "assets" ? choice.assetIds : [];

  const done = await inRequestTransaction(id, async (client) => {
    let collectionId: string;
    if (existingCollectionId) {
      collectionId = existingCollectionId;
    } else {
      const { rows } = await client.query<{ id: string }>(
        `select id::text as id from asset_library.assets
          where id = any($1::uuid[]) and status = 'approved'
          for share`,
        [assetIds],
      );
      if (rows.length !== assetIds.length) {
        return { error: "Only approved, unrestricted assets can be attached.", status: 400 };
      }
      collectionId = await insertDeliveryCollection(client, requestCollectionName(id, current.title));
      await attachAssetsToCollection(collectionId, assetIds, client);
      // Marked before the link exists, so a failure never leaves a visible delivery collection.
      await markDeliveryInTransaction(client, collectionId, id);
    }
    const link = await createShareInTransaction(client, collectionId, parsedShare.input, actor.email, {
      gate: access.input.gate,
      password: access.input.password,
      allowedEmails: access.input.allowedEmails,
      allowedMinRole: access.input.allowedMinRole,
    });
    if ("error" in link) return link;
    if (!(await closeRequestFulfilled(client, id, actor.email, { collectionId, shareLinkId: link.id }))) {
      return { error: ALREADY_FULFILLED, status: 409 };
    }
    return { link, collectionId };
  });
  if ("error" in done) return done;
  const { link, collectionId } = done;

  if (!existingCollectionId) {
    logAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: "collection.create",
      entityType: "collection",
      entityId: collectionId,
      summary: buildAuditSummary({ action: "collection.create", actorEmail: actor.email, count: assetIds.length }),
      after: { count: assetIds.length },
    });
  }
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "request.fulfil",
    entityType: "request",
    entityId: id,
    summary: buildAuditSummary({ action: "request.fulfil", actorEmail: actor.email }),
    after: { status: "fulfilled", collection_id: collectionId },
  });
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "share_link.create",
    entityType: "share_link",
    entityId: link.id,
    summary: buildAuditSummary({ action: "share_link.create", actorEmail: actor.email }),
    after: { viewer_access: link.viewer_access },
  });
  if (current.requester_user_id) await notifyRequest(id, current.requester_user_id, "fulfilled", ["fulfilled"]);
  return {
    result: {
      url: publicSharePath(link.token),
      collectionId,
      assetPath: null,
      lifted: false,
    },
  };
}

async function fulfilAccessRequest(
  id: string,
  current: StaffRequest,
  choice: { kind: "access"; mode: "link" | "lift" },
  shareBody: Record<string, unknown> | null,
  actor: { id: string; email: string },
  flags: {
    shareLinksEnabled: boolean;
    passwordEnabled: boolean;
    loginEnabled: boolean;
    blockOnRelease: boolean;
  },
): Promise<{ error: string; status: number } | { result: FulfilResult }> {
  const assetId = current.target_asset_id;
  if (!assetId) return { error: "This access request has no file.", status: 400 };
  const assetPath = `/assets/${assetId}`;

  if (choice.mode === "lift") {
    const done = await inRequestTransaction(id, async (client) => {
      const lifted = await liftAssetRestriction(assetId, actor, { blockOnRelease: flags.blockOnRelease });
      if ("error" in lifted) return lifted;
      if (!(await closeRequestFulfilled(client, id, actor.email, null))) {
        return { error: ALREADY_FULFILLED, status: 409 };
      }
      return { ok: true as const };
    });
    if ("error" in done) return done;
    logAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: "request.fulfil",
      entityType: "request",
      entityId: id,
      assetId,
      summary: buildAuditSummary({ action: "request.fulfil", actorEmail: actor.email, detail: "lift" }),
      after: { status: "fulfilled", lifted: true },
    });
    if (current.requester_user_id) await notifyRequest(id, current.requester_user_id, "fulfilled", ["fulfilled"]);
    return { result: { url: null, collectionId: null, assetPath, lifted: true } };
  }

  if (!flags.shareLinksEnabled) return { error: "Share links are turned off.", status: 403 };
  const shareRecord = { ...(shareBody ?? {}) };
  if (!("expires_at" in shareRecord)) shareRecord.expires_at = defaultAccessShareExpiry();
  const parsedShare = parseLibraryShareBody(shareRecord);
  if ("error" in parsedShare) return { error: parsedShare.error, status: 400 };
  const access = parseShareAccessBody(shareRecord, {
    passwordEnabled: flags.passwordEnabled,
    loginEnabled: flags.loginEnabled,
    requirePassword: true,
    defaultGate: flags.loginEnabled ? "login" : "link",
  });
  if ("error" in access) {
    return { error: access.error, status: access.error.endsWith("turned off.") ? 403 : 400 };
  }
  const allowedEmails = access.input.allowedEmails;

  await Promise.all([
    enforceAssetExpiry({ assetIds: [assetId] }),
    enforceReleaseRestrictions({ assetIds: [assetId] }),
  ]);
  const releaseBlocked = await assetHasBlockedRelease(assetId, utcToday());

  const done = await inRequestTransaction(id, async (client) => {
    const { rows: assets } = await client.query<{ status: string; restriction_reason: string | null }>(
      `select status::text as status, restriction_reason
         from asset_library.assets where id = $1::uuid
         for share`,
      [assetId],
    );
    const assetStatus = assets[0]?.status;
    if (!assetStatus) return { error: "This access request has no file.", status: 404 };
    if (assetStatus === "archived") {
      return { error: "This file is archived, so it cannot be shared.", status: 400 };
    }
    if (assetStatus !== "restricted" && assetStatus !== "approved") {
      return { error: "This file cannot be shared.", status: 400 };
    }
    // A revoked or expired photo release means no new share links (AGENTS.md).
    if (!restrictedGrantAllowed({ restrictionReason: assets[0].restriction_reason, releaseBlocked })) {
      return { error: RELEASE_ENDED, status: 409 };
    }

    const collectionId = await insertDeliveryCollection(client, requestCollectionName(id, current.title));
    await attachAssetsToCollection(collectionId, [assetId], client);
    const marked = await markDeliveryInTransaction(client, collectionId, id);
    if (assetStatus === "restricted" && !marked) {
      return { error: "A private link to a restricted file is not available yet.", status: 503 };
    }

    const link = await createShareInTransaction(client, collectionId, parsedShare.input, actor.email, {
      gate: access.input.gate,
      password: access.input.password,
      allowedEmails,
      allowedMinRole: access.input.allowedMinRole,
    });
    if ("error" in link) return link;
    if (!(await closeRequestFulfilled(client, id, actor.email, { collectionId, shareLinkId: link.id }))) {
      return { error: ALREADY_FULFILLED, status: 409 };
    }
    return { link, collectionId, assetStatus };
  });
  if ("error" in done) return done;
  const { link, collectionId, assetStatus } = done;

  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "collection.create",
    entityType: "collection",
    entityId: collectionId,
    assetId,
    summary: buildAuditSummary({ action: "collection.create", actorEmail: actor.email, count: 1 }),
    after: { count: 1 },
  });
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action: "request.fulfil",
    entityType: "request",
    entityId: id,
    assetId,
    summary: buildAuditSummary({ action: "request.fulfil", actorEmail: actor.email, detail: "link" }),
    after: { status: "fulfilled" },
  });
  if (assetStatus === "restricted") {
    logAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: "share_link.restricted_grant",
      entityType: "share_link",
      entityId: link.id,
      assetId,
      summary: restrictedAccessShareSummary(current.requester_email),
      after: { viewer_access: link.viewer_access },
    });
  } else {
    logAudit({
      actorUserId: actor.id,
      actorEmail: actor.email,
      action: "share_link.create",
      entityType: "share_link",
      entityId: link.id,
      assetId,
      summary: buildAuditSummary({ action: "share_link.create", actorEmail: actor.email }),
      after: { viewer_access: link.viewer_access },
    });
  }
  const url = publicSharePath(link.token);
  if (current.requester_user_id) await notifyRequest(id, current.requester_user_id, "fulfilled", ["fulfilled"]);
  return { result: { url, collectionId, assetPath, lifted: false } };
}

export async function notifyDueAssetRequests(today = utcDay()): Promise<{ tomorrow: number; overdue: number }> {
  const tomorrow = addUtcDays(today, 1);
  let rows: { id: string; assignee_email: string | null; due_on: string }[] = [];
  try {
    const result = await db().query<{ id: string; assignee_email: string | null; due_on: string }>(
      `select id::text as id, assignee_email, due_on::text as due_on
         from asset_library.asset_requests
        where status in ('new', 'in_progress')
          and due_on is not null
          and due_on <= $1::date`,
      [tomorrow],
    );
    rows = result.rows;
  } catch (error) {
    if (isMissingRelation(error)) return { tomorrow: 0, overdue: 0 };
    throw error;
  }
  let tomorrowCount = 0;
  let overdueCount = 0;
  for (const row of rows) {
    const notice = row.due_on === tomorrow ? "due_tomorrow" : row.due_on < today ? "overdue" : null;
    if (!notice) continue;
    const assigneeId = row.assignee_email ? await userIdByEmail(row.assignee_email) : null;
    await notifyRequest(row.id, assigneeId ?? "approvers", notice, [notice, today]);
    if (notice === "due_tomorrow") tomorrowCount += 1;
    else overdueCount += 1;
  }
  return { tomorrow: tomorrowCount, overdue: overdueCount };
}

export async function setRequestExample(
  id: string,
  file: { path: string; filename: string; mime: string; size: number },
): Promise<void> {
  if (!isUuid(id)) return;
  await db().query(
    `update asset_library.asset_requests
        set example_object_path = $2,
            example_filename = $3,
            example_mime = $4,
            example_size_bytes = $5
      where id = $1::uuid`,
    [id, file.path, file.filename.slice(0, 200), file.mime, file.size],
  );
}

/** Server-only. The path is not safe to send to the browser. */
export async function getRequestExampleObject(
  id: string,
): Promise<{ path: string; filename: string | null; mime: string | null } | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<{ path: string; filename: string | null; mime: string | null }>(
    `select example_object_path as path, example_filename as filename, example_mime as mime
       from asset_library.asset_requests
      where id = $1::uuid and example_object_path is not null`,
    [id],
  );
  const row = rows[0];
  if (!row?.path) return null;
  return row;
}
