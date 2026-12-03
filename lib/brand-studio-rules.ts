/**
 * Client-safe. Small rules for the Branding studio (batch 10-29b, items 16 and 20; Nov 8, 2026,
 * items 11, 12, and 14). Pure.
 */

import { fitInside, side } from "./image-geometry";

/** Height of a layout thumbnail's picture row, in CSS pixels (h-8 in the Layout grid). */
export const LAYOUT_THUMB_HEIGHT = 32;
/** Narrowest and widest a layout thumbnail is drawn (width / height). */
export const LAYOUT_THUMB_ASPECT_MIN = 0.5;
export const LAYOUT_THUMB_ASPECT_MAX = 4;

/** Typical shapes by layout name, for a file whose size is not stored (an SVG without dimensions). */
function aspectFromLayoutName(layout: string): number {
  const name = layout.toLowerCase();
  if (name.includes("horizontal")) return 3;
  if (name.includes("stacked")) return 1.4;
  if (name.includes("icon") || name.includes("tree") || name.includes("mark")) return 1;
  return 2;
}

/**
 * A layout thumbnail's shape (item 16): the shape measured in the browser (a trimmed PNG's logo box),
 * else the file's stored size, else a typical shape for the layout's name. Kept between
 * LAYOUT_THUMB_ASPECT_MIN and LAYOUT_THUMB_ASPECT_MAX.
 */
export function layoutThumbAspect(input: {
  measured?: number | null;
  width?: number | null;
  height?: number | null;
  layout: string;
}): number {
  const fromFile = input.width && input.height && input.width > 0 && input.height > 0 ? input.width / input.height : null;
  const raw = input.measured && input.measured > 0 ? input.measured : (fromFile ?? aspectFromLayoutName(input.layout));
  return Math.min(LAYOUT_THUMB_ASPECT_MAX, Math.max(LAYOUT_THUMB_ASPECT_MIN, raw));
}

/** The thumbnail's picture box width in CSS pixels for that shape (the grid caps it at the tile's width). */
export function layoutThumbWidth(aspect: number): number {
  return Math.round(LAYOUT_THUMB_HEIGHT * aspect);
}

export type SizeAxis = "width" | "height";

/** How a measure is written in a size box: whole pixels, or up to two decimals for in / cm / mm. */
function formatMeasure(value: number, unit: string): string {
  if (unit === "px") return String(Math.max(1, Math.round(value)));
  return String(Math.round(value * 100) / 100);
}

/**
 * Custom size as two boxes, Width and Height, like Canva (item 20). The shape is locked to the logo:
 * the box last typed in is the one the download uses (`axis`), and the other shows the side that
 * follows from the logo's shape. With no number yet, or no known shape, the other box is empty.
 */
export function linkedCustomSize(
  axis: SizeAxis,
  amount: string,
  aspect: number | null,
  unit: string,
): { width: string; height: string } {
  const n = Number(amount);
  const other = amount.trim() && Number.isFinite(n) && n > 0 && aspect && aspect > 0 ? formatMeasure(axis === "width" ? n / aspect : n * aspect, unit) : "";
  return axis === "width" ? { width: amount, height: other } : { width: other, height: amount };
}

export type PixelBox = { width: number; height: number };

/**
 * What a raster download will measure (Nov 8, 2026, items 12 and 14), worked out the way the
 * download route sizes it (`cloudinaryDownloadTransform` in lib/core-download.ts):
 *
 * - `pixels`: the exact size. `notEnlarged` when the file is smaller than the size asked for, so
 *   the download keeps the file's own size (`c_limit` never enlarges).
 * - `edge`: only one side is known (no shape for this file yet).
 * - `unknown`: Original of a file whose size is not stored.
 */
export type ExportSize =
  | { kind: "pixels"; width: number; height: number; notEnlarged: boolean }
  | { kind: "edge"; px: number; side: "long" | "width" | "height" }
  | { kind: "unknown" };

