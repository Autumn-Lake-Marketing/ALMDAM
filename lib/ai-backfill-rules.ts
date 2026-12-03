/** Backfill ordering and caps. Pure. */

export const AI_DAILY_ANALYSIS_CAP = 300;
export const AI_ANALYSIS_BATCH = 25;
export const AI_EMBED_BATCH = 200;
export const AI_ANALYSIS_CONCURRENCY = 3;
export const AI_BACKFILL_BUDGET_MS = 240_000;
export const AI_EMBED_CHUNK = 50;
export const GATEWAY_PAUSE_MS = 15 * 60 * 1000;

export type BackfillNeed = "queued" | "never" | "stale";

export type BackfillCandidate = {
  id: string;
  need: BackfillNeed;
  createdAt: string;
};

const NEED_RANK: Record<BackfillNeed, number> = { queued: 0, never: 1, stale: 2 };

export function orderBackfillCandidates<T extends BackfillCandidate>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    const need = NEED_RANK[a.need] - NEED_RANK[b.need];
    if (need !== 0) return need;
    const created = b.createdAt.localeCompare(a.createdAt);
    if (created !== 0) return created;
    return a.id.localeCompare(b.id);
  });
}

export function remainingDailyAnalyses(doneToday: number, cap = AI_DAILY_ANALYSIS_CAP): number {
  return Math.max(0, cap - Math.max(0, doneToday));
}

/** How many analyses and embeddings this run may start. */
export function planBackfillBatch(input: {
  analysis: readonly BackfillCandidate[];
  embeddings: readonly BackfillCandidate[];
  doneToday: number;
  analysisCap?: number;
  embedCap?: number;
  dailyCap?: number;
}): { analyzeIds: string[]; embedIds: string[] } {
  const analysisCap = input.analysisCap ?? AI_ANALYSIS_BATCH;
  const embedCap = input.embedCap ?? AI_EMBED_BATCH;
  const dailyLeft = remainingDailyAnalyses(input.doneToday, input.dailyCap ?? AI_DAILY_ANALYSIS_CAP);
  const analyzeIds = orderBackfillCandidates(input.analysis)
    .slice(0, Math.min(analysisCap, dailyLeft))
    .map((row) => row.id);
  const embedSeen = new Set<string>();
  const embedIds: string[] = [];
  for (const id of [...analyzeIds, ...orderBackfillCandidates(input.embeddings).map((row) => row.id)]) {
    if (embedSeen.has(id)) continue;
    embedSeen.add(id);
    embedIds.push(id);
    if (embedIds.length >= embedCap) break;
  }
  return { analyzeIds, embedIds };
}

export function splitInlineAnalysis(ids: readonly string[], inlineCap = AI_ANALYSIS_BATCH): {
  now: string[];
  queued: string[];
} {
  const unique: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    if (!id || seen.has(id)) continue;
    seen.add(id);
    unique.push(id);
  }
  return { now: unique.slice(0, inlineCap), queued: unique.slice(inlineCap) };
}

export function budgetExpired(startedAtMs: number, nowMs: number, budgetMs = AI_BACKFILL_BUDGET_MS): boolean {
  return nowMs - startedAtMs >= budgetMs;
}
