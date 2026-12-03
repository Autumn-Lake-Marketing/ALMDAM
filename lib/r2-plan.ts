/**
 * Pure helpers for R2 originals: object keys, multipart part plans, resume, size checks,
 * download filenames, ZIP size split, and Dropbox job continuation math. Browser and server.
 */

import {
  R2_MAX_PART_SIZE,
  R2_MAX_PARTS,
  R2_MIN_PART_SIZE,
  R2_PART_SIZE,
} from "./originals-config";

export type OriginalStorage = "r2" | "supabase";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const KEY_RE = new RegExp(`^originals/(${UUID})/(${UUID})$`);

/** Opaque key: upload slot id plus a random id. Never a filename. */
export function r2ObjectKey(slotId: string, randomId: string): string {
  const key = `originals/${slotId.toLowerCase()}/${randomId.toLowerCase()}`;
  if (!KEY_RE.test(key)) throw new Error("Invalid original key.");
  return key;
}

/** The slot id inside a well-formed key, or null. */
export function r2KeySlot(key: unknown): string | null {
  if (typeof key !== "string") return null;
  const match = KEY_RE.exec(key);
  return match ? match[1] : null;
}

export function isR2Key(key: unknown): key is string {
  return r2KeySlot(key) !== null;
}

/**
 * Cached derivative made by the image engine: `derived/<source hash>/<job hash>.<ext>`
 * (lib/image-ops.ts), or a video's preview MP4 (lib/video-keys.ts). Hashes only, never a filename.
 */
const DERIVED_KEY_RE = /^derived\/[0-9a-f]{40}\/[0-9a-f]{64}\.(jpg|png|webp|avif|gif|mp4)$/;
const DERIVED_PREFIX_RE = /^derived\/[0-9a-f]{40}\/$/;

export function isDerivedKey(key: unknown): key is string {
  return typeof key === "string" && DERIVED_KEY_RE.test(key);
}

/** Every derivative of one stored original. */
export function isDerivedPrefix(prefix: unknown): prefix is string {
  return typeof prefix === "string" && DERIVED_PREFIX_RE.test(prefix);
}

/**
 * Source of a recoloured Core file (a tinted SVG, or a recoloured mono PNG):
 * `tints/<asset id>/<source hash>-<hex>.<svg|png>`. The asset id lets a file's deletion find
 * them; the hash ties a tint to one stored version of the master.
 */
const TINT_KEY_RE = new RegExp(`^tints/${UUID}/[0-9a-f]{16}-[0-9a-f]{6}\\.(svg|png)$`);
const TINT_PREFIX_RE = new RegExp(`^tints/${UUID}/$`);

export function tintKey(assetId: string, sourceHash16: string, hex: string, ext: "svg" | "png"): string {
  const key = `tints/${assetId.toLowerCase()}/${sourceHash16.toLowerCase()}-${hex.replace(/^#/, "").toLowerCase()}.${ext}`;
  if (!TINT_KEY_RE.test(key)) throw new Error("Invalid tint key.");
  return key;
}

export function isTintKey(key: unknown): key is string {
  return typeof key === "string" && TINT_KEY_RE.test(key);
}

export function tintPrefix(assetId: string): string {
  const prefix = `tints/${assetId.toLowerCase()}/`;
  if (!TINT_PREFIX_RE.test(prefix)) throw new Error("Invalid tint prefix.");
  return prefix;
}

export function isTintPrefix(prefix: unknown): prefix is string {
  return typeof prefix === "string" && TINT_PREFIX_RE.test(prefix);
}

/** A video copy the worker uploads in parts (its preview MP4 or poster JPEG; lib/video-keys.ts). */
export function isVideoUploadKey(key: unknown): key is string {
  return isDerivedKey(key) && /\.(mp4|jpg)$/.test(key);
}

/** An original key or a derived key. Multipart uploads stay on original keys and video copies. */
export function isStoredObjectKey(key: unknown): key is string {
  return isR2Key(key) || isDerivedKey(key);
}

/** Stored value → storage kind. A path with no kind predates R2 and lives in Supabase. */
export function originalStorageOf(storage: unknown, path: unknown): OriginalStorage | null {
  if (typeof path !== "string" || !path) return null;
  return storage === "r2" ? "r2" : "supabase";
}

/** R2 upload ids are opaque strings; keep them short and printable. */
export function isUploadId(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 1024 && /^[\x21-\x7e]+$/.test(value);
}

