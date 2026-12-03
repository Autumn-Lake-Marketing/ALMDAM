/**
 * Output size of each Cloudinary crop mode, as exact pixel math. The engine resizes to these
 * numbers, so its output dimensions match Cloudinary's for the same chain. Pure.
 *
 * Rounding follows Cloudinary, measured on its own delivery (October 2026, every crop mode the
 * app sends, on sources made to land on .5 and on either side of it):
 * - A side worked out from a scale or an aspect ratio is rounded to the nearest pixel, halves up
 *   (`c_limit,w_1000` of 2000 × 1125 is 1000 × 563; of 8000 × 4500 to 3000 is 3000 × 1688). The
 *   side that limits a resize gets the requested number exactly.
 * - One exception: the region `c_fill,g_auto,ar_<w>:<h>` keeps ({@link autoRegion}). Cloudinary
 *   rounds the picture's whole side out to the ratio first, then scales the cut side back and
 *   rounds down. 1200:630 of 1600 × 1200: the full 1200 px height would need 2285.7 → 2286 px of
 *   width, so the height kept is ⌊1600 × 1200 ⁄ 2286⌋ = 839 (the default centre keeps 840). The
 *   kept side can be a pixel short even when the plain arithmetic is whole (9:16 of 640 × 480
 *   keeps 269 × 480); it never depends on the picture's content. Measured on 644 crops (October
 *   2026), with no miss.
 */

import type { TransformStep } from "./image-ops";

export type Size = { width: number; height: number };

export type GeometryPlan =
  | { kind: "none"; out: Size }
  /** Resize to exactly `out` (the aspect ratio is already in the numbers). */
  | { kind: "resize"; out: Size }
  /**
   * Cut a `region` of the source (source pixels) and resize it to `out`. Where the region sits is
   * decided by `gravity` (lib/image-engine.ts: the centre, or the subject for `g_auto`).
   */
  | { kind: "cover"; out: Size; region: Size; gravity: "auto" | "center" }
  /** Fit inside `inner`, then pad to `out` on `background`, centred. */
  | { kind: "pad"; inner: Size; out: Size; background: string }
  /** Cut a rectangle from the current pixels. */
  | { kind: "extract"; left: number; top: number; out: Size };

/** Absorbs float error such as 3000 × (1920 / 3000) = 1919.9999999. */
const EPSILON = 1e-6;

/** Cloudinary's rounding for a computed side: nearest pixel, halves up, never below 1. */
export function side(value: number): number {
  return Math.max(1, Math.floor(value + 0.5 + EPSILON));
}

/**
 * How the region of an aspect-ratio crop is sized: `nearest` for the default centre gravity,
 * `auto` for `g_auto` ({@link autoRegion}).
 */
export type RegionRounding = "nearest" | "auto";

function ratioOf(aspect: string | undefined): number | null {
  if (!aspect) return null;
  const [w, h] = aspect.split(":").map(Number);
  if (!w || !h) return null;
  return w / h;
}

/**
 * Fit `size` inside the box (missing sides do not limit). The side that limits gets the box's
 * number exactly; the other is rounded ({@link side}). Scale 1 when nothing limits.
 */
export function fitInside(size: Size, width?: number, height?: number): { scale: number; out: Size } {
  const byWidth = width ? width / size.width : Infinity;
  const byHeight = height ? height / size.height : Infinity;
  if (byWidth === Infinity && byHeight === Infinity) return { scale: 1, out: size };
  if (byWidth <= byHeight) {
    return { scale: byWidth, out: { width: width as number, height: side((size.height * (width as number)) / size.width) } };
  }
  return { scale: byHeight, out: { width: side((size.width * (height as number)) / size.height), height: height as number } };
}

/**
 * Largest region of `ratio` that fits inside `size`, no scaling. `auto` is how Cloudinary sizes
 * the region `g_auto` keeps ({@link autoRegion}); every other gravity rounds to the nearest pixel.
 */
export function largestRegion(size: Size, ratio: number, rounding: RegionRounding = "nearest"): Size {
  if (Math.abs(size.width / size.height - ratio) < EPSILON) return size;
  if (rounding === "auto") return autoRegion(size, ratio);
  if (size.width / size.height > ratio) return { width: Math.min(size.width, side(size.height * ratio)), height: size.height };
  return { width: size.width, height: Math.min(size.height, side(size.width / ratio)) };
}

