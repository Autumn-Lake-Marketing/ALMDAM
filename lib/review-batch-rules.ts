/**
 * Review rows a screen at a time, and decisions that do not reload the queue (Nov 12, 2026).
 * Pure: ReviewClient applies these; lib/review-intake.ts reads one group's batches.
 */
import type { ReviewDecision } from "./review-bulk-rules";

/** The per-file details that come with each batch of Review rows, keyed by file id. */
export type ReviewRowMaps = {
  memberships?: Record<string, unknown>;
  releasesByAsset?: Record<string, unknown>;
  privacyByAsset?: Record<string, unknown>;
  phiByAsset?: Record<string, unknown>;
  creatorsByAsset?: Record<string, unknown>;
  aiNotes?: Record<string, unknown>;
  asksByAsset?: Record<string, unknown>;
};

const MAP_KEYS = [
  "memberships",
  "releasesByAsset",
  "privacyByAsset",
  "phiByAsset",
  "creatorsByAsset",
  "aiNotes",
  "asksByAsset",
] as const;

/** `next`'s entries over `base`'s, map by map (a later batch, or the page's fresher props). */
export function mergeReviewExtras<T extends ReviewRowMaps>(base: T, next: ReviewRowMaps): T {
  const out: ReviewRowMaps = { ...base };
  for (const key of MAP_KEYS) {
    const add = next[key];
    if (add && typeof add === "object") out[key] = { ...(base[key] ?? {}), ...add };
  }
  return out as T;
}

/**
 * Whether a decision takes the file out of the Review queue (pending and sent-back files):
 * approving or restricting does; sending back a pending file keeps it there (as sent back).
 */
export function reviewDecisionLeavesQueue(status: string | null | undefined, action: ReviewDecision): boolean {
  if (action === "approve" || action === "restrict") return true;
  return status !== "pending" && status !== "rejected";
}
