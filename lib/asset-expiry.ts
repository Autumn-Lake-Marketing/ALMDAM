/**
 * Asset expiry enforcement, warnings, and the admin bypass-role setting.
 */

import { buildAuditSummary, logAudit } from "./audit";
import {
  ASSET_EXPIRED_REASON,
  ASSET_EXPIRY_ACTOR,
  ASSET_EXPIRY_WARNING_DAYS,
  DEFAULT_EXPIRY_BYPASS_ROLE,
  daysUntilExpiry,
  isAutoExpired,
  parseExpiryBypassRole,
  utcDay,
  type ExpiryAction,
} from "./asset-expiry-rules";
import { hasRole, normalizeAuthEmail, type AppRole } from "./auth-rules";
import { db } from "./db";
import { isMissingAppSettings, assetExpiryEnabled, getFeatureFlags, readStringSetting } from "./feature-flags";
import { notify } from "./notifications";
import { titleFromFilename } from "./download-presets";
import { dedupeKey, notificationTitle, shortId } from "./notification-rules";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export type ExpiryScope = {
  assetIds?: readonly string[];
  collectionId?: string;
};

type ExpiredRow = {
  id: string;
  expires_at: string;
  uploaded_by: string | null;
  expiry_action: string;
  status: string;
  filename: string;
};

function emailFromUploadedBy(value: string | null): string | null {
  if (!value) return null;
  const angle = value.match(/<([^<>]+)>/);
  return normalizeAuthEmail(angle ? angle[1] : value);
}

export async function getExpiryBypassRole(): Promise<AppRole> {
  try {
    const { rows } = await db().query<{ value: unknown }>(
      `select value from asset_library.app_settings where key = 'asset_expiry_bypass_role'`,
    );
    return parseExpiryBypassRole(readStringSetting(rows[0]?.value));
  } catch (error) {
    if (isMissingAppSettings(error)) return DEFAULT_EXPIRY_BYPASS_ROLE;
    throw error;
  }
}

export async function saveExpiryBypassRole(role: AppRole, updatedByEmail: string): Promise<void> {
  await db().query(
    `insert into asset_library.app_settings (key, value, updated_at, updated_by_email)
     values ('asset_expiry_bypass_role', to_jsonb($1::text), now(), $2)
     on conflict (key) do update
       set value = excluded.value,
           updated_at = now(),
           updated_by_email = excluded.updated_by_email`,
    [role, updatedByEmail],
  );
}

function scopeFilter(scope: ExpiryScope, params: unknown[], column: string): string {
  const parts: string[] = [];
  if (scope.assetIds) {
    const ids = scope.assetIds.filter((id) => isUuid(id));
    if (ids.length === 0) return "and false";
    params.push(ids);
    parts.push(`${column} = any($${params.length}::uuid[])`);
  }
  if (scope.collectionId) {
    if (!isUuid(scope.collectionId)) return "and false";
    params.push(scope.collectionId);
    parts.push(
      `${column} in (select ca.asset_id from asset_library.collection_assets ca where ca.collection_id = $${params.length}::uuid)`,
    );
  }
  return parts.length > 0 ? `and ${parts.join(" and ")}` : "";
}

/**
 * Mirrors `keepsOtherRestriction`: a row already restricted for another reason (release, manual,
 * or no recorded reason) keeps its status and reason; the job only stamps `expired_at`.
 * Right-hand sides in an UPDATE read the old row, so every CASE sees the pre-update values.
 */
const KEEP_OTHER_RESTRICTION_SQL = `(a.status = 'restricted' and a.restriction_reason is distinct from '${ASSET_EXPIRED_REASON}')`;

/**
 * One update: due assets become restricted or archived. Already-expired rows are left alone.
 * A row already restricted for another reason keeps that reason (see `keepsOtherRestriction`).
 * No-op when the module is off (rows that already expired stay as they are).
 */