/** The size asked for, in the terms the route uses. `limit` is a shared size's box (More sizes). */
export type ExportAsk =
  | { kind: "original" }
  | { kind: "long"; edge: number }
  | { kind: "width"; px: number }
  | { kind: "limit"; maxWidth: number | null; maxHeight: number | null }
  | { kind: "scale"; side: "width" | "height"; px: number };

const PX_MAX = 8000;

function known(box: PixelBox | null | undefined): PixelBox | null {
  return box && box.width > 0 && box.height > 0 ? box : null;
}

/**
 * `source` is the size the raster copy starts from (the file's stored size, or an SVG's nominal
 * size); `aspect` is the logo's shape when the size is not known. Sides are rounded as Cloudinary
 * and the image engine round them (`side` / `fitInside` in lib/image-geometry.ts).
 */
export function exportSize(ask: ExportAsk, input: { aspect: number | null; source: PixelBox | null }): ExportSize {
  const source = known(input.source);
  // Without a stored size, a stand-in of the logo's shape gives the same proportions.
  const shape = source ?? (input.aspect && input.aspect > 0 ? { width: input.aspect * 1_000_000, height: 1_000_000 } : null);
  if (ask.kind === "original") {
    return source ? { kind: "pixels", ...source, notEnlarged: false } : { kind: "unknown" };
  }
  if (ask.kind === "scale") {
    // Custom (`c_scale` on one side, then `c_limit` at 8000): the side typed in is exact, it may
    // enlarge, and the other side follows the shape.
    if (!shape) return { kind: "edge", px: ask.px, side: ask.side };
    const scaled =
      ask.side === "width"
        ? { width: ask.px, height: side((shape.height * ask.px) / shape.width) }
        : { width: side((shape.width * ask.px) / shape.height), height: ask.px };
    const capped = fitInside(scaled, PX_MAX, PX_MAX);
    return { kind: "pixels", ...(capped.scale < 1 ? capped.out : scaled), notEnlarged: false };
  }
  // Everything else is a `c_limit` box: the logo fits inside it and is never enlarged.
  const limit =
    ask.kind === "long"
      ? { maxWidth: ask.edge, maxHeight: ask.edge }
      : ask.kind === "width"
        ? { maxWidth: ask.px, maxHeight: PX_MAX }
        : { maxWidth: ask.maxWidth, maxHeight: ask.maxHeight };
  if (!shape) {
    if (ask.kind === "long") return { kind: "edge", px: ask.edge, side: "long" };
    if (limit.maxWidth != null) return { kind: "edge", px: limit.maxWidth, side: "width" };
    return limit.maxHeight != null ? { kind: "edge", px: limit.maxHeight, side: "height" } : { kind: "unknown" };
  }
  const fitted = fitInside(shape, limit.maxWidth ?? undefined, limit.maxHeight ?? undefined);
  if (source && fitted.scale >= 1) {
    // Already this size or smaller: the download is the file's own size.
    const exact = source.width === limit.maxWidth || source.height === limit.maxHeight;
    return { kind: "pixels", ...source, notEnlarged: !exact };
  }
  return { kind: "pixels", ...fitted.out, notEnlarged: false };
}

/** "3840 × 2160 px", always with both numbers when they are known (item 12). */
export function exportSizeWords(size: ExportSize): string {
  if (size.kind === "pixels") return `${size.width} × ${size.height} px`;
  if (size.kind === "edge") {
    if (size.side === "long") return `${size.px} px on the longest side`;
    return size.side === "width" ? `${size.px} px wide` : `${size.px} px tall`;
  }
  return "Full size as designed";
}

/**
 * Arrow keys in a radio group (WAI-ARIA radio pattern): Right and Down go to the next choice, Left
 * and Up to the previous one, wrapping; Home and End go to the first and last. Null for any other
 * key. `index` -1 (focus elsewhere) starts from the ends.
 */
export function nextRadioIndex(index: number, count: number, key: string): number | null {
  if (count <= 0) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const step = key === "ArrowRight" || key === "ArrowDown" ? 1 : key === "ArrowLeft" || key === "ArrowUp" ? -1 : 0;
  if (step === 0) return null;
  if (index < 0) return step > 0 ? 0 : count - 1;
  return (index + step + count) % count;
}
