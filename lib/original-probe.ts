import "server-only";
import sharp from "sharp";
import { ENGINE_MAX_PIXELS, isPdfMime } from "./image-ops";
import { PDF_DEFAULT_DPI } from "./pdf-preview";

/**
 * Pixel size and transparency of an original, read on the server with Sharp (PDFs: the first
 * page's size at Cloudinary's 150 dpi, through PDFium). Used for files recorded without a
 * Cloudinary copy, where Cloudinary's upload answer used to supply these. Null when unknown.
 */
export type ProbedPixels = { width: number; height: number; hasAlpha: boolean | null };

/** Above this the alpha scan is skipped and `hasAlpha` says only whether a channel exists. */
const FULL_SCAN_MAX_PIXELS = 40_000_000;

/**
 * `complete: false` means `bytes` is only the start of the file (its headers): the size is read,
 * but transparency is reported only when the file has no alpha channel at all.
 */
export async function probePixels(bytes: Buffer, mime: string, options: { complete?: boolean } = {}): Promise<ProbedPixels | null> {
  const complete = options.complete !== false;
  try {
    if (isPdfMime(mime)) {
      // PDFium needs the whole file (the page tree is at the end).
      if (!complete) return null;
      const { pdfPageSize } = await import("./pdf-preview");
      const size = await pdfPageSize(bytes, 1);
      if (!size) return null;
      const scale = PDF_DEFAULT_DPI / 72;
      return { width: Math.round(size.width * scale), height: Math.round(size.height * scale), hasAlpha: null };
    }
    if (!mime.toLowerCase().startsWith("image/")) return null;
    const image = sharp(bytes, { limitInputPixels: ENGINE_MAX_PIXELS, failOn: "none" });
    const meta = await image.metadata();
    const turned = (meta.orientation ?? 1) >= 5;
    const width = (turned ? meta.height : meta.width) ?? 0;
    const height = (turned ? meta.width : meta.height) ?? 0;
    if (!(width > 0 && height > 0)) return null;
    let hasAlpha: boolean | null = meta.hasAlpha === false ? false : null;
    // Cloudinary reports "semi_transparent": a channel with every pixel opaque does not count.
    if (meta.hasAlpha && complete && width * height <= FULL_SCAN_MAX_PIXELS) {
      try {
        hasAlpha = !(await image.stats()).isOpaque;
      } catch {
        hasAlpha = null;
      }
    } else if (meta.hasAlpha && complete) {
      hasAlpha = true;
    }
    return { width, height, hasAlpha };
  } catch {
    return null;
  }
}
