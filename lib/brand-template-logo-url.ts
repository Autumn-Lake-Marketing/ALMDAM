/**
 * Cloudinary delivery URLs for brand-template logos. Pure: no fetch and no API secret.
 *
 * Strict transformations are on for this cloud, so a derived URL is refused unless its
 * signature matches the path that is actually requested. The `.png` extension is part of
 * that path. Set it before signing. Signing the `.svg` (or `.jpg`) URL and then swapping
 * the extension leaves a signature Cloudinary rejects.
 *
 * Print PNGs are often huge and 16-bit. `e_trim` on the original is a 400 (the size limit
 * applies before a later resize) and a 16-bit `f_png` fails the ink reader. Resize and
 * force an 8-bit PNG first, then trim.
 */

import { parseDeliveryUrl } from "./cloudinary-url";

const TRANSFORM_RE = /^[a-z0-9_,:./-]+$/i;
const HEX_RE = /^[0-9a-f]{6}$/;

export type LogoRasterOptions = {
  /** Longest edge of the raster Cloudinary builds before trim. */
  edge: number;
  /** Template orange without a leading `#`, or null to leave the file's colours. */
  tint: string | null;
  /** Extra scale after trim, in pixels. Null keeps the limited size. */
  scaleHeight: number | null;
  /** False skips `e_trim` when Cloudinary refuses the trimmed derivative. */
  trim: boolean;
  /** Ink box in the limited image, used when trim is off so the email mark is not letterboxed. */
  crop?: { x: number; y: number; width: number; height: number } | null;
};

/** Shown when a logo still cannot be loaded. No status codes and no vendor names. */
export const LOGO_LOAD_PROBLEM = "The logo file could not be loaded. Try again, or pick another logo file.";

function px(value: number, min = 1): number {
  if (!Number.isInteger(value) || value < min || value > 4096) throw new Error("Invalid logo size.");
  return value;
}

/**
 * Derivative chain. `c_limit` and `fl_png32` run before `e_trim` so the trim sees a small
 * 8-bit image. A tint or a later scale is followed by another 8-bit PNG step.
 */
export function logoRasterChain(options: LogoRasterOptions): string {
  const edge = px(options.edge);
  const steps = [`c_limit,w_${edge},h_${edge},f_png,fl_png32`];
  if (options.trim) steps.push("e_trim");
  if (options.crop) {
    steps.push(
      `c_crop,x_${px(options.crop.x, 0)},y_${px(options.crop.y, 0)},w_${px(options.crop.width)},h_${px(options.crop.height)}`,
    );
  }
  if (options.tint) {
    const hex = options.tint.toLowerCase();
    if (!HEX_RE.test(hex)) throw new Error("Invalid logo tint.");
    steps.push(`e_colorize:100,co_rgb:${hex}`);
  }
  if (options.scaleHeight != null) steps.push(`c_scale,h_${px(options.scaleHeight)}`);
  if (options.tint || options.scaleHeight != null || options.crop) steps.push("f_png,fl_png32");
  const chain = steps.join("/");
  if (!TRANSFORM_RE.test(chain)) throw new Error("Invalid logo transform.");
  return chain;
}

function pngSource(source: string): string {
  if (/\.[a-z0-9]+$/i.test(source)) return source.replace(/\.[a-z0-9]+$/i, ".png");
  return `${source}.png`;
}

/**
 * The same file as an unsigned PNG derivative. Existing transforms and signatures are
 * dropped. The extension is `.png` on the way out, ready to sign.
 * Returns null when `originalUrl` is not a Cloudinary delivery URL.
 */
export function logoPngUrl(originalUrl: string, transform: string): string | null {
  if (!TRANSFORM_RE.test(transform) || transform.includes("..")) return null;
  const parts = parseDeliveryUrl(originalUrl);
  if (!parts) return null;
  const path = [transform, parts.version ?? "", pngSource(parts.source)].filter((part) => part.length > 0).join("/");
  return `${parts.prefix}${path}${parts.suffix}`;
}

/** Status and Cloudinary's error header, with nothing that could carry a signature or a URL. */
export function cloudinaryLogoFailure(
  status: number,
  cldErrorHeader: string | null,
): { status: number; cldError: string | null } {
  const raw = (cldErrorHeader ?? "").replace(/[\r\n]+/g, " ").trim();
  const cldError = raw.replace(/s--[A-Za-z0-9_-]{6,40}--/g, "").replace(/https?:\/\/\S+/gi, "").trim().slice(0, 240);
  return { status, cldError: cldError || null };
}