export async function enforceAssetExpiry(scope: ExpiryScope = {}): Promise<{ expired: string[] }> {
  const flags = await getFeatureFlags();
  if (!assetExpiryEnabled(flags)) return { expired: [] };
  if (scope.assetIds && scope.assetIds.filter((id) => isUuid(id)).length === 0 && scope.assetIds) {
    return { expired: [] };
  }

  const params: unknown[] = [ASSET_EXPIRY_ACTOR];
  const filter = scopeFilter(scope, params, "a.id");
  let rows: ExpiredRow[] = [];
  try {
    const result = await db().query<ExpiredRow>(
      `update asset_library.assets a
          set pre_expiry_status = a.status,
              status = case when ${KEEP_OTHER_RESTRICTION_SQL} then a.status
                            when a.expiry_action = 'archive' then 'archived'::asset_library.asset_status
                            else 'restricted'::asset_library.asset_status end,
              restriction_reason = case when ${KEEP_OTHER_RESTRICTION_SQL} then a.restriction_reason
                                        when a.expiry_action = 'archive' then null
                                        else '${ASSET_EXPIRED_REASON}' end,
              restricted_at = case when ${KEEP_OTHER_RESTRICTION_SQL} then a.restricted_at
                                   when a.expiry_action = 'archive' then null else now() end,
              restricted_by = case when ${KEEP_OTHER_RESTRICTION_SQL} then a.restricted_by
                                   when a.expiry_action = 'archive' then null else $1 end,
              approved_at = null,
              approved_by = null,
              rejection_reason = null,
              rejected_at = null,
              rejected_by = null,
              expired_at = now()
        where a.expires_at is not null
          and a.expires_at <= now()
          and a.expired_at is null
          and a.status in ('approved', 'pending', 'restricted')
          ${filter}
        returning a.id::text as id,
                  a.expires_at::text as expires_at,
                  a.uploaded_by,
                  a.expiry_action,
                  a.status::text as status,
                  a.filename`,
      params,
    );
    rows = result.rows;
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
    if (code === "42703" || code === "42P01") return { expired: [] };
    throw error;
  }

  if (rows.length === 0) return { expired: [] };

  logAudit(
    rows.map((row) => ({
      actorEmail: ASSET_EXPIRY_ACTOR,
      action: "asset.expired",
      entityType: "asset" as const,
      entityId: row.id,
      assetId: row.id,
      summary: buildAuditSummary({ action: "asset.expired", actorEmail: ASSET_EXPIRY_ACTOR }),
      after: { expiry_action: row.expiry_action, status: row.status },
    })),
  );

  const { rows: admins } = await db().query<{ id: string }>(
    `select id::text as id from asset_library.app_users where active and role = 'admin'`,
  );
  const adminIds = admins.map((row) => row.id);

  for (const row of rows) {
    const day = row.expires_at.slice(0, 10);
    const uploader = emailFromUploadedBy(row.uploaded_by);
    const recipients: string[] = [...adminIds];
    if (uploader) {
      const { rows: staff } = await db().query<{ id: string }>(
        `select id::text as id from asset_library.app_users where active and email = $1`,
        [uploader],
      );
      for (const person of staff) {
        if (!recipients.includes(person.id)) recipients.push(person.id);
      }
    }
    if (recipients.length === 0) continue;
    await notify({
      kind: "asset_expired",
      recipients,
      linkPath: `/assets/${row.id}`,
      entity: { type: "asset", id: row.id },
      dedupeKey: dedupeKey("asset_expired", [row.id, day]),
      displayTitle: titleFromFilename(row.filename),
      title: notificationTitle({
        kind: "asset_expired",
        entityId: row.id,
        displayTitle: titleFromFilename(row.filename),
      }),
    });
  }

  return { expired: rows.map((row) => row.id) };
}

/** 14-day warnings. One notification per asset and expiry date. */
export async function warnExpiringAssets(): Promise<{ warned: number }> {
  const flags = await getFeatureFlags();
  if (!assetExpiryEnabled(flags)) return { warned: 0 };

  let rows: { id: string; expires_at: string; uploaded_by: string | null; filename: string }[] = [];
  try {
    const result = await db().query<{ id: string; expires_at: string; uploaded_by: string | null; filename: string }>(
      `select id::text as id, expires_at::text as expires_at, uploaded_by, filename
         from asset_library.assets
        where expires_at is not null
          and expired_at is null
          and expires_at > now()
          and expires_at <= now() + ($1::int * interval '1 day')
          and status in ('approved', 'pending', 'restricted')`,
      [ASSET_EXPIRY_WARNING_DAYS],
    );
    rows = result.rows;
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
    if (code === "42703" || code === "42P01") return { warned: 0 };
    throw error;
  }

  const { rows: admins } = await db().query<{ id: string }>(
    `select id::text as id from asset_library.app_users where active and role = 'admin'`,
  );
  let warned = 0;
  for (const row of rows) {
    const day = row.expires_at.slice(0, 10);
    const days = daysUntilExpiry(row.expires_at) ?? ASSET_EXPIRY_WARNING_DAYS;
    const recipients = [...admins.map((admin) => admin.id)];
    const uploader = emailFromUploadedBy(row.uploaded_by);
    if (uploader) {
      const { rows: staff } = await db().query<{ id: string }>(
        `select id::text as id from asset_library.app_users where active and email = $1`,
        [uploader],
      );
      for (const person of staff) {
        if (!recipients.includes(person.id)) recipients.push(person.id);
      }
    }
    if (recipients.length === 0) continue;
    const result = await notify({
      kind: "asset_expiring",
      recipients,
      linkPath: `/assets/${row.id}`,
      entity: { type: "asset", id: row.id },
      dedupeKey: dedupeKey("asset_expiring", [row.id, day]),
      days,
      displayTitle: titleFromFilename(row.filename),
      title: notificationTitle({
        kind: "asset_expiring",
        entityId: row.id,
        days,
        displayTitle: titleFromFilename(row.filename),
      }),
    });
    warned += result.inserted > 0 ? 1 : 0;
  }
  return { warned };
}

