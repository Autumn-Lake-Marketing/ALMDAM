/**
 * Originals storage numbers (Cloudflare phase 1). One place for the browser and the server.
 * New originals go to the private R2 bucket; rows written before that keep reading from the
 * Supabase `asset-originals` bucket. Cloudinary still holds previews and sizes.
 */

const MB = 1024 * 1024;
const GB = 1024 * MB;

/** Largest file anyone can upload while R2 originals are on. Upload links may set less. */
export const MAX_ORIGINAL_BYTES = 100 * GB;
/** Largest file on the older Supabase path (bucket limit), used when `r2_originals` is off. */
export const SUPABASE_ORIGINAL_MAX_BYTES = 200 * MB;

/** Browser multipart part size. R2 wants 5 MiB–5 GiB parts and at most 10,000 of them. */
export const R2_PART_SIZE = 8 * MB;
export const R2_MIN_PART_SIZE = 5 * MB;
export const R2_MAX_PART_SIZE = 64 * MB;
export const R2_MAX_PARTS = 10_000;
/** Parts in flight per file. */
export const R2_UPLOAD_CONCURRENCY = 4;
/** Part URLs signed per request. */
export const R2_PRESIGN_BATCH = 24;
/** A signed part URL lives this long (seconds). Long enough for a slow 32 MB part. */
export const R2_PART_URL_SECONDS = 60 * 60;
/** A signed download URL lives this long (seconds). */
export const R2_GET_URL_SECONDS = 300;
/** Tries per part before the file fails. */
export const R2_PART_MAX_ATTEMPTS = 6;

/**
 * Up to this size the server streams the uploaded original back and checks the browser's
 * SHA-256 (the PR #75 guarantee). Bigger files are checked by size only; reading 100 GB back
 * is not possible inside one function run.
 */
export const SERVER_HASH_MAX_BYTES = 512 * MB;

/** Originals bigger than this are never streamed through a ZIP; they are listed separately. */
export const ZIP_ORIGINAL_MAX_BYTES = 200 * MB;

/** Server-to-server Dropbox → R2 jobs. */
export const DROPBOX_JOB_PART_SIZE = 64 * MB;
/** Work per invocation, leaving room under the 300-second function limit. */
export const DROPBOX_JOB_TIME_BUDGET_MS = 220_000;
/** A job whose lease ran out this long ago is stalled and can be picked up again. */
export const DROPBOX_JOB_LEASE_MS = 290_000;
/** Dropbox temporary links live 4 hours; refresh well before. */
export const DROPBOX_LINK_TTL_MS = 3.5 * 60 * 60 * 1000;

/** The size cap for new uploads given the `r2_originals` toggle. */
export function maxOriginalBytes(r2Enabled: boolean): number {
  return r2Enabled ? MAX_ORIGINAL_BYTES : SUPABASE_ORIGINAL_MAX_BYTES;
}

/** "100 GB", "200 MB", "1.5 GB". */
export function formatBytesShort(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 MB";
  if (bytes >= GB) {
    const gb = bytes / GB;
    return `${gb >= 10 || Number.isInteger(gb) ? Math.round(gb) : gb.toFixed(1)} GB`;
  }
  const mb = bytes / MB;
  return `${mb >= 10 || Number.isInteger(mb) ? Math.round(mb) : mb.toFixed(1)} MB`;
}

export function uploadSizeHelp(maxBytes: number): string {
  return `Up to ${formatBytesShort(maxBytes)} per file`;
}

export function fileTooBigMessage(name: string, maxBytes: number): string {
  return `"${name}" is bigger than ${formatBytesShort(maxBytes)}.`;
}
