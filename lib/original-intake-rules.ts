/**
 * Where a new file's bytes go. Pure; shared by the browser upload (through POST
 * /api/upload/sign), Dropbox imports, Core imports, and AI app uploads.
 *
 * Every new file keeps its full original in Cloudflare R2, whatever its size, and nothing goes to
 * Cloudinary (Cloudinary removal, Nov 2026). A file the image engine can draw (images and PDFs,
 * not HEIC/BMP/PSD, up to the engine's 150 MB source cap) gets every preview and size from the
 * engine (`r2/<slot>`); anything else is kept for Original download only and shows a file-type
 * card (`storage-only/<slot>`).
 */

import { DERIVED_SOURCE_MAX_BYTES, engineMime } from "./image-ops";

export type IntakeState = {
  /** `r2OriginalsActive()`: R2 configured and the originals migration applied. */
  r2Originals: boolean;
};

/** Whether the original goes to R2 (all sizes). Without R2 nothing can be stored. */
export function storesOriginalInR2(state: IntakeState): boolean {
  return state.r2Originals;
}

/** Whether the engine can make every picture of this file. `size` null (unknown) is a no. */
export function engineDraws(input: { mime: string; size: number | null }): boolean {
  if (input.size == null || !Number.isFinite(input.size) || input.size < 0) return false;
  if (input.size > DERIVED_SOURCE_MAX_BYTES) return false;
  return engineMime(input.mime || "application/octet-stream");
}
