/**
 * How the image engine writes a PNG, chosen to land near Cloudinary's file sizes without visible
 * loss. Pure: no Sharp here (lib/image-engine.ts runs the candidates and checks the result).
 *
 * Cloudinary's PNGs were 2–4× smaller than the engine's for the same pixels because:
 * - it compresses harder (zlib level 9) and picks row filters per picture: adaptive filters help
 *   photos and gradients, while flat logos are often smaller with no filter at all;
 * - a picture with 256 colours or fewer (most flat logos) is written as an exact palette PNG,
 *   which loses nothing;
 * - with `q_auto` (and any `q_<n>`) on a PNG, Cloudinary may write a quantised 8-bit PNG when it
 *   cannot be told apart from the original.
 *
 * The engine does the same: candidates in order, the smallest one that passes wins. A quantised
 * candidate passes only when it is visually lossless against the RGBA pixels it came from
 * ({@link QUANTISE_LIMITS}); an exact palette must reproduce every pixel. `fl_png8` keeps its
 * 8-bit palette (lossy by request), and `fl_png32` stays full RGBA (Core and brand-template ink
 * measurement read those pixels).
 */

export type PngCandidate =
  /** Full colour (RGBA, or RGB when nothing is see-through), adaptive filters, zlib level 9. */
  | { kind: "truecolour" }
  /** Full colour, no row filter, zlib level 9: often smaller for flat graphics. */
  | { kind: "truecolour-flat" }
  /** Palette of exactly the picture's colours. Lossless; checked pixel for pixel. */
  | { kind: "palette-exact"; colours: number }
  /** libimagequant at its best quality, no dithering, only kept when visually lossless. Palette
   * PNGs are written without row filters, which only make them bigger. */
  | { kind: "quantised" }
  /** `fl_png8`: an 8-bit palette, as asked. */
  | { kind: "png8" };

/** Above this, quantising (encode, decode, compare) costs more time than it saves bytes. */
export const QUANTISE_MAX_PIXELS = 16_000_000;

/** Counting stops at this many distinct colours. */
export const PALETTE_MAX_COLOURS = 256;

/**
 * What "visually lossless" means for a quantised PNG, in 0–255 steps on colour premultiplied by
 * alpha (so a colour change under a clear pixel does not count) and on alpha itself: the mean
 * error and the 99.5th-percentile error must both be small, and all but one pixel in 10,000 must
 * stay close. (A lone edge pixel 25 steps off cannot be seen; a patch of them can.)
 */
export const QUANTISE_LIMITS = { mean: 0.75, p995: 6, p9999: 24 } as const;

/** The candidates to try for one PNG, in order of preference. */
export function pngCandidates(input: {
  /** Distinct RGBA colours, or null when there are more than {@link PALETTE_MAX_COLOURS}. */
  uniqueColours: number | null;
  /** Quality from `q_auto` or `q_<n>`; null when the chain sets none. */
  quality: number | null;
  palette: boolean;
  rgba: boolean;
  pixels: number;
}): PngCandidate[] {
  if (input.palette) return [{ kind: "png8" }];
  const out: PngCandidate[] = [{ kind: "truecolour" }];
  // A second full-colour encode is cheap up to the quantising size, and never loses anything.
  if (input.pixels <= QUANTISE_MAX_PIXELS) out.push({ kind: "truecolour-flat" });
  if (input.rgba) return out;
  if (input.uniqueColours != null && input.uniqueColours <= PALETTE_MAX_COLOURS) {
    out.push({ kind: "palette-exact", colours: Math.max(2, input.uniqueColours) });
    return out;
  }
  if (input.quality != null && input.pixels <= QUANTISE_MAX_PIXELS) out.push({ kind: "quantised" });
  return out;
}

/**
 * Distinct RGBA colours in 8-bit RGBA pixels, or null once there are more than `limit`.
 * Fully clear pixels count as one colour whatever their RGB.
 */
export function countColours(data: Uint8Array, limit = PALETTE_MAX_COLOURS): number | null {
  const seen = new Set<number>();
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3];
    const key = alpha === 0 ? 0 : ((data[i] << 24) | (data[i + 1] << 16) | (data[i + 2] << 8) | alpha) >>> 0;
    if (!seen.has(key)) {
      seen.add(key);
      if (seen.size > limit) return null;
    }
  }
  return seen.size;
}

export type PixelError = { mean: number; p995: number; p9999: number; max: number };

/**
 * Per-pixel error between two same-sized 8-bit RGBA buffers: the largest change of any colour
 * channel premultiplied by alpha, or of alpha itself.
 */
export function pixelError(a: Uint8Array, b: Uint8Array): PixelError {
  if (a.length !== b.length || a.length % 4 !== 0) return { mean: Infinity, p995: Infinity, p9999: Infinity, max: Infinity };
  const histogram = new Uint32Array(256);
  let total = 0;
  let max = 0;
  const count = a.length / 4;
  for (let i = 0; i < a.length; i += 4) {
    const alphaA = a[i + 3];
    const alphaB = b[i + 3];
    let worst = Math.abs(alphaA - alphaB);
    for (let c = 0; c < 3; c++) {
      const diff = Math.abs((a[i + c] * alphaA - b[i + c] * alphaB) / 255);
      if (diff > worst) worst = diff;
    }
    const step = Math.min(255, Math.round(worst));
    histogram[step]++;
    total += worst;
    if (worst > max) max = worst;
  }
  const percentile = (share: number): number => {
    const target = Math.ceil(count * share);
    let seen = 0;
    for (let step = 0; step < 256; step++) {
      seen += histogram[step];
      if (seen >= target) return step;
    }
    return 255;
  };
  return { mean: count ? total / count : 0, p995: percentile(0.995), p9999: percentile(0.9999), max };
}

/** Whether a quantised PNG is close enough to keep. */
export function visuallyLossless(
  error: PixelError,
  limits: { mean: number; p995: number; p9999: number } = QUANTISE_LIMITS,
): boolean {
  return error.mean <= limits.mean && error.p995 <= limits.p995 && error.p9999 <= limits.p9999;
}

/** The smallest candidate output that passed. Ties keep the earlier (preferred) candidate. */
export function smallestPassing<T extends { bytes: { length: number }; passed: boolean }>(results: readonly T[]): T | null {
  let best: T | null = null;
  for (const result of results) {
    if (!result.passed) continue;
    if (!best || result.bytes.length < best.bytes.length) best = result;
  }
  return best;
}