/** Photo releases expiring within 14 days, and those already expired. Admins and approvers. */
export async function notifyReleaseExpiry(): Promise<{ expiring: number; expired: number }> {
  const flags = await getFeatureFlags();
  if (!flags.notifications_enabled) return { expiring: 0, expired: 0 };

  const today = utcDay();
  let expiringRows: { id: string; expires_on: string }[] = [];
  let expiredRows: { id: string; expires_on: string }[] = [];
  try {
    const expiring = await db().query<{ id: string; expires_on: string }>(
      `select id::text as id, expires_on::text as expires_on
         from asset_library.photo_releases
        where revoked_at is null
          and expires_on is not null
          and expires_on > $1::date
          and expires_on <= $1::date + $2::int`,
      [today, ASSET_EXPIRY_WARNING_DAYS],
    );
    const expired = await db().query<{ id: string; expires_on: string }>(
      `select id::text as id, expires_on::text as expires_on
         from asset_library.photo_releases
        where revoked_at is null
          and expires_on is not null
          and expires_on <= $1::date`,
      [today],
    );
    expiringRows = expiring.rows;
    expiredRows = expired.rows;
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
    if (code === "42P01" || code === "42703") return { expiring: 0, expired: 0 };
    throw error;
  }

  let expiring = 0;
  let expired = 0;
  for (const row of expiringRows) {
    const days = daysUntilExpiry(`${row.expires_on}T00:00:00.000Z`) ?? ASSET_EXPIRY_WARNING_DAYS;
    const result = await notify({
      kind: "release_expiring",
      recipients: "approvers",
      linkPath: `/releases/${row.id}`,
      entity: { type: "release", id: row.id },
      dedupeKey: dedupeKey("release_expiring", [row.id, row.expires_on]),
      days,
      title: notificationTitle({ kind: "release_expiring", entityId: row.id, days }),
    });
    if (result.inserted > 0) expiring += 1;
  }
  for (const row of expiredRows) {
    const result = await notify({
      kind: "release_expired",
      recipients: "approvers",
      linkPath: `/releases/${row.id}`,
      entity: { type: "release", id: row.id },
      dedupeKey: dedupeKey("release_expired", [row.id, row.expires_on]),
      title: notificationTitle({ kind: "release_expired", entityId: row.id }),
    });
    if (result.inserted > 0) expired += 1;
  }
  return { expiring, expired };
}

export function pendingAssetNotice(
  assetId: string,
  origin?: string | null,
  displayTitle?: string | null,
): Promise<{ inserted: number }> {
  return notify({
    kind: "review_pending",
    recipients: { capability: "review_queue" },
    linkPath: "/review",
    entity: { type: "asset", id: assetId },
    dedupeKey: dedupeKey("review_pending", [assetId]),
    displayTitle,
    count: 1,
    origin,
  });
}

/** One bell row for a multi-file upload. A single file uses its display title. */
export function pendingBatchNotice(input: {
  assetIds: string[];
  displayTitle?: string | null;
  origin?: string | null;
}): Promise<{ inserted: number }> {
  const ids = [...new Set(input.assetIds.filter(Boolean))];
  if (ids.length === 0) return Promise.resolve({ inserted: 0 });
  if (ids.length === 1) return pendingAssetNotice(ids[0], input.origin, input.displayTitle);
  return notify({
    kind: "review_pending",
    recipients: { capability: "review_queue" },
    linkPath: "/review",
    entity: { type: "asset", id: ids[0] },
    dedupeKey: dedupeKey("review_pending", ["batch", ...ids.slice().sort()]),
    count: ids.length,
    origin: input.origin,
  });
}