/** Part size for a file: ~8 MB for files under 256 MB, then ~32 MB, grown only when 10,000 parts would not be enough. */
export function partSizeFor(size: number, preferred: number = R2_PART_SIZE): number {
  const base = Math.min(R2_MAX_PART_SIZE, Math.max(R2_MIN_PART_SIZE, preferred));
  if (!Number.isFinite(size) || size <= 0) return base;

  // For files over ~256 MB, use 32 MB parts (better for larger files)
  const mb = 1024 * 1024;
  const largeFileThreshold = 256 * mb;
  const largePart = 32 * mb;
  const effectiveBase = size > largeFileThreshold ? Math.max(base, largePart) : base;

  const needed = Math.ceil(size / R2_MAX_PARTS);
  if (needed <= effectiveBase) return effectiveBase;
  return Math.ceil(needed / mb) * mb;
}

export type PlannedPart = { partNumber: number; start: number; end: number; size: number };

/** Byte ranges for each part; `end` is exclusive. A zero-byte file is one empty part. */
export function planParts(size: number, partSize: number): PlannedPart[] {
  if (!Number.isInteger(size) || size < 0) throw new Error("Invalid file size.");
  if (!Number.isInteger(partSize) || partSize <= 0) throw new Error("Invalid part size.");
  if (size === 0) return [{ partNumber: 1, start: 0, end: 0, size: 0 }];
  const count = Math.ceil(size / partSize);
  if (count > R2_MAX_PARTS) throw new Error("File needs too many parts.");
  const parts: PlannedPart[] = [];
  for (let i = 0; i < count; i++) {
    const start = i * partSize;
    const end = Math.min(size, start + partSize);
    parts.push({ partNumber: i + 1, start, end, size: end - start });
  }
  return parts;
}

export type UploadedPart = { partNumber: number; etag: string; size: number };

/**
 * Resume: parts R2 already holds with the planned size count as done; anything else is
 * uploaded again. Returns done parts (sorted) and the parts still to send.
 */
export function mergeResume(
  plan: readonly PlannedPart[],
  listed: readonly UploadedPart[],
): { done: UploadedPart[]; todo: PlannedPart[] } {
  const byNumber = new Map<number, UploadedPart>();
  for (const part of listed) {
    if (!Number.isInteger(part.partNumber) || !part.etag) continue;
    byNumber.set(part.partNumber, part);
  }
  const done: UploadedPart[] = [];
  const todo: PlannedPart[] = [];
  for (const part of plan) {
    const have = byNumber.get(part.partNumber);
    if (have && have.size === part.size) done.push({ partNumber: part.partNumber, etag: have.etag, size: part.size });
    else todo.push(part);
  }
  return { done, todo };
}

/** Parts for CompleteMultipartUpload: one per planned part, ascending, or null if any is missing. */
export function completionParts(
  plan: readonly PlannedPart[],
  uploaded: readonly { partNumber: number; etag: string }[],
): { PartNumber: number; ETag: string }[] | null {
  const byNumber = new Map(uploaded.map((p) => [p.partNumber, p.etag]));
  const out: { PartNumber: number; ETag: string }[] = [];
  for (const part of plan) {
    const etag = byNumber.get(part.partNumber);
    if (!etag) return null;
    out.push({ PartNumber: part.partNumber, ETag: etag });
  }
  return out;
}

/** Parse the browser's part list for completion. Null when malformed. */
export function parseCompletionParts(raw: unknown): { PartNumber: number; ETag: string }[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > R2_MAX_PARTS) return null;
  const out: { PartNumber: number; ETag: string }[] = [];
  const seen = new Set<number>();
  for (const row of raw) {
    if (!row || typeof row !== "object") return null;
    const r = row as { part_number?: unknown; etag?: unknown };
    const n = Number(r.part_number);
    const etag = typeof r.etag === "string" ? r.etag.trim() : "";
    if (!Number.isInteger(n) || n < 1 || n > R2_MAX_PARTS || seen.has(n)) return null;
    if (!etag || etag.length > 200 || !/^[\x21-\x7e]+$/.test(etag)) return null;
    seen.add(n);
    out.push({ PartNumber: n, ETag: etag });
  }
  out.sort((a, b) => a.PartNumber - b.PartNumber);
  for (let i = 0; i < out.length; i++) if (out[i].PartNumber !== i + 1) return null;
  return out;
}

