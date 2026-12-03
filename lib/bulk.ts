/** Pure bulk-select and bulk-download rules. No database or network. */

import { isOriginalOnlyMime } from "./download-presets";

export const BULK_MAX_IDS = 50;
/** Uncompressed size estimate. Original file bytes stand in for the zip payload. */
export const BULK_MAX_UNCOMPRESSED_BYTES = 500 * 1024 * 1024;

export const ZIP_RESTRICTED_REASON = "Downloads are off for restricted assets.";
export const ZIP_ARCHIVED_REASON = "Downloads are off for archived assets.";
export const ZIP_ORIGINAL_ONLY_REASON = "SVG and PDF files can only be downloaded as Original.";
export const ZIP_NOT_FOUND_REASON = "Not found";
export const ZIP_PURGED_REASON = "File deleted (rejected).";
export const ZIP_BUILD_REASON = "Could not build a download for this file.";
export const RELEASE_BLOCKED_REASON =
  "A linked photo release has expired or was revoked, so this asset is now Restricted.";

export type BulkFailure = { id: string; reason: string };

/** A file too big to put in a ZIP; the person downloads it on its own from `url`. */
export type BulkSeparateFile = { id: string; filename: string; url: string };

export type BulkResult = {
  ok: string[];
  failed: BulkFailure[];
  /** Bulk ZIP only: big originals left out of the archive, listed for one-by-one download. */
  separate?: BulkSeparateFile[];
  /** Re-run AI tags only: files that wait for the nightly AI batch (the request ran out of time). */
  queued?: string[];
};

export function emptyBulkResult(): BulkResult {
  return { ok: [], failed: [] };
}

export function summarizeBulk(result: BulkResult): { succeeded: number; failed: number } {
  return { succeeded: result.ok.length, failed: result.failed.length };
}

/** Inclusive ids from `fromId` to `toId` in `orderedIds`. Empty when either id is missing. */
export function inclusiveRange(orderedIds: readonly string[], fromId: string, toId: string): string[] {
  const start = orderedIds.indexOf(fromId);
  const end = orderedIds.indexOf(toId);
  if (start < 0 || end < 0) return [];
  const lo = Math.min(start, end);
  const hi = Math.max(start, end);
  return orderedIds.slice(lo, hi + 1);
}

/**
 * Checkbox toggle on one page of ids.
 * Shift adds the inclusive range from the last non-shift anchor. The anchor stays put.
 * A plain click toggles that id and becomes the new anchor.
 */
export function applyCheckboxToggle(
  selected: ReadonlySet<string>,
  orderedIds: readonly string[],
  anchorId: string | null,
  targetId: string,
  shift: boolean,
): { next: Set<string>; anchorId: string | null } {
  const next = new Set(selected);
  if (shift && anchorId) {
    const range = inclusiveRange(orderedIds, anchorId, targetId);
    if (range.length > 0) {
      for (const id of range) next.add(id);
      return { next, anchorId };
    }
  }
  if (next.has(targetId)) next.delete(targetId);
  else next.add(targetId);
  return { next, anchorId: targetId };
}

/**
 * Shift state of the click behind a checkbox change. The change event's native event is that
 * click (keyboard Space and `element.click()` included); anything else counts as no shift.
 */
export function shiftFromChange(event: { nativeEvent?: unknown }): boolean {
  const native = event.nativeEvent;
  return Boolean(native && typeof native === "object" && "shiftKey" in native && (native as { shiftKey?: unknown }).shiftKey === true);
}