export async function setAssetExpiry(input: {
  assetId: string;
  expiresAt: string | null;
  expiryAction: ExpiryAction;
  actor: { id: string; email: string; role: AppRole };
  audit?: boolean;
}): Promise<{ error: string; status: number } | { ok: true; restored: boolean }> {
  const flags = await getFeatureFlags();
  if (!assetExpiryEnabled(flags)) return { error: "Asset expiry is turned off.", status: 403 };
  if (!isUuid(input.assetId)) return { error: "Not found", status: 404 };

  const { rows } = await db().query<{
    status: string;
    restriction_reason: string | null;
    expired_at: string | null;
    pre_expiry_status: string | null;
    expires_at: string | null;
    expiry_action: string;
  }>(
    `select status::text as status, restriction_reason, expired_at::text as expired_at,
            pre_expiry_status::text as pre_expiry_status, expires_at::text as expires_at, expiry_action
       from asset_library.assets where id = $1`,
    [input.assetId],
  );
  const asset = rows[0];
  if (!asset) return { error: "Not found", status: 404 };

  const auto = isAutoExpired({
    status: asset.status,
    restrictionReason: asset.restriction_reason,
    expiredAt: asset.expired_at,
  });
  if (auto && input.actor.role !== "admin") {
    return { error: "Only an admin can extend an expired asset.", status: 403 };
  }
  if (
    (asset.status === "pending" || asset.status === "rejected" || asset.status === "archived") &&
    !hasRole(input.actor.role, "approver")
  ) {
    return { error: "Not found", status: 404 };
  }

  const restored = auto;
  if (restored) {
    await db().query(
      `update asset_library.assets
          set expires_at = $2::timestamptz,
              expiry_action = $3,
              status = coalesce(pre_expiry_status, 'approved'::asset_library.asset_status),
              pre_expiry_status = null,
              expired_at = null,
              restriction_reason = case when restriction_reason = 'asset_expired' then null else restriction_reason end,
              restricted_at = case when restriction_reason = 'asset_expired' then null else restricted_at end,
              restricted_by = case when restriction_reason = 'asset_expired' then null else restricted_by end
        where id = $1`,
      [input.assetId, input.expiresAt, input.expiryAction],
    );
  } else {
    await db().query(
      `update asset_library.assets
          set expires_at = $2::timestamptz,
              expiry_action = $3
        where id = $1`,
      [input.assetId, input.expiresAt, input.expiryAction],
    );
  }

  const action = restored ? "asset.expiry_extended" : input.expiresAt ? "asset.expiry_set" : "asset.expiry_cleared";
  if (input.audit !== false) logAudit({
    actorUserId: input.actor.id,
    actorEmail: input.actor.email,
    action,
    entityType: "asset",
    entityId: input.assetId,
    assetId: input.assetId,
    summary: buildAuditSummary({
      action,
      actorEmail: input.actor.email,
      detail: shortId(input.assetId),
    }),
    before: { expires_at: asset.expires_at, expiry_action: asset.expiry_action, status: asset.status },
    after: { expires_at: input.expiresAt, expiry_action: input.expiryAction, restored },
  });

  if (input.expiresAt && new Date(input.expiresAt).getTime() <= Date.now()) {
    await enforceAssetExpiry({ assetIds: [input.assetId] });
  }
  return { ok: true, restored };
}

/** Expiry fields used by Approve and lifting a restriction. Missing columns read as not expired. */
export async function loadExpiryState(
  assetIds: readonly string[],
): Promise<Map<string, { expiredAt: string | null; restrictionReason: string | null }>> {
  const ids = assetIds.filter((id) => isUuid(id));
  const out = new Map<string, { expiredAt: string | null; restrictionReason: string | null }>();
  if (ids.length === 0) return out;
  try {
    const { rows } = await db().query<{ id: string; expired_at: string | null; restriction_reason: string | null }>(
      `select id::text as id, expired_at::text as expired_at, restriction_reason
         from asset_library.assets where id = any($1::uuid[])`,
      [ids],
    );
    for (const row of rows) {
      out.set(row.id, { expiredAt: row.expired_at, restrictionReason: row.restriction_reason });
    }
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
    if (code === "42703") return out;
    throw error;
  }
  return out;
}

/**
 * After an admin approves or lifts a restriction on an expired file: clear the expiry the same way
 * extending does, so the nightly job does not put it straight back. Callers check
 * `approveExpiryBlock` first. No-op for a file that has not expired.
 */
export async function clearExpiryAfterApproval(
  assetId: string,
  actor: { id?: string | null; email: string },
): Promise<boolean> {
  if (!isUuid(assetId)) return false;
  const { rows } = await db().query<{ expires_at: string | null; expiry_action: string }>(
    `with prior as (
       select id, expires_at, expiry_action from asset_library.assets
        where id = $1::uuid and expired_at is not null
        for update
     )
     update asset_library.assets a
        set expires_at = null,
            expired_at = null,
            pre_expiry_status = null
       from prior
      where a.id = prior.id
      returning prior.expires_at::text as expires_at, prior.expiry_action`,
    [assetId],
  );
  const prior = rows[0];
  if (!prior) return false;
  logAudit({
    actorUserId: actor.id ?? null,
    actorEmail: actor.email,
    action: "asset.expiry_cleared",
    entityType: "asset",
    entityId: assetId,
    assetId,
    summary: buildAuditSummary({ action: "asset.expiry_cleared", actorEmail: actor.email, detail: shortId(assetId) }),
    before: { expires_at: prior.expires_at, expiry_action: prior.expiry_action },
    after: { expires_at: null, expiry_action: prior.expiry_action, restored: true },
  });
  return true;
}

export { shortId };