/** Part numbers to sign: integers 1..10,000, de-duplicated, at most `max`. */
export function parsePartNumbers(raw: unknown, max: number): number[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > max) return null;
  const out = new Set<number>();
  for (const value of raw) {
    const n = Number(value);
    if (!Number.isInteger(n) || n < 1 || n > R2_MAX_PARTS) return null;
    out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

export type SizeCheck = { ok: true } | { ok: false; reason: "invalid" | "too_big" };

export function checkUploadSize(size: unknown, cap: number): SizeCheck {
  const n = Number(size);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 0) return { ok: false, reason: "invalid" };
  if (n > cap) return { ok: false, reason: "too_big" };
  return { ok: true };
}

/** Retry delay for a failed part: 1 s, 2 s, 4 s … capped at 30 s, plus up to 25% jitter. */
export function backoffMs(attempt: number, random: number = Math.random()): number {
  const base = Math.min(30_000, 1000 * 2 ** Math.max(0, attempt - 1));
  return Math.round(base + base * 0.25 * Math.min(1, Math.max(0, random)));
}

/**
 * `Content-Disposition: attachment` with an ASCII fallback and an RFC 5987 `filename*`.
 * Quotes, backslashes, control characters, and path separators never reach the header.
 */
export function attachmentDisposition(filename: string): string {
  const cleaned = (filename || "download").replace(/[\u0000-\u001f\u007f/\\]/g, "_").trim() || "download";
  const ascii = cleaned.replace(/[^\x20-\x7e]/g, "_").replace(/["%;]/g, "_");
  const encoded = encodeURIComponent(cleaned).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}

export type ZipCandidate = { id: string; bytes: number | null; fromStorage: boolean };

/**
 * Originals from storage over the threshold stay out of a ZIP and are listed separately.
 * Cloudinary deliveries are always small enough to stream.
 */
export function splitZipBySize<T extends ZipCandidate>(
  items: readonly T[],
  threshold: number,
): { zip: T[]; separate: T[] } {
  const zip: T[] = [];
  const separate: T[] = [];
  for (const item of items) {
    const bytes = Number(item.bytes);
    if (item.fromStorage && Number.isFinite(bytes) && bytes > threshold) separate.push(item);
    else zip.push(item);
  }
  return { zip, separate };
}

/** README.txt for a ZIP that left big originals out. Plain text, CRLF for Windows. */
export function zipReadmeText(
  separate: readonly { filename: string; bytes: number | null; url?: string | null }[],
  thresholdLabel: string,
): string {
  const lines = [
    `Some files were too large to include in this ZIP (over ${thresholdLabel} each).`,
    "Download them one at a time instead:",
    "",
    ...separate.map((file) => {
      const size = file.bytes != null ? ` (${Math.round(file.bytes / (1024 * 1024)).toLocaleString("en-US")} MB)` : "";
      return `- ${file.filename}${size}${file.url ? `: ${file.url}` : ""}`;
    }),
    "",
  ];
  return lines.join("\r\n");
}

/** Next part to send for a Dropbox job and how many fit the remaining time. */
export function jobPartsThisRun(input: {
  size: number;
  partSize: number;
  partsDone: number;
  elapsedMs: number;
  budgetMs: number;
  /** Measured or assumed milliseconds per part. */
  msPerPart: number;
}): number {
  const total = input.size === 0 ? 1 : Math.ceil(input.size / input.partSize);
  const left = Math.max(0, total - input.partsDone);
  if (left === 0) return 0;
  const remaining = input.budgetMs - input.elapsedMs;
  const per = Math.max(1, input.msPerPart);
  // Always try at least one part when there is any budget left, so a slow link still moves.
  if (remaining <= 0) return 0;
  return Math.min(left, Math.max(1, Math.floor(remaining / per)));
}

export function jobPercent(bytesDone: number, size: number): number {
  if (!(size > 0)) return bytesDone > 0 ? 100 : 0;
  return Math.max(0, Math.min(100, Math.floor((bytesDone / size) * 100)));
}

/** Whether a running job's lease has run out (the run that held it died or timed out). */
export function jobStalled(leaseUntil: string | null, now: number): boolean {
  if (!leaseUntil) return true;
  const t = Date.parse(leaseUntil);
  return !Number.isFinite(t) || t <= now;
}

/**
 * A UUID (version 4 layout) from 32+ hex characters. The backfill derives the R2 key from the
 * old Supabase path this way, so a rerun finds the copy it already made instead of making
 * another. Still opaque: no names, no path pieces.
 */
export function uuidFromHex(hex: string): string {
  const h = hex.toLowerCase();
  if (!/^[0-9a-f]{32,}$/.test(h)) throw new Error("Need 32 hex characters.");
  const variant = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
