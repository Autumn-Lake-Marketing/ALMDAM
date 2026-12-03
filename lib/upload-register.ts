import "server-only";

import type { EmbeddedMetadata } from "./embedded-metadata";
import { extractEmbeddedMetadata } from "./extract-embedded-metadata";
import { intakeIdentity, probeOriginal } from "./original-intake";
import type { ProbedPixels } from "./original-probe";
import { verifyR2Original } from "./originals";
import { r2KeySlot, type OriginalStorage } from "./r2-plan";

export type VerifiedOriginal = {
  /** Which store holds `path`. */
  storage: OriginalStorage;
  path: string;
  bytes: number;
  width: number | null;
  height: number | null;
};

export type VerifiedUpload = {
  cloudinaryPublicId: string;
  cloudinaryUrl: string;
  contentSha256: string;
  embedded: EmbeddedMetadata | null;
  /** Real size of the file the person uploaded (the Storage original when there is one). */
  fileSizeBytes: number;
  original: VerifiedOriginal | null;
  /** Pixel size and transparency read from the original on the server. */
  pixels: ProbedPixels | null;
};

/** Files up to this size are kept in memory while hashed, so their pixels can be read too. */
const PROBE_FULL_MAX_BYTES = 32 * 1024 * 1024;

function positiveInt(value: unknown): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= 100_000 ? n : null;
}

/** What a browser that still sends the old Cloudinary or Supabase upload fields is told. */
export const OLD_UPLOAD_FLOW = "This upload used an older version of ALMDAM. Refresh the page and upload the file again.";

/**
 * Confirms one browser-reported upload before it is recorded. Every new file is an R2 original
 * (Cloudinary removal, Nov 2026); nothing is read from or written to Cloudinary.
 *
 * The R2 object is checked with HeadObject: size must match `declaredSize` and fit `maxBytes`.
 * Up to 512 MB the bytes are also hashed against `content_sha256`; bigger files keep the
 * browser's hash (they cannot be read back in time). Its pixel size and transparency are read
 * from the original on the server.
 *
 * Identity: a file the image engine can draw (images and PDFs, at most 150 MB) gets `r2/<slot>`
 * (lib/large-upload.ts), so every size and mark is made from R2. Anything else (videos, PSD,
 * HEIC, BMP, documents, bigger files) is `storage-only/<slot>` with an empty URL: a file-type
 * card and Original only.
 *
 * `expectedSlot` (new assets) must match the slot in the R2 key. The older flows (a Cloudinary
 * copy, or a Supabase Storage path) are refused with {@link OLD_UPLOAD_FLOW}.
 */
export async function verifyUploadedAsset(input: {
  publicId: string;
  url: string;
  mimeType: string;
  clientHex: unknown;
  cloudinaryHex?: unknown;
  originalPath: unknown;
  originalStorage?: unknown;
  declaredSize?: number;
  originalWidth: unknown;
  originalHeight: unknown;
  maxBytes: number;
  strictMime: boolean;
  expectedSlot?: string | null;
  /** Used for the delivery extension of a file kept only in R2. */
  filename?: string;
}): Promise<VerifiedUpload> {
  if (typeof input.originalPath !== "string" || !input.originalPath || input.originalStorage !== "r2") {
    throw new Error(OLD_UPLOAD_FLOW);
  }
  if (input.publicId || input.url) throw new Error(OLD_UPLOAD_FLOW);
  const slot = r2KeySlot(input.originalPath);
  if (!slot || (input.expectedSlot && input.expectedSlot !== slot)) {
    throw new Error("The upload could not be confirmed. Try again.");
  }
  const path = input.originalPath;
  const stored = await verifyR2Original({
    key: path,
    clientHex: input.clientHex,
    declaredSize: Number(input.declaredSize),
    maxBytes: input.maxBytes,
    keepBytesUpTo: PROBE_FULL_MAX_BYTES,
  });
  const embedded = await extractEmbeddedMetadata(stored.head, input.mimeType);
  const kept = (stored as { bytes?: Buffer }).bytes;
  const pixels: ProbedPixels | null = kept
    ? await probeOriginal(kept, input.mimeType)
    : await probeOriginal(Buffer.from(stored.head), input.mimeType, { complete: false });
  const identity = intakeIdentity({ slotId: slot, filename: input.filename ?? "", mime: input.mimeType, size: stored.sizeBytes });
  return {
    cloudinaryPublicId: identity.publicId,
    cloudinaryUrl: identity.url,
    contentSha256: stored.hash,
    embedded,
    fileSizeBytes: stored.sizeBytes,
    original: {
      storage: "r2",
      path,
      bytes: stored.sizeBytes,
      width: pixels?.width ?? positiveInt(input.originalWidth) ?? null,
      height: pixels?.height ?? positiveInt(input.originalHeight) ?? null,
    },
    pixels,
  };
}
