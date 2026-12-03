import "server-only";

import { db } from "./db";
import { isMissingRelation, pgErrorCode } from "./pg-errors";
import {
  liveCounters,
  summarizeUsage,
  usageDayStart,
  type AiUsageSummary,
  type LiveCounters,
  type RateWindowRow,
  type UsageCountRow,
} from "./ai-usage-rules";

/**
 * Usage per AI connection from the `ai.tool_call` Activity rows (always written, even with the
 * Activity log off) and the rate counters. Only counts, tool names, outcomes, and times are read:
 * never tool arguments or summaries. A database without the AI columns reads as no usage.
 */

export type ConnectionUsage = { summary: AiUsageSummary | null; live: LiveCounters };

function missingColumns(error: unknown): boolean {
  return isMissingRelation(error) || pgErrorCode(error) === "42703";
}

/** Usage for these connections over the last 30 days, plus what their rate counters say now. */
export async function loadConnectionUsage(connectionIds: readonly string[], now = Date.now()): Promise<Map<string, ConnectionUsage>> {
  const out = new Map<string, ConnectionUsage>();
  if (connectionIds.length === 0) return out;
  const ids = [...new Set(connectionIds)];
  let counts: UsageCountRow[] = [];
  let windows: RateWindowRow[] = [];
  try {
    const [countResult, windowResult] = await Promise.all([
      db().query<UsageCountRow>(
        `select ai_connection_id::text as connection_id,
                after->>'tool' as tool,
                after->>'outcome' as outcome,
                case when after->>'outcome' = 'refused'
                     then coalesce(after->>'refusal',
                                   case when summary like '%reached its limit of%' then 'rate_limit' end)
                end as refusal,
                count(*) filter (where occurred_at >= $2::timestamptz)::int as today,
                count(*) filter (where occurred_at >= $3::timestamptz - interval '7 days')::int as last7,
                count(*)::int as last30,
                max(occurred_at)::text as last_at
           from asset_library.audit_log
          where ai_connection_id = any($1::uuid[])
            and action = 'ai.tool_call'
            and occurred_at >= $3::timestamptz - interval '30 days'
          group by 1, 2, 3, 4`,
        [ids, usageDayStart(now).toISOString(), new Date(now).toISOString()],
      ),
      db().query<RateWindowRow>(
        `select connection_id::text as connection_id, bucket, window_start, count
           from asset_library.ai_rate_windows
          where connection_id = any($1::uuid[])`,
        [ids],
      ),
    ]);
    counts = countResult.rows;
    windows = windowResult.rows;
  } catch (error) {
    if (!missingColumns(error)) throw error;
  }
  const summaries = summarizeUsage(counts);
  for (const id of ids) {
    out.set(id, { summary: summaries.get(id) ?? null, live: liveCounters(windows, id, now) });
  }
  return out;
}

export type RecentAiCall = {
  at: string;
  tool: string;
  outcome: string | null;
  refusal: string | null;
  /** Only to recognize older rate-limit refusals; never shown. */
  summary: string | null;
  assetId: string | null;
};

/** The newest calls on one connection: when, which tool, and how it went. No arguments. */
export async function listRecentAiCalls(connectionId: string, limit = 20): Promise<RecentAiCall[]> {
  try {
    const { rows } = await db().query<{
      at: string;
      tool: string | null;
      outcome: string | null;
      refusal: string | null;
      summary: string | null;
      asset_id: string | null;
    }>(
      `select occurred_at::text as at, after->>'tool' as tool, after->>'outcome' as outcome,
              after->>'refusal' as refusal, summary, asset_id::text as asset_id
         from asset_library.audit_log
        where ai_connection_id = $1::uuid
          and action = 'ai.tool_call'
        order by occurred_at desc
        limit $2`,
      [connectionId, Math.min(Math.max(limit, 1), 100)],
    );
    return rows.map((row) => ({
      at: row.at,
      tool: row.tool ?? "unknown",
      outcome: row.outcome,
      refusal: row.refusal,
      summary: row.summary,
      assetId: row.asset_id,
    }));
  } catch (error) {
    if (missingColumns(error)) return [];
    throw error;
  }
}
