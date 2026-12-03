import "server-only";

import { isUuid } from "./assets";
import { db } from "./db";
import { isMissingRelation, pgErrorCode } from "./pg-errors";

/**
 * Extra facts a reviewer needs about one file that the file page spreads across tabs: other
 * files with the same content or name, the decisions recorded in Activity, and the expiry
 * fields. Read-only.
 */

export type OtherCopy = { id: string; filename: string; status: string; matched_by: "hash" | "filename" };

/**
 * Other files with the same content (any file or version with the same SHA-256 as this file or
 * one of its versions), then other files with the same name. Any status, rejected included, like
 * the upload duplicate check.
 */
export async function findOtherCopies(assetId: string, limit = 10): Promise<OtherCopy[]> {
  if (!isUuid(assetId)) return [];
  const { rows } = await db().query<OtherCopy>(
    `with me as (
       select a.id, a.content_sha256, lower(a.filename) as name_key
         from asset_library.assets a where a.id = $1::uuid
     ),
     hashes as (
       select content_sha256 as hash from me where content_sha256 is not null
       union
       select v.content_sha256 from asset_library.asset_versions v
        where v.asset_id = $1::uuid and v.content_sha256 is not null
     ),
     same_content as (
       select a.id from asset_library.assets a join hashes h on a.content_sha256 = h.hash where a.id <> $1::uuid
       union
       select v.asset_id from asset_library.asset_versions v join hashes h on v.content_sha256 = h.hash where v.asset_id <> $1::uuid
     )
     select id, filename, status, matched_by from (
       select a.id::text as id, a.filename, a.status::text as status, 'hash' as matched_by, a.created_at, 0 as rank
         from asset_library.assets a where a.id in (select id from same_content)
       union all
       select a.id::text, a.filename, a.status::text, 'filename', a.created_at, 1
         from asset_library.assets a, me
        where lower(a.filename) = me.name_key and a.id <> me.id and a.id not in (select id from same_content)
     ) found
     order by rank, created_at desc, id
     limit $2`,
    [assetId, limit],
  );
  return rows;
}

export type DecisionHistoryRow = {
  occurred_at: string;
  action: string;
  actor_email: string | null;
  by_ai_app: boolean;
  summary: string;
};

/** Actions that tell a reviewer how the file got here. */
export const REVIEW_HISTORY_ACTIONS = [
  "asset.upload",
  "asset.version_upload",
  "asset.version_added_needs_review",
  "asset.approve",
  "asset.reject",
  "asset.restrict",
  "asset.unrestrict",
  "asset.archive",
  "asset.restore",
  "asset.expired",
  "asset.expiry_set",
  "asset.expiry_extended",
  "asset.expiry_cleared",
  "asset.rejected_kept",
  "asset.rejected_keep_cleared",
  "asset.rejected_purged",
  "bulk.approve",
  "bulk.archive",
  "release.link",
  "release.unlink",
  "release.auto_restrict",
] as const;

/**
 * Newest first. Rows exist only while Activity was on when they happened. Reject reasons are
 * never stored in Activity; the current one is on the file.
 */
export async function reviewDecisionHistory(assetId: string, limit = 20): Promise<DecisionHistoryRow[]> {
  if (!isUuid(assetId)) return [];
  try {
    const { rows } = await db().query<DecisionHistoryRow>(
      `select l.occurred_at::text as occurred_at, l.action, l.actor_email,
              coalesce(to_jsonb(l)->>'actor_kind', 'user') = 'ai' as by_ai_app,
              l.summary
         from asset_library.audit_log l
        where l.asset_id = $1::uuid and l.action = any($2::text[])
        order by l.occurred_at desc, l.id desc
        limit $3`,
      [assetId, [...REVIEW_HISTORY_ACTIONS], limit],
    );
    return rows;
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

export type ExpiryRow = {
  id: string;
  filename: string;
  status: string;
  restriction_reason: string | null;
  expires_at: string | null;
  expiry_action: string | null;
  expired_at: string | null;
};

/** Expiry fields for set_expiry's preview. A database without the expiry columns reads as none. */
export async function loadExpiryRows(ids: readonly string[]): Promise<Map<string, ExpiryRow>> {
  const uuids = ids.filter((id) => isUuid(id));
  const out = new Map<string, ExpiryRow>();
  if (uuids.length === 0) return out;
  try {
    const { rows } = await db().query<ExpiryRow>(
      `select id::text as id, filename, status::text as status, restriction_reason,
              expires_at::text as expires_at, expiry_action, expired_at::text as expired_at
         from asset_library.assets where id = any($1::uuid[])`,
      [uuids],
    );
    for (const row of rows) out.set(row.id, row);
  } catch (error) {
    if (pgErrorCode(error) !== "42703") throw error;
  }
  return out;
}