/**
 * The region `c_fill,g_auto,ar_…` keeps (see the rounding notes at the top): the whole side's
 * partner at `ratio` is rounded to the nearest pixel, and the cut side is the picture's area over
 * it, rounded down. Too wide: the full width would need `side(width ⁄ ratio)` of height, so the
 * width kept is ⌊width × height ⁄ that⌋; too tall, the same the other way round.
 */
export function autoRegion(size: Size, ratio: number): Size {
  const area = size.width * size.height;
  if (size.width / size.height > ratio) {
    const tall = side(size.width / ratio);
    return { width: Math.max(1, Math.min(size.width, Math.floor(area / tall))), height: size.height };
  }
  const wide = side(size.height * ratio);
  return { width: size.width, height: Math.max(1, Math.min(size.height, Math.floor(area / wide))) };
}

/** Smallest box of `ratio` that holds `size`, no scaling. */
export function smallestBox(size: Size, ratio: number): Size {
  if (Math.abs(size.width / size.height - ratio) < EPSILON) return size;
  if (size.width / size.height > ratio) return { width: size.width, height: Math.max(size.height, side(size.width / ratio)) };
  return { width: Math.max(size.width, side(size.height * ratio)), height: size.height };
}

/** Requested box from width, height, and aspect ratio. Null when it depends on the source. */
function requestedBox(step: { width?: number; height?: number; aspect?: string }): Size | null {
  const ratio = ratioOf(step.aspect);
  if (step.width && step.height) return { width: step.width, height: step.height };
  if (step.width && ratio) return { width: step.width, height: side(step.width / ratio) };
  if (step.height && ratio) return { width: side(step.height * ratio), height: step.height };
  return null;
}

/** The source region that, scaled to cover `box`, gives exactly `box`. */
function coverRegion(size: Size, box: Size, rounding: RegionRounding): Size {
  return largestRegion(size, box.width / box.height, rounding);
}

function regionRounding(gravity: "auto" | "center"): RegionRounding {
  return gravity === "auto" ? "auto" : "nearest";
}

/**
 * The resize or crop one step makes from `size`. `cropScale` converts `c_crop` coordinates
 * picked on Cloudinary's copy to the R2 original when the original is bigger (big photos keep a
 * reduced copy on Cloudinary).
 */
export function planGeometry(step: TransformStep, size: Size, cropScale = 1, options: { vector?: boolean } = {}): GeometryPlan {
  switch (step.op) {
    case "limit": {
      const fit = fitInside(size, step.width, step.height);
      if (fit.scale >= 1) return { kind: "none", out: size };
      return { kind: "resize", out: fit.out };
    }
    case "fit": {
      const fit = fitInside(size, step.width, step.height);
      return fit.scale === 1 ? { kind: "none", out: size } : { kind: "resize", out: fit.out };
    }
    case "scale": {
      if (step.width && step.height) return { kind: "resize", out: { width: step.width, height: step.height } };
      if (step.width) return { kind: "resize", out: { width: step.width, height: side((size.height * step.width) / size.width) } };
      if (step.height) return { kind: "resize", out: { width: side((size.width * step.height) / size.height), height: step.height } };
      return { kind: "none", out: size };
    }
    case "fill": {
      const box = requestedBox(step);
      const ratio = ratioOf(step.aspect);
      // An SVG is cut as a vector: its region rounds to the nearest pixel, `g_auto` too
      // (measured Nov 16, 2026: 9:16 of a 1920 × 1080 SVG keeps 608 px of width on Cloudinary, of
      // the same picture as a raster 607).
      const rounding = options.vector ? "nearest" : regionRounding(step.gravity);
      if (!box) {
        if (ratio) {
          const region = largestRegion(size, ratio, rounding);
          return { kind: "cover", out: region, region, gravity: step.gravity };
        }
        // Width or height alone without an aspect: Cloudinary scales to that side.
        return planGeometry({ op: "scale", width: step.width, height: step.height }, size);
      }
      if (!step.enlarge && (box.width > size.width || box.height > size.height)) {
        // `c_lfill` never enlarges: a side of the box bigger than the picture becomes the
        // picture's side (Cloudinary sends 400 × 300 of a 300 × 200 file as 300 × 200, and of a
        // 500 × 200 file as 400 × 200), then the picture fills that box.
        const clamped = { width: Math.min(box.width, size.width), height: Math.min(box.height, size.height) };
        return { kind: "cover", out: clamped, region: coverRegion(size, clamped, rounding), gravity: step.gravity };
      }
      return { kind: "cover", out: box, region: coverRegion(size, box, rounding), gravity: step.gravity };
    }
    case "pad": {
      const box = requestedBox(step);
      const ratio = ratioOf(step.aspect);
      if (!box) {
        if (!ratio) return { kind: "none", out: size };
        const out = smallestBox(size, ratio);
        return { kind: "pad", inner: size, out, background: step.background };
      }
      return { kind: "pad", inner: fitInside(size, box.width, box.height).out, out: box, background: step.background };
    }
    case "crop": {
      const left = Math.min(size.width - 1, Math.max(0, Math.round(step.x * cropScale)));
      const top = Math.min(size.height - 1, Math.max(0, Math.round(step.y * cropScale)));
      const width = Math.max(1, Math.min(size.width - left, Math.round(step.width * cropScale)));
      const height = Math.max(1, Math.min(size.height - top, Math.round(step.height * cropScale)));
      return { kind: "extract", left, top, out: { width, height } };
    }
    default:
      return { kind: "none", out: size };
  }
}

