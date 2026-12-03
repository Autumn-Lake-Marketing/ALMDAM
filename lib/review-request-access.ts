import "server-only";

import type { PoolClient } from "pg";
import { db } from "./db";
import { isMissingRelation } from "./pg-errors";

/**
 * The database side of review-request access (decisions of Oct 25, 2026, item 9), kept small so
 * lib/auth.ts and lib/assets.ts can load it without the rest of lib/review-requests.ts.
 */

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Files this person was asked to review, with the request still open and the file still waiting for
 * review (pending or sent back, stored files not deleted). Read with the person on every request
 * (lib/auth.ts, lib/ai-access.ts), so closing a request or deciding the file ends their access on
 * their next click. [] before the migration.
 */
export async function openReviewFileIds(userId: string): Promise<string[]> {
  if (!UUID_RE.test(userId)) return [];
  try {
    const { rows } = await db().query<{ asset_id: string }>(
      `select distinct r.asset_id::text as asset_id
         from asset_library.review_requests r
         join asset_library.assets a on a.id = r.asset_id
        where r.reviewer_user_id = $1::uuid
          and r.status = 'open'
          and a.status in ('pending', 'rejected')
          and (to_jsonb(a)->>'purged_at') is null`,
      [userId],
    );
    return rows.map((row) => row.asset_id);
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

/**
 * Closes the open requests on a file (or several, for a batch decision) once someone decides it
 * (inside that decision's transaction).
 * `own` is the request the decision came through: it closes as approved or rejected; every other
 * open request closes as "decided elsewhere". Without the tables this does nothing.
 */
export async function closeReviewRequestsForDecision(
  client: Pick<PoolClient, "query">,
  assetId: string | readonly string[],
  actorEmail: string,
  own?: { requestId: string; outcome: "approved" | "rejected" },
): Promise<void> {
  const assetIds = typeof assetId === "string" ? [assetId] : [...assetId];
  if (assetIds.length === 0) return;
  await client.query("savepoint review_requests_close");
  try {
    if (own) {
      await client.query(
        `update asset_library.review_requests
            set status = 'done', outcome = $3, closed_at = now(), closed_by_email = $2
          where id = $1::uuid and status = 'open'`,
        [own.requestId, actorEmail, own.outcome],
      );
    }
    await client.query(
      `update asset_library.review_requests
          set status = 'done', outcome = 'decided_elsewhere', closed_at = now(), closed_by_email = $2
        where asset_id = any($1::uuid[]) and status = 'open'`,
      [assetIds, actorEmail],
    );
    await client.query("release savepoint review_requests_close");
  } catch (error) {
    await client.query("rollback to savepoint review_requests_close");
    if (!isMissingRelation(error)) throw error;
  }
}
