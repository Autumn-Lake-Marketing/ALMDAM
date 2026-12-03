/**
 * Which rejected files are due to lose their stored copies, and which copies those are.
 * Pure: no database and no network. The cron in lib/rejected-purge-db.ts applies this.
 *
 * A file is due only when it is still rejected, not marked keep, not already purged,
 * and rejected_at is at least 30 days ago. Any other status is ignored, including a
 * resubmit (rejected -> pending), which stops the clock.
 */

export const REJECTED_PURGE_AFTER_DAYS = 30;
export const REJECTED_PURGE_BATCH = 15;
export const PURGED_REJECTED_LABEL = "File deleted (rejected)";
/** An admin deleted the stored copies of a file that was not rejected (it is archived). */
export const PURGED_ADMIN_LABEL = "File deleted by an admin";

/** What a file whose stored copies are gone says, by status. */
export function purgedLabel(status: string | null | undefined): string {
  return status === "rejected" ? PURGED_REJECTED_LABEL : PURGED_ADMIN_LABEL;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A stored copy to delete. There is no Cloudinary target any more (Cloudinary removal, Nov 2026):
 * every picture comes from R2, and the Cloudinary account is being closed, so deleting a file
 * never calls Cloudinary. Its old Cloudinary copy (if any) goes with the account.
 */
export type PurgeTarget =
  | { kind: "r2"; key: string }
  | { kind: "supabase"; path: string };

export type PurgeFileRef = {
  cloudinaryPublicId: string | null;
  mimeType: string | null;
  originalStorage: string | null;
  originalPath: string | null;
};

export type RejectedPurgeCandidate = {
  status: string;
  rejectedAt: string | Date | null;
  keepRejected: boolean;
  purgedAt: string | Date | null;
};

export function parseKeepRejected(value: unknown): boolean {
  return value === true || value === "true";
}

export function parsePurgedAt(value: unknown): string | null {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function asDate(value: string | Date | null | undefined): Date | null {
  if (value == null || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

/** The moment the stored files may be deleted. */
export function rejectedPurgeDeadline(rejectedAt: Date): Date {
  return new Date(rejectedAt.getTime() + REJECTED_PURGE_AFTER_DAYS * DAY_MS);
}

/**
 * Whole days until deletion, rounded up. 0 means the deadline has arrived.
 * Null when there is no reject time, so the clock has not started.
 */
export function daysUntilRejectedDelete(rejectedAt: string | Date | null, now: Date): number | null {
  const at = asDate(rejectedAt);
  if (!at) return null;
  const remaining = rejectedPurgeDeadline(at).getTime() - now.getTime();
  if (remaining <= 0) return 0;
  return Math.ceil(remaining / DAY_MS);
}

export function rejectedDeleteLabel(days: number): string {
  if (days <= 0) return "Deletes today";
  if (days === 1) return "Deletes in 1 day";
  return `Deletes in ${days} days`;
}

export function formatUtcDay(date: Date): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  }).format(date);
}

/** "Resubmit by October 31, 2026", or the deleted label once the files are gone. */
export function senderRetentionNote(input: {
  enabled: boolean;
  status: string;
  rejectedAt: string | Date | null;
  purgedAt: string | Date | null;
}): string | null {
  if (!input.enabled || input.status !== "rejected") return null;
  if (parsePurgedAt(input.purgedAt)) return PURGED_REJECTED_LABEL;
  const at = asDate(input.rejectedAt);
  if (!at) return null;
  return `Resubmit by ${formatUtcDay(rejectedPurgeDeadline(at))}`;
}

/** True only for a rejected file that is due, not kept, and not already purged. */
export function isRejectedPurgeDue(asset: RejectedPurgeCandidate, now: Date): boolean {
  if (asset.status !== "rejected") return false;
  if (asset.keepRejected) return false;
  if (parsePurgedAt(asset.purgedAt)) return false;
  const at = asDate(asset.rejectedAt);
  if (!at) return false;
  return now.getTime() >= rejectedPurgeDeadline(at).getTime();
}


function storageKind(storage: string | null): "r2" | "supabase" | null {
  if (storage === "r2" || storage === "supabase") return storage;
  // Rows written before original_storage existed are Supabase originals.
  if (!storage) return "supabase";
  return null;
}

/**
 * Every distinct stored original across the asset snapshot and its versions. Deleting an R2
 * original also deletes every engine-made copy of it (lib/rejected-purge-db.ts `deleteTarget`).
 * `unknown_store` means a path names a store we cannot delete; the caller must
 * not mark the asset purged.
 */
export function collectPurgeTargets(files: readonly PurgeFileRef[]): { ok: true; targets: PurgeTarget[] } | { ok: false } {
  const targets: PurgeTarget[] = [];
  const seenOriginals = new Set<string>();
  for (const file of files) {
    const path = file.originalPath?.trim() ?? "";
    if (!path) continue;
    const store = storageKind(file.originalStorage);
    if (!store) return { ok: false };
    const key = `${store}:${path}`;
    if (seenOriginals.has(key)) continue;
    seenOriginals.add(key);
    targets.push(store === "r2" ? { kind: "r2", key: path } : { kind: "supabase", path });
  }
  return { ok: true, targets };
}