/** Output size after every geometric step, ignoring trim (which depends on the pixels). */
export function plannedOutputSize(steps: readonly TransformStep[], source: Size, cropScale = 1, options: { vector?: boolean } = {}): Size {
  let size = source;
  let vector = options.vector === true;
  for (const step of steps) {
    if (!GEOMETRY_OPS.has(step.op)) vector = false;
    size = planGeometry(step, size, cropScale, { vector }).out;
  }
  return size;
}

/**
 * Steps that only size and cut. An SVG stays a vector on Cloudinary until the first step that
 * draws on it (trim, colour, a mark); the engine follows that for crop rounding.
 */
export const GEOMETRY_OPS: ReadonlySet<TransformStep["op"]> = new Set(["limit", "fit", "scale", "fill", "pad", "crop"]);

// ---------------------------------------------------------------------------
// Where a crop sits (`g_auto` and centre)
// ---------------------------------------------------------------------------

/**
 * Longest edge of the grey copy `g_auto` looks for the subject on (lib/image-engine.ts).
 *
 * Cloudinary's automatic gravity is a learned saliency model; the engine cannot run it. Measured
 * on 28 photos and a PDF page against Cloudinary's own crops (October 2026, every crop aspect the
 * app sends), centring the crop on the centroid of edge energy (the Laplacian of the grey copy)
 * came closest: on photos it is about as close as anything simple gets (mean placement error 27 %
 * of the free range, against 30 % for libvips' attention point with a rule-of-thirds shift), and
 * on text pages it follows the body of the page (8–18 %, against 26–58 % for attention, which
 * fixed on the heading and cropped from the top-left corner).
 */
export const FOCUS_EDGE = 160;

/**
 * Centroid of edge energy (absolute 4-neighbour Laplacian) of a `width` × `height` grey picture,
 * in its pixels; null when the picture is flat. Pure.
 */
export function edgeCentroid(grey: Uint8Array, width: number, height: number): { x: number; y: number } | null {
  let sx = 0;
  let sy = 0;
  let total = 0;
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const v = Math.abs(4 * grey[i] - grey[i - 1] - grey[i + 1] - grey[i - width] - grey[i + width]);
      if (v === 0) continue;
      sx += v * (x + 0.5);
      sy += v * (y + 0.5);
      total += v;
    }
  }
  return total > 0 ? { x: sx / total, y: sy / total } : null;
}

/** Centre offset along one side, the way Cloudinary rounds it (down). */
export function centreOffset(length: number, window: number): number {
  return Math.max(0, Math.floor((length - window) / 2));
}

/**
 * Start of a `window`-long crop along a `length`-long side, centred on the subject (`focus`,
 * source pixels) and kept inside the picture; the centre when there is no subject. Pure.
 */
export function autoCropOffset(length: number, window: number, focus: number | null): number {
  if (window >= length) return 0;
  if (focus == null || !Number.isFinite(focus)) return centreOffset(length, window);
  return Math.min(length - window, Math.max(0, Math.round(focus - window / 2)));
}

/** Where a cover region sits in the source, for either gravity. */
export function coverOffsets(
  source: Size,
  region: Size,
  gravity: "auto" | "center",
  focus: { x: number; y: number } | null,
): { left: number; top: number } {
  if (gravity === "center" || !focus) {
    return { left: centreOffset(source.width, region.width), top: centreOffset(source.height, region.height) };
  }
  return {
    left: autoCropOffset(source.width, region.width, focus.x),
    top: autoCropOffset(source.height, region.height, focus.y),
  };
}
