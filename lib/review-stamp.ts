import "server-only";

import { createHash } from "node:crypto";
import { db } from "./db";
import { isMissingRelation } from "./pg-errors";

/**
 * A short fingerprint of the Review queue (Review page fixes, item 1): files waiting for review and
 * sent back, when they last changed, and the AI readings finished for them. The Review pages render
 * it; GET /api/review/stamp returns the current one, so a page holding unsaved edits can say the list
 * changed without refreshing. No file names or ids.
 */
export type ReviewStamp = { stamp: string; latest: string | null; pending: number };

type Row = { pending: number; total: number; updated: string | null; latest: string | null };

export async function reviewStamp(): Promise<ReviewStamp> {
  const { rows } = await db().query<Row>(
    `select count(*) filter (where a.status = 'pending')::int as pending,
            count(*)::int as total,
            max(a.updated_at)::text as updated,
            max(a.created_at)::text as latest
       from asset_library.assets a
      where a.status in ('pending', 'rejected')`,
  );
  const row = rows[0] ?? { pending: 0, total: 0, updated: null, latest: null };
  let readings = "";
  try {
    const { rows: read } = await db().query<{ n: number; at: string | null }>(
      `select count(*)::int as n, max(an.analyzed_at)::text as at
         from asset_library.asset_ai_analysis an
         join asset_library.assets a on a.id = an.asset_id
        where a.status in ('pending', 'rejected') and an.status = 'done'`,
    );
    readings = `${read[0]?.n ?? 0}:${read[0]?.at ?? ""}`;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  const source = `${row.pending}:${row.total}:${row.updated ?? ""}:${row.latest ?? ""}:${readings}`;
  return {
    stamp: createHash("sha256").update(source).digest("base64url").slice(0, 16),
    latest: row.latest,
    pending: row.pending,
  };
}
