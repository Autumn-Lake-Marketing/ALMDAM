/**
 * Usage per AI connection, worked out from the `ai.tool_call` Activity rows and the rate counters.
 * Pure: the database query returns grouped counts and this file adds them up.
 *
 * Days are UTC days, the same as the daily download-link limit. Reads and writes are by tool:
 * tools that change something (lib/mcp-tool-rules.ts) are writes, everything else (including
 * guide pages) is a read. Tool arguments are never part of usage.
 */

import { AI_RATE_LIMITS, rateWindowStart, type AiRateBucket } from "./ai-rate-rules";
import { isWriteTool } from "./mcp-tool-rules";

/** Why a call was refused, as stored on new rows (`after.refusal`). */
export const REFUSAL_KINDS = ["rate_limit", "level", "role", "feature_off", "role_off", "connection_off", "rule"] as const;
export type RefusalKind = (typeof REFUSAL_KINDS)[number];

/** How usage groups refusals for people. */
export const REFUSAL_GROUPS = ["rate_limit", "level", "role", "turned_off", "other"] as const;
export type RefusalGroup = (typeof REFUSAL_GROUPS)[number];

export const REFUSAL_GROUP_LABEL: Record<RefusalGroup, string> = {
  rate_limit: "rate limit",
  level: "level",
  role: "role",
  turned_off: "turned off",
  other: "other rules",
};

export function isRefusalKind(value: unknown): value is RefusalKind {
  return typeof value === "string" && (REFUSAL_KINDS as readonly string[]).includes(value);
}

/** Older rows have no stored kind; a rate-limit refusal is recognized by its words. */
export function refusalKindOf(stored: unknown, summary?: string | null): RefusalKind {
  if (isRefusalKind(stored)) return stored;
  if ((summary ?? "").includes("reached its limit of")) return "rate_limit";
  return "rule";
}

export function refusalGroup(kind: RefusalKind): RefusalGroup {
  if (kind === "role_off" || kind === "connection_off" || kind === "feature_off") return "turned_off";
  if (kind === "rate_limit" || kind === "level" || kind === "role") return kind;
  return "other";
}

/** One grouped row from the usage query: calls to one tool with one outcome. */
export type UsageCountRow = {
  connection_id: string;
  tool: string | null;
  outcome: string | null;
  refusal: string | null;
  today: number | string;
  last7: number | string;
  last30: number | string;
  last_at: string | null;
};

export type AiUsageSummary = {
  today: number;
  last7: number;
  last30: number;
  /** Last 30 days, by kind of tool (any outcome). reads + writes = last30. */
  reads: number;
  writes: number;
  /** Write calls that only showed a preview and asked the person to confirm (part of writes). */
  confirms: number;
  refused: Record<RefusalGroup, number> & { total: number };
  errors: number;
  /** Most used in the last 30 days, at most 5. */
  topTools: { tool: string; count: number }[];
  lastCallAt: string | null;
};

export function emptyUsage(): AiUsageSummary {
  return {
    today: 0,
    last7: 0,
    last30: 0,
    reads: 0,
    writes: 0,
    confirms: 0,
    refused: { total: 0, rate_limit: 0, level: 0, role: 0, turned_off: 0, other: 0 },
    errors: 0,
    topTools: [],
    lastCallAt: null,
  };
}

function count(value: number | string | null | undefined): number {
  const n = typeof value === "number" ? value : Number(value ?? 0);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function later(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return Date.parse(b) > Date.parse(a) ? b : a;
}

export const TOP_TOOLS = 5;

/** Adds up grouped rows into one summary per connection. Connections with no rows are left out. */
export function summarizeUsage(rows: readonly UsageCountRow[]): Map<string, AiUsageSummary> {
  const out = new Map<string, AiUsageSummary>();
  const toolCounts = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const summary = out.get(row.connection_id) ?? emptyUsage();
    out.set(row.connection_id, summary);
    const tool = row.tool || "unknown";
    const d30 = count(row.last30);
    summary.today += count(row.today);
    summary.last7 += count(row.last7);
    summary.last30 += d30;
    summary.lastCallAt = later(summary.lastCallAt, row.last_at);
    if (isWriteTool(tool)) summary.writes += d30;
    else summary.reads += d30;
    if (row.outcome === "confirm") summary.confirms += d30;
    if (row.outcome === "error") summary.errors += d30;
    if (row.outcome === "refused") {
      summary.refused.total += d30;
      summary.refused[refusalGroup(refusalKindOf(row.refusal))] += d30;
    }
    const tools = toolCounts.get(row.connection_id) ?? new Map<string, number>();
    toolCounts.set(row.connection_id, tools);
    tools.set(tool, (tools.get(tool) ?? 0) + d30);
  }
  for (const [id, tools] of toolCounts) {
    const summary = out.get(id);
    if (!summary) continue;
    summary.topTools = [...tools.entries()]
      .filter(([, n]) => n > 0)
      .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
      .slice(0, TOP_TOOLS)
      .map(([tool, n]) => ({ tool, count: n }));
  }
  return out;
}

/** Start of today (UTC), the same day as the daily download-link limit. */
export function usageDayStart(now: number): Date {
  return new Date(rateWindowStart("download_link", now));
}

export type RateWindowRow = { connection_id: string; bucket: string; window_start: string | Date; count: number | string };

export type LiveCounters = {
  /** Calls in the current minute, and the limit. */
  callsThisMinute: { used: number; limit: number };
  changesThisMinute: { used: number; limit: number };
  downloadLinksToday: { used: number; limit: number };
};

/**
 * What the rate counters say right now. A counter row is reused, so a row from an older window
 * counts as zero.
 */
export function liveCounters(rows: readonly RateWindowRow[], connectionId: string, now: number): LiveCounters {
  const used = (bucket: AiRateBucket): number => {
    const row = rows.find((item) => item.connection_id === connectionId && item.bucket === bucket);
    if (!row) return 0;
    const start = new Date(row.window_start).getTime();
    return start === rateWindowStart(bucket, now) ? count(row.count) : 0;
  };
  return {
    callsThisMinute: { used: used("read"), limit: AI_RATE_LIMITS.read.limit },
    changesThisMinute: { used: used("write"), limit: AI_RATE_LIMITS.write.limit },
    downloadLinksToday: { used: used("download_link"), limit: AI_RATE_LIMITS.download_link.limit },
  };
}

/** Usage for one connection as pages show it: tool names already turned into titles. */
export type UsageDisplay = {
  summary: AiUsageSummary | null;
  live: LiveCounters | null;
  topTools: { tool: string; title: string; count: number }[];
};

/** Plain words for one call's result, for the recent-calls list. Never the arguments. */
export function outcomeWords(outcome: string | null, refusal: string | null, summary?: string | null): string {
  if (outcome === "ok") return "Done";
  if (outcome === "confirm") return "Asked the person to confirm";
  if (outcome === "error") return "Something went wrong";
  if (outcome === "refused") return `Refused (${REFUSAL_GROUP_LABEL[refusalGroup(refusalKindOf(refusal, summary))]})`;
  return "Unknown";
}

/** "3 refused (2 rate limit, 1 turned off)". Empty when nothing was refused. */
export function refusedWords(refused: AiUsageSummary["refused"]): string {
  if (refused.total === 0) return "";
  const parts = REFUSAL_GROUPS.filter((group) => refused[group] > 0).map(
    (group) => `${refused[group]} ${REFUSAL_GROUP_LABEL[group]}`,
  );
  return `${refused.total} refused (${parts.join(", ")})`;
}
