/**
 * Library bulk "Re-run AI tags" (Nov 10, 2026): each selected file is read again exactly like the
 * file page's Re-run AI tags (`analyzeAsset` with `force`), a few at a time, and every file gets its
 * own answer. Pure: no database or network; the server side is `bulkRerunAiTags` in
 * lib/bulk-actions.ts.
 */

import { isCoreAsset, resolveTagSource, type TagSourceInput } from "./ai-tag-source";
import { readingSkipReason } from "./ai-analysis-rules";

/** How many files are read at once. */
export const BULK_AI_RERUN_CONCURRENCY = 4;
/** No new reading starts after this long; the rest wait for the nightly AI batch. */
export const BULK_AI_RERUN_BUDGET_MS = 230_000;

export const AI_RERUN_BRANDING_REASON = "Branding files are not read by the AI.";
export const AI_RERUN_TYPE_REASON = "The AI can only read pictures, PDFs, and SVG files.";
export const AI_RERUN_DELETED_REASON = "This file was deleted.";
export const AI_RERUN_QUEUED_NOTE = "Waiting: the AI reads it again in tonight's batch.";

/**
 * Why a file cannot be read at all (the same checks as POST /api/assets/[id]/ai-tags), or null when
 * it can. Only these get a "can't be read" reason before any reading starts.
 */
export function aiRerunRefusal(asset: TagSourceInput & { purged_at?: string | null }): string | null {
  if (asset.purged_at) return AI_RERUN_DELETED_REASON;
  if (isCoreAsset(asset)) return AI_RERUN_BRANDING_REASON;
  if (resolveTagSource(asset) === "skip") return AI_RERUN_TYPE_REASON;
  return null;
}

export type ReadingAnswer = { status: string; code?: string } | null;

/**
 * One file's answer after its reading: `updated` when the reading finished (its keywords are now
 * the AI tags), otherwise the same plain reason the file page shows (`readingSkipReason`).
 */
export function aiRerunOutcome(reading: ReadingAnswer): { ok: true } | { ok: false; reason: string } {
  if (reading?.status === "done" || reading?.status === "unchanged") return { ok: true };
  return { ok: false, reason: readingSkipReason(reading?.code ?? null) };
}

/** The toast while the request runs: "Re-reading 4 files…". */
export function bulkAiStartLine(count: number): string {
  return `Re-reading ${count.toLocaleString("en-US")} ${count === 1 ? "file" : "files"}…`;
}

/** The toast afterwards: "4 updated", "3 updated · 1 not changed", "20 updated · 5 waiting". */
export function bulkAiToastLine(input: { updated: number; notChanged: number; queued?: number }): string {
  const parts = [`${input.updated.toLocaleString("en-US")} updated`];
  if ((input.queued ?? 0) > 0) parts.push(`${(input.queued ?? 0).toLocaleString("en-US")} waiting`);
  if (input.notChanged > 0) parts.push(`${input.notChanged.toLocaleString("en-US")} not changed`);
  return parts.join(" · ");
}

/**
 * Runs `worker` over `items`, at most `concurrency` at once, starting no new item once `budgetMs`
 * has passed since the start. Returns the items that never started, in order.
 */
export async function runBounded<T>(
  items: readonly T[],
  worker: (item: T) => Promise<void>,
  options: { concurrency: number; budgetMs: number; now?: () => number },
): Promise<T[]> {
  const now = options.now ?? Date.now;
  const started = now();
  let index = 0;
  let stopped = false;
  async function lane() {
    while (index < items.length) {
      if (stopped || now() - started >= options.budgetMs) {
        stopped = true;
        return;
      }
      const item = items[index];
      index += 1;
      await worker(item);
    }
  }
  const width = Math.max(1, Math.min(Math.floor(options.concurrency), items.length));
  await Promise.all(Array.from({ length: items.length === 0 ? 0 : width }, () => lane()));
  return items.slice(index);
}
