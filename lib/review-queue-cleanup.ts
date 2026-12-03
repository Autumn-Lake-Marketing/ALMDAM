/**
 * One-time review-queue cleanup (scripts/cleanup-review-queue.ts). Pure: no database and no network.
 *
 * Every file waiting for review (status pending, stored copies not already deleted) except the
 * most recently uploaded ones is marked deleted, the way an admin delete works (lib/asset-delete.ts):
 * archived, every stored copy removed from Cloudinary, Cloudflare R2, and Supabase Storage for every
 * version, then purged_at set.
 */

import { planAssetDelete, PURGE_TARGET_WORDS, type DeleteCandidate } from "./mcp-admin-rules";
import type { PurgeTarget } from "./rejected-purge";

export const REVIEW_CLEANUP_KEEP = 2;
export const REVIEW_CLEANUP_ACTOR = "system:review-queue-cleanup";

export type QueueFile = DeleteCandidate & {
  id: string;
  filename: string;
  createdAt: string;
  versions: number;
};

export type QueueEntry = {
  file: QueueFile;
  /** Where its stored copies are, e.g. "Cloudinary (previews and sizes) ×2". */
  locations: string[];
  /** Null when the delete can go ahead; otherwise why it would be refused. */
  refusal: string | null;
  targets: number;
};

export type QueuePlan = { keep: QueueEntry[]; remove: QueueEntry[] };

function time(value: string): number {
  const at = Date.parse(value);
  return Number.isNaN(at) ? 0 : at;
}

/** Newest first; ties broken by id so the order is stable between a dry run and the real run. */
export function sortNewestFirst<T extends { createdAt: string; id: string }>(files: readonly T[]): T[] {
  return [...files].sort((a, b) => time(b.createdAt) - time(a.createdAt) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
}

export function storageLocations(targets: readonly PurgeTarget[]): string[] {
  const counts = new Map<PurgeTarget["kind"], number>();
  for (const target of targets) counts.set(target.kind, (counts.get(target.kind) ?? 0) + 1);
  const order: PurgeTarget["kind"][] = ["r2", "supabase"];
  return order
    .filter((kind) => counts.has(kind))
    .map((kind) => `${PURGE_TARGET_WORDS[kind]}${(counts.get(kind) ?? 0) > 1 ? ` ×${counts.get(kind)}` : ""}`);
}

function entry(file: QueueFile): QueueEntry {
  const plan = planAssetDelete(file);
  const targets = plan.ok ? plan.targets : [];
  return {
    file,
    locations: plan.ok ? storageLocations(targets) : [],
    refusal: plan.ok ? null : plan.reason,
    targets: targets.length,
  };
}

/**
 * Splits the pending files into the newest `keep` and the rest. Files that are not pending or
 * whose stored copies are already deleted are left out entirely.
 */
export function planReviewQueueCleanup(files: readonly QueueFile[], keep = REVIEW_CLEANUP_KEEP): QueuePlan {
  const pending = sortNewestFirst(files.filter((file) => file.status === "pending" && !file.purgedAt));
  return {
    keep: pending.slice(0, keep).map(entry),
    remove: pending.slice(keep).map(entry),
  };
}

/** --apply must name the count the dry run printed, so a changed queue is never deleted blind. */
export function applyGuard(plan: QueuePlan, expected: number | null): string | null {
  if (expected == null) return "Pass --expect N with the count from the dry run.";
  if (expected !== plan.remove.length) {
    return `The queue changed: the dry run said ${expected}, it is now ${plan.remove.length}. Run the dry run again.`;
  }
  return null;
}

function cell(value: string): string {
  return value.replace(/\|/g, "\\|").replace(/\s+/g, " ").trim();
}

/** Markdown table rows for the preview (no keys or storage paths). */
export function previewTable(entries: readonly QueueEntry[]): string {
  const head = "| # | Asset id | File name | Uploaded by | Uploaded at (UTC) | Stored copies |\n| --- | --- | --- | --- | --- | --- |";
  const rows = entries.map((item, index) => {
    const where = item.refusal ? `Skipped: ${item.refusal}` : item.locations.join(", ") || "None";
    const versions = item.file.versions > 1 ? ` (${item.file.versions} versions)` : "";
    return `| ${index + 1} | \`${item.file.id}\` | ${cell(item.file.filename)} | ${cell(item.file.uploadedBy ?? "—")} | ${cell(
      item.file.createdAt,
    )} | ${cell(where + versions)} |`;
  });
  return [head, ...rows].join("\n");
}
