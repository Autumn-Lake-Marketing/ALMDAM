import { fileTooBigMessage, formatBytesShort, MAX_ORIGINAL_BYTES } from "./originals-config";

/**
 * Large uploads. Cloudinary refuses images over 10 MB, so bigger files keep their original in
 * private storage: Cloudflare R2 for new uploads, or the Supabase Storage bucket
 * `asset-originals` (older rows, and new ones while `r2_originals` is off). Images over the limit also send a
 * reduced copy (under ~9.5 MB) to Cloudinary for previews and sizes. Pure helpers only: the
 * browser and the server share these numbers.
 */

/**
 * Largest file anyone can upload (R2 originals, 100 GB). Upload links may set a lower cap.
 * With `r2_originals` off the cap is SUPABASE_ORIGINAL_MAX_BYTES (`maxOriginalBytes`).
 */
export const MAX_UPLOAD_BYTES = MAX_ORIGINAL_BYTES;
/** Cloudinary's per-file limit for images and raw files on this account. */
export const CLOUDINARY_MAX_BYTES = 10 * 1024 * 1024;
/**
 * Videos up to this size are treated like small files by the Dropbox and AI paths (one piece);
 * bigger ones are copied server to server in parts. The name is historic: videos never go to
 * Cloudinary (Cloudinary removal, part C); every video original is in R2.
 */
export const CLOUDINARY_VIDEO_MAX_BYTES = 100 * 1024 * 1024;
/** A reduced copy aims under this, leaving headroom below the Cloudinary limit. */
export const REDUCED_TARGET_BYTES = Math.floor(9.5 * 1024 * 1024);
/** Cloudinary also caps image pixels; stay under it. */
export const REDUCED_MAX_PIXELS = 25_000_000;
/** Below this long edge a reduced copy is not worth making. */
export const REDUCED_MIN_EDGE = 400;
export const REDUCE_MAX_ATTEMPTS = 8;

export const ORIGINALS_BUCKET = "asset-originals";
/** Signed download URLs for originals live this long. */
export const ORIGINAL_SIGNED_URL_SECONDS = 60;

export type UploadRoute = "direct" | "reduce" | "storage_only";

/** Types a browser can decode with createImageBitmap and redraw on a canvas. */
const REDUCIBLE_IMAGE_MIMES = new Set([
  "image/jpeg",
  "image/jpg",
  "image/pjpeg",
  "image/png",
  "image/webp",
  "image/avif",
  "image/bmp",
]);

export function isReducibleImage(mime: string): boolean {
  return REDUCIBLE_IMAGE_MIMES.has(mime.toLowerCase().split(";")[0]?.trim() ?? "");
}

/**
 * How one file is sent. Small files go to Cloudinary as before. A big photo gets a reduced
 * copy on Cloudinary plus the original in Storage. Anything else over the limit is stored only
 * in Storage (videos up to 100 MB count as small). Every original goes to R2 today; these routes only
 * decide one piece or parts.
 */
export function uploadRoute(size: number, mime: string): UploadRoute {
  const lower = mime.toLowerCase();
  if (lower.startsWith("video/")) return size <= CLOUDINARY_VIDEO_MAX_BYTES ? "direct" : "storage_only";
  if (size <= CLOUDINARY_MAX_BYTES) return "direct";
  return isReducibleImage(lower) ? "reduce" : "storage_only";
}

/** Whether this file needs a Storage upload slot. */
export function needsOriginalStorage(size: number, mime: string): boolean {
  return uploadRoute(size, mime) !== "direct";
}

export type ReduceAttempt = { width: number; height: number; quality: number };

/**
 * First try: scale by sqrt(target/size) to get close on the first encode, quality 0.85.
 * When the source file size is unknown, scales only by pixel cap.
 */
export function initialReduceAttempt(
  width: number,
  height: number,
  maxPixels: number = REDUCED_MAX_PIXELS,
  sourceBytes?: number,
  targetBytes: number = REDUCED_TARGET_BYTES,
): ReduceAttempt | null {
  if (!(width > 0) || !(height > 0)) return null;
  const pixels = width * height;

  // Scale by pixels if over the cap
  let scale = pixels > maxPixels ? Math.sqrt(maxPixels / pixels) : 1;

  // When we know the source size, also scale by sqrt(target/size) to get close on first try
  if (sourceBytes != null && sourceBytes > targetBytes && sourceBytes > 0) {
    const sizeScale = Math.sqrt(targetBytes / sourceBytes);
    scale = Math.min(scale, sizeScale);
  }

  return {
    width: Math.max(1, Math.floor(width * scale)),
    height: Math.max(1, Math.floor(height * scale)),
    quality: 0.85,
  };
}

/**
 * Next try after an encode came out at `encodedBytes`. Slightly over: lower the quality once.
 * Otherwise shrink by the square root of the byte ratio (bytes follow pixel count), with a
 * little margin. Null when it already fits, or when the copy would get too small.
 */
export function nextReduceAttempt(
  previous: ReduceAttempt,
  encodedBytes: number,
  targetBytes: number = REDUCED_TARGET_BYTES,
): ReduceAttempt | null {
  if (encodedBytes <= targetBytes) return null;
  if (previous.quality > 0.8 && encodedBytes <= targetBytes * 1.25) {
    return { ...previous, quality: 0.8 };
  }
  const scale = Math.min(0.9, Math.sqrt(targetBytes / encodedBytes) * 0.95);
  const width = Math.floor(previous.width * scale);
  const height = Math.floor(previous.height * scale);
  if (Math.max(width, height) < REDUCED_MIN_EDGE) return null;
  return { width, height, quality: Math.min(previous.quality, 0.85) };
}

