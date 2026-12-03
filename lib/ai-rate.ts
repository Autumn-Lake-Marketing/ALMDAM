import "server-only";

import { db } from "./db";
import { rateDecision, rateWindowStart, type AiRateBucket, type RateDecision } from "./ai-rate-rules";

/**
 * Counts one call for a connection and bucket and says whether it is allowed. One row per
 * connection and bucket: a call in a new fixed window (minute, or UTC day) resets it to 1.
 * Shared by every server instance, unlike the per-instance upload limits.
 */
export async function countAiCall(
  connectionId: string,
  bucket: AiRateBucket,
  now: number = Date.now(),
): Promise<RateDecision & { count: number }> {
  const windowStart = new Date(rateWindowStart(bucket, now)).toISOString();
  const { rows } = await db().query<{ count: number }>(
    `insert into asset_library.ai_rate_windows (connection_id, bucket, window_start, count)
     values ($1::uuid, $2, $3::timestamptz, 1)
     on conflict (connection_id, bucket) do update
       set count = case when ai_rate_windows.window_start = excluded.window_start
                        then ai_rate_windows.count + 1 else 1 end,
           window_start = excluded.window_start
     returning count`,
    [connectionId, bucket, windowStart],
  );
  const count = rows[0]?.count ?? 1;
  return { ...rateDecision(bucket, count, now), count };
}
