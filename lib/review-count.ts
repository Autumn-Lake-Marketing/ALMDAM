import "server-only";
import { db } from "./db";
import { isMissingRelation } from "./pg-errors";

/** Short, so the header badge is current after an upload refreshes the page (Review page fixes, item 1). */
const TTL_MS = 5_000;

let cache: { count: number; at: number } | null = null;

/** Pending assets awaiting review. Cached briefly so the nav does not query on every click. */
export async function countAssetsAwaitingReview(): Promise<number> {
  const now = Date.now();
  if (cache && now - cache.at < TTL_MS) return cache.count;
  try {
    const { rows } = await db().query<{ n: number }>(
      `select count(*)::int as n from asset_library.assets where status = 'pending'`,
    );
    const count = rows[0]?.n ?? 0;
    cache = { count, at: now };
    return count;
  } catch (error) {
    if (isMissingRelation(error)) return 0;
    throw error;
  }
}