/** Pictures with see-through areas keep them (WebP); others become JPEG. */
export function reducedMime(hasAlpha: boolean, webpSupported: boolean): "image/webp" | "image/png" | "image/jpeg" {
  if (!hasAlpha) return "image/jpeg";
  return webpSupported ? "image/webp" : "image/png";
}

export function reducedFilename(name: string, mime: string): string {
  const ext = mime === "image/webp" ? "webp" : mime === "image/png" ? "png" : "jpg";
  const base = name.replace(/\.[^./\\]+$/, "") || "image";
  return `${base}.${ext}`;
}

type PickedFile = { name: string; size: number; lastModified: number };

export function fileKey(file: PickedFile): string {
  return `${file.name}\u0000${file.size}\u0000${file.lastModified}`;
}

/**
 * Picking again adds to the list instead of replacing it. The same file (name, size, and
 * modified time) is listed once. Single-file pickers keep only the newest pick.
 */
export function mergePicks<T extends PickedFile>(current: T[], added: T[], multiple = true): T[] {
  if (!multiple) return added.length > 0 ? [added[added.length - 1]] : current;
  const seen = new Set(current.map(fileKey));
  const out = [...current];
  for (const file of added) {
    const key = fileKey(file);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(file);
  }
  return out;
}

/** "200 MB", or "100 GB" from a gigabyte up. */
export function formatMegabytes(bytes: number): string {
  return formatBytesShort(bytes);
}

export function fileTooLargeMessage(name: string, maxBytes: number): string {
  return fileTooBigMessage(name, maxBytes);
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const ORIGINAL_PATH_RE = new RegExp(`^originals/(${UUID})/${UUID}$`);

/** Opaque path: the upload slot id plus a random id. No names or filenames. */
export function originalObjectPath(slotId: string, randomId: string): string {
  return `originals/${slotId}/${randomId}`;
}

/** The slot id inside a well-formed originals path, or null. */
export function originalPathSlot(path: unknown): string | null {
  if (typeof path !== "string") return null;
  const match = ORIGINAL_PATH_RE.exec(path);
  return match ? match[1] : null;
}

/** Placeholder Cloudinary public id for a file that lives only in Storage (column is unique, not null). */
export function storageOnlyPublicId(slotId: string): string {
  return `storage-only/${slotId}`;
}

export function isStorageOnlyPublicId(publicId: string | null | undefined): boolean {
  return typeof publicId === "string" && publicId.startsWith("storage-only/");
}

/**
 * Files recorded while the image engine is on and kept only in R2 (no Cloudinary copy) still
 * carry a Cloudinary-style identity, so every builder (`derivativeUrl`, `buildDownloadUrl`,
 * marks, Core, brand templates) keeps making the same chains; lib/media-delivery.ts sends them
 * all to the engine. The `r2/` prefix never exists on Cloudinary: with the engine off these files
 * have no picture there (lib/media-delivery.ts returns no URL for them, like `storage-only/`).
 */
export const ENGINE_ONLY_PREFIX = "r2/";

export function engineOnlyPublicId(slotId: string): string {
  return `${ENGINE_ONLY_PREFIX}${slotId}`;
}

export function isEngineOnlyPublicId(publicId: string | null | undefined): boolean {
  return typeof publicId === "string" && publicId.startsWith(ENGINE_ONLY_PREFIX);
}

/** No copy on Cloudinary at all: kept only in storage, or only in R2 for the engine. */
export function hasNoCloudinaryCopy(publicId: string | null | undefined): boolean {
  return isStorageOnlyPublicId(publicId) || isEngineOnlyPublicId(publicId);
}

const EXTENSION_BY_MIME: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/pjpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/tiff": "tif",
  "image/svg+xml": "svg",
  "application/pdf": "pdf",
};

/** Delivery extension for an engine-only file: the filename's, else one for its type. */
export function engineOnlyExtension(filename: string, mime: string): string {
  const fromName = /\.([a-z0-9]{2,5})$/i.exec(filename.trim())?.[1]?.toLowerCase();
  if (fromName) return fromName === "jpeg" ? "jpg" : fromName;
  return EXTENSION_BY_MIME[mime.toLowerCase().split(";")[0]?.trim() ?? ""] ?? "jpg";
}

/**
 * The Cloudinary-style URL stored for an engine-only file (`image/upload/r2/<slot>.<ext>`).
 * Only lib/media-delivery.ts reads it, and only to hand it to the engine.
 */
export function engineOnlyDeliveryUrl(publicId: string, extension: string, cloudName: string): string {
  if (!isEngineOnlyPublicId(publicId)) throw new Error("Not an engine-only public id.");
  const ext = /^[a-z0-9]{2,5}$/.test(extension) ? extension : "jpg";
  const cloud = encodeURIComponent(cloudName.trim() || "almdam");
  return `https://res.cloudinary.com/${cloud}/image/upload/${publicId.split("/").map(encodeURIComponent).join("/")}.${ext}`;
}

/**
 * The Cloudinary-style URL stored for a video kept in R2 (`video/upload/r2/<slot>.<ext>`;
 * Cloudinary removal, part C). Only lib/media-delivery.ts reads it: playback of the original or
 * the 720p preview from R2, and pictures of the poster frame from the image engine.
 */
export function videoOnlyDeliveryUrl(publicId: string, extension: string, cloudName: string): string {
  if (!isEngineOnlyPublicId(publicId)) throw new Error("Not an engine-only public id.");
  const ext = /^[a-z0-9]{2,5}$/.test(extension) ? extension : "mp4";
  const cloud = encodeURIComponent(cloudName.trim() || "almdam");
  return `https://res.cloudinary.com/${cloud}/video/upload/${publicId.split("/").map(encodeURIComponent).join("/")}.${ext}`;
}
