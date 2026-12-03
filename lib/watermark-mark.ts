/**
 * Readable Cloudinary text marks. Dark fill plus a light outline so the words
 * stay visible on white logos and on dark photos. Shared by share links and
 * the Guest preview.
 */

import { sanitizeWatermarkText, type WatermarkPosition } from "./library-share";

export const DEFAULT_WATERMARK_TEXT = "Autumn Lake";
export const GUEST_PREVIEW_TEXT = "Autumn Lake – Preview only";

export const WATERMARK_STYLES = ["corner", "cover", "tiled"] as const;
export type WatermarkStyle = (typeof WATERMARK_STYLES)[number];

/** Short label for a share-link row. */
export function watermarkStyleLabel(style: WatermarkStyle): string {
  if (style === "cover") return "full cover";
  if (style === "tiled") return "repeated logo";
  return "corner";
}

const GRAVITY: Record<WatermarkPosition, string> = {
  ne: "north_east",
  nw: "north_west",
  se: "south_east",
  sw: "south_west",
};

/**
 * Light stroke underneath, dark fill on top. A single `co_` after `e_outline`
 * replaces the fill, which made the old mark white-only and invisible on logos.
 */
function readablePair(fontStroke: number, fontFill: number, encoded: string, tail: string): string {
  const stroke = `l_text:Arial_${fontStroke}_bold:${encoded},co_rgb:ffffff,e_outline:outer:10:0,${tail}`;
  const fill = `l_text:Arial_${fontFill}_bold:${encoded},co_rgb:1c1917,${tail}`;
  return `${stroke}/${fill}`;
}

export function isWatermarkStyle(value: string): value is WatermarkStyle {
  return (WATERMARK_STYLES as readonly string[]).includes(value);
}

/** Percent-encode overlay text. Commas and slashes stay inside the layer. */
export function encodeMarkText(text: string): string {
  return encodeURIComponent(text).replace(/[!'()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * One Cloudinary path component.
 * Corner is a small mark. Cover is a large diagonal tile. Center is the guest preview.
 */
export function readableMarkLayer(
  text: string,
  style: WatermarkStyle | "center",
  position: WatermarkPosition = "se",
): string | null {
  const clean = style === "center" ? text.replace(/[\\/]/g, " ").replace(/\s+/g, " ").trim() : sanitizeWatermarkText(text);
  if (!clean) return null;
  const encoded = encodeMarkText(clean);
  if (style === "cover") {
    return readablePair(72, 64, encoded, "o_55,a_-30,fl_tiled");
  }
  if (style === "center") {
    return readablePair(80, 72, encoded, "o_70,g_center");
  }
  const gravity = GRAVITY[position] ?? GRAVITY.se;
  return readablePair(42, 36, encoded, `o_90,g_${gravity},x_24,y_24`);
}