export function parseBulkIdList(value: unknown): { ok: true; ids: string[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return { ok: false, error: "ids must be a non-empty list of asset ids." };
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (typeof item !== "string") {
      return { ok: false, error: "ids must be a non-empty list of asset ids." };
    }
    const id = item.trim();
    if (!id) return { ok: false, error: "ids must be a non-empty list of asset ids." };
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  if (ids.length === 0) return { ok: false, error: "ids must be a non-empty list of asset ids." };
  if (ids.length > BULK_MAX_IDS) {
    return { ok: false, error: `Select at most ${BULK_MAX_IDS} assets.` };
  }
  return { ok: true, ids };
}

/** Comma-separated text or a string array. Case-insensitive duplicates collapse. */
export function parseTagList(value: unknown): { ok: true; tags: string[] } | { ok: false; error: string } {
  const raw = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : null;
  if (!raw) return { ok: false, error: "Provide at least one tag." };
  const tags: string[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    const name = String(item).trim().replace(/\s+/g, " ");
    if (!name) continue;
    if (name.length > 80) return { ok: false, error: "Tags must be 80 characters or fewer." };
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(name);
  }
  if (tags.length === 0) return { ok: false, error: "Provide at least one tag." };
  if (tags.length > 20) return { ok: false, error: "Add or remove at most 20 tags at a time." };
  return { ok: true, tags };
}

export function zipDownloadFilename(now: Date = new Date()): string {
  return `almdam-download-${now.toISOString().slice(0, 10)}.zip`;
}

/**
 * Zip entry name from a delivery URL. `fl_attachment` is the basename only;
 * the extension comes from the public-id path when the attachment flag has none.
 */
export function parseCloudinaryAttachmentName(url: string): string | null {
  const match = url.match(/fl_attachment:([^/]+)/);
  if (!match) return null;
  try {
    let name = decodeURIComponent(match[1]).replace(/[/\\]/g, "_").trim();
    if (!name) return null;
    if (!/\.[a-z0-9]+$/i.test(name)) {
      const ext = url.match(/\.([a-z0-9]+)(?:\?|$)/i)?.[1];
      if (ext) name = `${name}.${ext.toLowerCase()}`;
    }
    return name;
  } catch {
    return null;
  }
}

export function bulkSizeRefusal(bytes: number, maxBytes: number = BULK_MAX_UNCOMPRESSED_BYTES): string | null {
  if (bytes <= maxBytes) return null;
  const mb = Math.ceil(bytes / (1024 * 1024));
  return `These files are about ${mb} MB. Bulk download stops at 500 MB.`;
}

export type ZipAssetInput = {
  id: string;
  status: string;
  mime: string;
  bytes: number;
  restrictionReason?: string | null;
  /** The Original comes from storage (R2 or Supabase), not Cloudinary. */
  stored?: boolean;
  /** Stored copies were deleted after the file was rejected. */
  purged?: boolean;
};

export type ZipPartition = {
  include: { id: string; bytes: number }[];
  failed: BulkFailure[];
  refuse: string | null;
  /** Allowed, but too big for the ZIP (see `separateOver`). */
  separate: { id: string; bytes: number }[];
};

/**
 * Who may enter a bulk ZIP. Restricted and archived stay out, except an
 * asset expired by its own date when `allowExpired` is set (staff at or above
 * the bypass role). SVG and PDF need the Original preset. Pending and rejected
 * stay approver-only. Over the byte cap, nothing is included and `refuse` explains why.
 */
export function partitionZipDownload(input: {
  requestedIds: readonly string[];
  assets: readonly ZipAssetInput[];
  presetFormat: string;
  allowPending: boolean;
  allowExpired?: boolean;
  maxBytes?: number;
  /**
   * Stored originals over this size (Original preset only) are never streamed into the ZIP.
   * They pass the same checks, then go to `separate` and do not count toward the size cap.
   */
  separateOver?: number;
}): ZipPartition {
  const byId = new Map(input.assets.map((asset) => [asset.id, asset]));
  const failed: BulkFailure[] = [];
  const include: { id: string; bytes: number }[] = [];
  const separate: { id: string; bytes: number }[] = [];
  for (const id of input.requestedIds) {
    const asset = byId.get(id);
    if (!asset) {
      failed.push({ id, reason: ZIP_NOT_FOUND_REASON });
      continue;
    }
    if (asset.purged) {
      failed.push({ id, reason: ZIP_PURGED_REASON });
      continue;
    }
    if (asset.status === "restricted") {
      const expiredBypass = input.allowExpired && asset.restrictionReason === "asset_expired";
      if (!expiredBypass) {
        failed.push({ id, reason: ZIP_RESTRICTED_REASON });
        continue;
      }
    }
    if (asset.status === "archived") {
      failed.push({ id, reason: ZIP_ARCHIVED_REASON });
      continue;
    }
    if ((asset.status === "pending" || asset.status === "rejected") && !input.allowPending) {
      failed.push({ id, reason: ZIP_NOT_FOUND_REASON });
      continue;
    }
    if (isOriginalOnlyMime(asset.mime) && input.presetFormat !== "original") {
      failed.push({ id, reason: ZIP_ORIGINAL_ONLY_REASON });
      continue;
    }
    const bytes = Number.isFinite(asset.bytes) && asset.bytes > 0 ? asset.bytes : 0;
    if (
      input.separateOver != null &&
      asset.stored &&
      input.presetFormat === "original" &&
      bytes > input.separateOver
    ) {
      separate.push({ id, bytes });
      continue;
    }
    include.push({ id, bytes });
  }
  const total = include.reduce((sum, file) => sum + file.bytes, 0);
  const refuse = bulkSizeRefusal(total, input.maxBytes);
  if (refuse) return { include: [], failed, refuse, separate };
  return { include, failed, refuse: null, separate };
}
