import "server-only";
import sharp, { type PngOptions, type Sharp } from "sharp";
import { coverOffsets, edgeCentroid, FOCUS_EDGE, GEOMETRY_OPS, planGeometry, type GeometryPlan, type Size } from "./image-geometry";
import {
  contentTypeForFormat,
  ENGINE_MAX_PIXELS,
  isPdfMime,
  type ImageJob,
  type OutputFormat,
  type TransformStep,
} from "./image-ops";
import { renderTextLayer, renderTiledMark } from "./image-marks";
import { trimBox } from "./image-trim";
import { layerGrowth, placeLayer } from "./image-text-layout";
import { PDF_DEFAULT_DPI, renderPdfPage } from "./pdf-preview";
import { countColours, pixelError, pngCandidates, smallestPassing, visuallyLossless, type PngCandidate } from "./png-encoding";
import { svgNominalSize } from "./svg-tint";
import {
  colourCounts,
  readPalette,
  readPngHeader,
  rowStreamable,
  TooManyColours,
  weightedSample,
  writePalettePng,
  type Palette,
  type PngHeader,
} from "./png-stream";

/**
 * The image engine: runs one parsed job (lib/image-ops.ts) on an original's bytes with Sharp
 * (libvips). Every step works on 8-bit RGBA so steps can follow each other in any order, the
 * way Cloudinary applies chained components. The original is only read, never changed.
 */

// One libvips thread pool per instance, shared by concurrent requests; cache off so a burst of
// big originals does not keep decoded pixels around after the response.
sharp.cache(false);
sharp.concurrency(Math.max(1, Math.min(4, sharp.concurrency())));

export class EngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EngineError";
  }
}

type Pixels = { data: Buffer; width: number; height: number };

export type EngineResult = {
  bytes: Buffer;
  contentType: string;
  format: OutputFormat;
  width: number;
  height: number;
};

const DEFAULT_QUALITY: Record<OutputFormat, number> = { jpg: 80, webp: 80, avif: 55, png: 100, gif: 100 };

/**
 * Work admitted at once per instance, weighted by the source's pixels: a function has 2 GB on
 * Vercel's Hobby plan (memory cannot be raised there), and each step holds the picture as 8-bit
 * RGBA (4 bytes a pixel, often twice while a step runs). At most {@link MAX_PARALLEL_JOBS} jobs
 * run together, and together they may hold {@link PIXEL_BUDGET} source pixels; a single job is
 * always admitted, whatever its size (the engine already refuses more than ENGINE_MAX_PIXELS).
 */
const MAX_PARALLEL_JOBS = 2;
export const PIXEL_BUDGET = 60_000_000;
let running = 0;
let pixelsInFlight = 0;
const waiting: { weight: number; resolve: () => void }[] = [];

function admits(weight: number): boolean {
  if (running === 0) return true;
  return running < MAX_PARALLEL_JOBS && pixelsInFlight + weight <= PIXEL_BUDGET;
}

function wake(): void {
  while (waiting.length > 0 && admits(waiting[0].weight)) {
    const next = waiting.shift() as { weight: number; resolve: () => void };
    running++;
    pixelsInFlight += next.weight;
    next.resolve();
  }
}

async function slot<T>(weight: number, work: () => Promise<T>): Promise<T> {
  if (waiting.length === 0 && admits(weight)) {
    running++;
    pixelsInFlight += weight;
  } else {
    await new Promise<void>((resolve) => waiting.push({ weight, resolve }));
  }
  try {
    return await work();
  } finally {
    running--;
    pixelsInFlight -= weight;
    wake();
  }
}

/** Source pixels a job will hold, from the header only (PDF pages count as one A4 page at 150 dpi). */
async function jobWeight(input: Buffer, mime: string): Promise<number> {
  if (isPdfMime(mime)) return 2_200_000;
  try {
    const meta = await sharp(input, { limitInputPixels: false }).metadata();
    return Math.max(1, (meta.width ?? 1) * (meta.height ?? 1));
  } catch {
    return 1;
  }
}

function rawInput(pixels: Pixels) {
  return sharp(pixels.data, { raw: { width: pixels.width, height: pixels.height, channels: 4 } });
}

async function toPixels(image: Sharp): Promise<Pixels> {
  const { data, info } = await image.ensureAlpha().raw({ depth: "uchar" }).toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

type Decoded = { pixels: Pixels; source: Size; firstStepDone: boolean };

/**
 * The SVG's size to cut librsvg's picture to, when librsvg rounded a fractional size up by a
 * pixel (never more, so a size this reading got wrong is left alone).
 */
function svgCut(input: Buffer, decoded: Size): Size | null {
  const own = svgNominalSize(input.subarray(0, 64 * 1024).toString("utf8"));
  if (!own) return null;
  const off = (a: number, b: number) => a - b === 1 || a - b === 0;
  if (own.width === decoded.width && own.height === decoded.height) return null;
  return off(decoded.width, own.width) && off(decoded.height, own.height) ? own : null;
}

/**
 * Decode the original: PDFs through PDFium, everything else through libvips (EXIF-rotated).
 * When the first step resizes (`c_limit`, `c_fill`, `c_fit`, `c_scale`), libvips does it while
 * decoding, so a big original is never held whole: shrink-on-load for JPEG and WebP, and a
 * streamed decode-and-resize for PNG, which has no shrink-on-load. A 16000 × 9000 Core logo PNG
 * held whole is 576 MB of RGBA; `c_fit` first used to hold it (820 MB peak, Nov 15, 2026).
 */
async function decode(input: Buffer, mime: string, job: ImageJob): Promise<Decoded> {
  if (isPdfMime(mime)) {
    const page = await renderPdfPage(input, job.page ?? 1, job.dpi ?? PDF_DEFAULT_DPI);
    const pixels = await toPixels(sharp(page.data, { raw: { width: page.width, height: page.height, channels: 4 } }));
    return { pixels, source: { width: pixels.width, height: pixels.height }, firstStepDone: false };
  }
  const image = sharp(input, {
    limitInputPixels: ENGINE_MAX_PIXELS,
    failOn: "error",
    // First frame of a GIF or a multi-page TIFF, like Cloudinary without `pg_`.
    page: job.page ? job.page - 1 : 0,
  })
    .rotate()
    // CMYK, greyscale, and ICC-tagged originals (Adobe RGB, Display P3, a printer's CMYK
    // profile) are converted to sRGB through their embedded profile (libvips' CMYK profile when
    // a CMYK file has none). Output is untagged sRGB, as with Cloudinary's cs_srgb.
    .toColourspace("srgb");
  if (mime.toLowerCase() === "image/svg+xml") {
    const meta = await sharp(input, { limitInputPixels: ENGINE_MAX_PIXELS, failOn: "error" }).metadata();
    const cut = svgCut(input, { width: meta.width ?? 0, height: meta.height ?? 0 });
    if (cut) {
      // Cut to Cloudinary's whole-pixel picture before any step, as pixels: a cut left in this
      // pipeline would be replaced by a crop step's own extract (Sharp keeps one before resize).
      const pixels = await toPixels(image.extract({ left: 0, top: 0, width: cut.width, height: cut.height }));
      return { pixels, source: cut, firstStepDone: false };
    }
  }
  const first = job.steps[0];
  if (first && (first.op === "limit" || first.op === "fill" || first.op === "fit" || first.op === "scale")) {
    const meta = await sharp(input, { limitInputPixels: ENGINE_MAX_PIXELS, failOn: "error" }).metadata();
    const turned = (meta.orientation ?? 1) >= 5;
    const source = { width: (turned ? meta.height : meta.width) ?? 0, height: (turned ? meta.width : meta.height) ?? 0 };
    if (source.width > 0 && source.height > 0) {
      const plan = planGeometry(first, source, 1, { vector: mime.toLowerCase() === "image/svg+xml" });
      if (plan.kind === "resize" || plan.kind === "cover") {
        return { pixels: await toPixels(await applyPlan(image, plan, source)), source, firstStepDone: true };
      }
    }
  }
  const pixels = await toPixels(image);
  return { pixels, source: { width: pixels.width, height: pixels.height }, firstStepDone: false };
}

/**
 * The subject of `image` (`size` pixels) for a crop of `region`: the centroid of edge energy on a
 * small grey copy, on white (lib/image-geometry.ts edgeCentroid), scaled back. Null when nothing
 * is cut. The copy is made first because with shrink-on-load in the same pipeline libvips works
 * in the shrunk decoder's pixels, not the output's. Clear areas (a PDF page, a logo's background)
 * are put on white so dark text and marks count.
 */
async function subjectPoint(image: Sharp, size: Size, region: Size): Promise<{ x: number; y: number } | null> {
  if (region.width >= size.width && region.height >= size.height) return null;
  const shrink = Math.min(1, FOCUS_EDGE / Math.max(size.width, size.height));
  const thumb = {
    width: Math.max(3, Math.round(size.width * shrink)),
    height: Math.max(3, Math.round(size.height * shrink)),
  };
  const { data, info } = await image
    .clone()
    .resize(thumb.width, thumb.height, { fit: "fill" })
    .flatten({ background: "#ffffff" })
    .raw()
    .toBuffer({ resolveWithObject: true });
  const grey = new Uint8Array(info.width * info.height);
  const channels = info.channels;
  for (let i = 0; i < grey.length; i++) {
    const at = i * channels;
    grey[i] = channels >= 3 ? Math.round(0.299 * data[at] + 0.587 * data[at + 1] + 0.114 * data[at + 2]) : data[at];
  }
  const found = edgeCentroid(grey, info.width, info.height);
  if (!found) return null;
  return { x: found.x * (size.width / info.width), y: found.y * (size.height / info.height) };
}

/**
 * Resampling filter for every resize. With `e_trim` cut as Cloudinary cuts it (lib/image-trim.ts),
 * Lanczos 3 gives the most trimmed logo sizes that match Cloudinary's: 96 of 104 brand print,
 * email, and measure chains on 8000 px logos (Mitchell 82; October 2026, demo cloud). Its faint
 * ringing rows are below the trim's fuzz, so they no longer move the edge.
 */
export const RESIZE_KERNEL = "lanczos3";

async function applyPlan(image: Sharp, plan: GeometryPlan, size: Size): Promise<Sharp> {
  switch (plan.kind) {
    case "resize":
      return image.resize(plan.out.width, plan.out.height, { fit: "fill", kernel: RESIZE_KERNEL });
    case "cover": {
      // Cut the region (where the subject is, for g_auto), then scale it to the box.
      const focus = plan.gravity === "auto" ? await subjectPoint(image, size, plan.region) : null;
      const at = coverOffsets(size, plan.region, plan.gravity, focus);
      let out = image;
      if (plan.region.width < size.width || plan.region.height < size.height) {
        out = out.extract({ left: at.left, top: at.top, width: plan.region.width, height: plan.region.height });
      }
      if (plan.out.width !== plan.region.width || plan.out.height !== plan.region.height) {
        out = out.resize(plan.out.width, plan.out.height, { fit: "fill", kernel: RESIZE_KERNEL });
      }
      return out;
    }
    case "pad": {
      const left = Math.floor((plan.out.width - plan.inner.width) / 2);
      const top = Math.floor((plan.out.height - plan.inner.height) / 2);
      const resized =
        plan.inner.width === size.width && plan.inner.height === size.height
          ? image
          : image.resize(plan.inner.width, plan.inner.height, { fit: "fill", kernel: RESIZE_KERNEL });
      // Cloudinary lays the whole picture on the pad colour, not only the margins: a see-through
      // logo padded `b_white` comes out solid white behind the mark (measured Nov 16, 2026, also
      // with no margin to add). The engine kept the logo's clear areas, which looked the same on
      // white but not on a dark page (v7 parity: about 8,600 `transparency` failures).
      const inner = resized.flatten({ background: plan.background });
      return inner.extend({
        left,
        top,
        right: plan.out.width - plan.inner.width - left,
        bottom: plan.out.height - plan.inner.height - top,
        background: plan.background,
      });
    }
    case "extract":
      return image.extract({ left: plan.left, top: plan.top, width: plan.out.width, height: plan.out.height });
    default:
      return image;
  }
}

/**
 * `e_trim` at Cloudinary's default 10 % (lib/image-trim.ts). libvips' trim median-filters first
 * and adds the colour of near-clear pixels to the box, which cut logos a pixel off Cloudinary's.
 */
async function trim(pixels: Pixels): Promise<Pixels> {
  const box = trimBox(pixels.data, pixels.width, pixels.height);
  // Nothing differs from the corners (a flat image): keep it as it is, like Cloudinary.
  if (!box || (box.width === pixels.width && box.height === pixels.height)) return pixels;
  return toPixels(rawInput(pixels).extract(box));
}

function colorize(pixels: Pixels, level: number, hex: string): Pixels {
  const r = parseInt(hex.slice(0, 2), 16);
  const g = parseInt(hex.slice(2, 4), 16);
  const b = parseInt(hex.slice(4, 6), 16);
  const amount = level / 100;
  const keep = 1 - amount;
  const data = Buffer.from(pixels.data);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = Math.round(data[i] * keep + r * amount);
    data[i + 1] = Math.round(data[i + 1] * keep + g * amount);
    data[i + 2] = Math.round(data[i + 2] * keep + b * amount);
  }
  return { ...pixels, data };
}

/**
 * One placed text layer, as Cloudinary lays an overlay: at its gravity and offset, and when it
 * reaches past the picture the picture grows to hold it, the new area clear (lib/image-text-layout.ts).
 */
async function placeTextLayer(pixels: Pixels, layer: Extract<TransformStep, { op: "text" }>): Promise<Pixels> {
  const picture = renderTextLayer(layer);
  const at = placeLayer(pixels, picture, layer.gravity, layer.x, layer.y);
  const grow = layerGrowth(pixels, picture, at);
  let base = pixels;
  if (grow.left > 0 || grow.top > 0 || grow.right > 0 || grow.bottom > 0) {
    if ((pixels.width + grow.left + grow.right) * (pixels.height + grow.top + grow.bottom) > ENGINE_MAX_PIXELS) {
      throw new EngineError("This mark would make the picture too big.");
    }
    base = await toPixels(rawInput(pixels).extend({ ...grow, background: { r: 0, g: 0, b: 0, alpha: 0 } }));
  }
  return toPixels(
    rawInput(base).composite([{ input: picture.png, left: at.left + grow.left, top: at.top + grow.top, blend: "over" }]),
  );
}

async function step(pixels: Pixels, current: TransformStep, cropScale: number, vector = false): Promise<Pixels> {
  if (current.op === "trim") return trim(pixels);
  if (current.op === "colorize") return colorize(pixels, current.level, current.hex);
  if (current.op === "text" && !current.tiled) return placeTextLayer(pixels, current);
  if (current.op === "text" || current.op === "logo-tile") {
    const mark = await renderTiledMark(pixels.width, pixels.height, current, ENGINE_MAX_PIXELS);
    const { grow } = mark;
    if (!mark.png) throw new EngineError("This mark would make the picture too big.");
    let base = pixels;
    if (grow.left > 0 || grow.top > 0 || grow.right > 0 || grow.bottom > 0) {
      base = await toPixels(rawInput(pixels).extend({ ...grow, background: { r: 0, g: 0, b: 0, alpha: 0 } }));
    }
    return toPixels(rawInput(base).composite([{ input: mark.png, blend: "over" }]));
  }
  const plan = planGeometry(current, pixels, cropScale, { vector });
  if (plan.kind === "none") return pixels;
  return toPixels(await applyPlan(rawInput(pixels), plan, pixels));
}

/**
 * mozjpeg makes JPEGs about a fifth smaller than libjpeg-turbo but costs about 50 ms per
 * megapixel (6× slower). Up to this size that is a second or two, made once and then kept in
 * R2, well inside the route's time limit; bigger pictures (rare: print sizes of huge originals)
 * use libjpeg-turbo with optimised Huffman tables.
 */
export const MOZJPEG_MAX_PIXELS = 36_000_000;

export function mozjpegFor(width: number, height: number): boolean {
  return width * height <= MOZJPEG_MAX_PIXELS;
}

/** True when every pixel is fully opaque. */
export function isOpaque(pixels: Pixels): boolean {
  const data = pixels.data;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) return false;
  }
  return true;
}

/** Sharp settings for one PNG candidate (lib/png-encoding.ts). */
function pngOptions(candidate: PngCandidate): PngOptions {
  switch (candidate.kind) {
    case "png8":
      return { palette: true, colours: 256, effort: 7 };
    case "palette-exact":
      return { palette: true, colours: candidate.colours, dither: 0, quality: 100, effort: 10, compressionLevel: 9, adaptiveFiltering: false };
    case "quantised":
      return { palette: true, colours: 256, dither: 0, quality: 100, effort: 10, compressionLevel: 9, adaptiveFiltering: false };
    case "truecolour":
      return { compressionLevel: 9, adaptiveFiltering: true };
    case "truecolour-flat":
      return { compressionLevel: 9, adaptiveFiltering: false };
  }
}

/** The base pipeline for an output: density, and no alpha channel when nothing is see-through. */
function outputBase(pixels: Pixels, job: ImageJob, opaque: boolean): Sharp {
  let image = rawInput(pixels);
  if (job.dpi) image = image.withDensity(job.dpi);
  // Every step works on RGBA. A picture with nothing see-through is written without an alpha
  // channel, as Cloudinary does: smaller files, and an opaque PNG is not reported as transparent.
  // `fl_png32` asks for RGBA explicitly and keeps it.
  if (job.format !== "jpg" && !job.rgba && opaque) image = image.removeAlpha();
  return image;
}

/** Decoded RGBA of a PNG we just wrote, to check a palette candidate against the pixels it came from. */
async function decodedRgba(bytes: Buffer): Promise<Buffer> {
  return sharp(bytes).ensureAlpha().raw({ depth: "uchar" }).toBuffer();
}

/**
 * Write a PNG: every candidate lib/png-encoding.ts allows for this picture, keeping the smallest
 * one that passes (an exact palette must reproduce every pixel; a quantised one must be visually
 * lossless). Full colour always passes.
 */
async function encodePng(pixels: Pixels, job: ImageJob, opaque: boolean): Promise<{ data: Buffer; width: number; height: number }> {
  const candidates = pngCandidates({
    uniqueColours: job.palette || job.rgba ? null : countColours(pixels.data),
    quality: job.quality,
    palette: job.palette,
    rgba: job.rgba === true,
    pixels: pixels.width * pixels.height,
  });
  const results: { bytes: Buffer; passed: boolean }[] = [];
  for (const candidate of candidates) {
    const bytes = await outputBase(pixels, job, opaque).png(pngOptions(candidate)).toBuffer();
    let passed = true;
    if (candidate.kind === "palette-exact" || candidate.kind === "quantised") {
      // Only worth checking when it is smaller than what we already have.
      const best = smallestPassing(results);
      if (best && bytes.length >= best.bytes.length) continue;
      const error = pixelError(pixels.data, await decodedRgba(bytes));
      passed = candidate.kind === "palette-exact" ? error.max === 0 : visuallyLossless(error);
    }
    results.push({ bytes, passed });
  }
  const chosen = smallestPassing(results) as { bytes: Buffer };
  return { data: chosen.bytes, width: pixels.width, height: pixels.height };
}

/** The encoder for a non-PNG output. */
function lossyEncoder(image: Sharp, job: ImageJob, size: Size): Sharp {
  const quality = job.quality ?? DEFAULT_QUALITY[job.format];
  switch (job.format) {
    case "jpg":
      // JPEG has no transparency; Cloudinary puts see-through areas on white.
      return image.flatten({ background: "#ffffff" }).jpeg({ quality, mozjpeg: mozjpegFor(size.width, size.height), optimiseCoding: true });
    case "webp":
      return image.webp({ quality, effort: 4 });
    case "avif":
      return image.avif({ quality, effort: 4 });
    default:
      return image.gif();
  }
}

async function encode(pixels: Pixels, job: ImageJob): Promise<{ data: Buffer; width: number; height: number }> {
  const opaque = isOpaque(pixels);
  if (job.format === "png") return encodePng(pixels, job, opaque);
  const { data, info } = await lossyEncoder(outputBase(pixels, job, opaque), job, pixels).toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * Source pixels above which a job with no steps at all (a full-size re-encode, such as the
 * `fl_png8,f_png` copy Core recolours a mono PNG from) is written straight from the decoder to
 * the encoder, never copied into an RGBA buffer here. The 16000 × 9000 Core facility logos
 * (144 MP) peaked at 1.48 GB that way, too close to a 2 GB function with other work in it; the
 * parity lanes that checked them were killed (run ed650a52, 13 files given up). A PNG then gets
 * only the candidate it asks for (`fl_png8` an 8-bit palette, otherwise full colour): no exact
 * palette or quantised search, which needs the whole picture. Same pixels, maybe a bigger file.
 */
export const STREAM_MIN_PIXELS = 40_000_000;

async function encodeStreamed(input: Buffer, job: ImageJob): Promise<{ data: Buffer; width: number; height: number }> {
  const open = () =>
    sharp(input, { limitInputPixels: ENGINE_MAX_PIXELS, failOn: "error", page: job.page ? job.page - 1 : 0 }).rotate().toColourspace("srgb");
  const source = sharp(input, { limitInputPixels: ENGINE_MAX_PIXELS, failOn: "error", page: job.page ? job.page - 1 : 0 });
  const [stats, meta] = await Promise.all([source.clone().stats(), source.clone().metadata()]);
  let image = open();
  if (job.dpi) image = image.withDensity(job.dpi);
  // As outputBase: nothing see-through means no alpha channel, unless `fl_png32` asks for RGBA.
  image = job.format !== "jpg" && !job.rgba && stats.isOpaque ? image.removeAlpha() : image.ensureAlpha();
  const encoder =
    job.format === "png"
      ? image.png(pngOptions(job.palette ? { kind: "png8" } : { kind: "truecolour" }))
      : lossyEncoder(image, job, { width: meta.width ?? 0, height: meta.height ?? 0 });
  const { data, info } = await encoder.toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

/**
 * Source pixels above which a full-size 8-bit palette copy (`fl_png8`, no steps) is refused when
 * the original cannot be read row by row (lib/png-stream.ts): libvips' palette writer holds the
 * whole picture, about 7 bytes a pixel, so 100 MP is already about 700 MB. Refusing with a plain
 * error lets the caller fall back (Cloudinary while it is there) instead of the function running
 * out of memory and answering nothing.
 */
export const PALETTE_FULL_MAX_PIXELS = 100_000_000;

/** A full-size palette PNG copy that is written row by row (lib/png-stream.ts). */
function streamsPalette(job: ImageJob, mime: string, header: PngHeader | null): header is PngHeader {
  return (
    job.steps.length === 0 &&
    job.format === "png" &&
    job.palette === true &&
    !job.dpi &&
    mime.toLowerCase() === "image/png" &&
    header !== null &&
    rowStreamable(header) &&
    // The same ceiling every other path gets from Sharp's limitInputPixels.
    header.width * header.height <= ENGINE_MAX_PIXELS
  );
}

/**
 * The palette for a picture with these colours: every colour when there are 256 or fewer (most
 * used first; the copy then has exactly the original's pixels), else libimagequant's 256 (the
 * quantiser libvips' `fl_png8` uses) picked from a weighted sample of the colours, so the full
 * picture is never held. Above 256 colours pixels are mapped to the nearest entry without
 * dithering, so they can differ slightly from libvips' dithered copy of a smaller picture.
 */
async function paletteFor(counts: Map<number, number>): Promise<Palette> {
  if (counts.size <= 256) {
    const entries = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
    const colours = new Uint8Array(entries.length * 4);
    entries.forEach(([colour], index) => {
      colours[index * 4] = (colour >>> 24) & 255;
      colours[index * 4 + 1] = (colour >>> 16) & 255;
      colours[index * 4 + 2] = (colour >>> 8) & 255;
      colours[index * 4 + 3] = colour & 255;
    });
    return { colours, size: entries.length };
  }
  const sample = weightedSample(counts);
  const png = await sharp(sample.data, { raw: { width: sample.width, height: sample.height, channels: 4 } })
    .png(pngOptions({ kind: "png8" }))
    .toBuffer();
  const palette = readPalette(png);
  if (!palette) throw new EngineError("This file could not be read.");
  // A fully clear entry keeps no colour (the quantiser may leave one), so clear pixels stay 0,0,0,0.
  for (let i = 0; i < palette.size; i++) {
    if (palette.colours[i * 4 + 3] === 0) palette.colours.fill(0, i * 4, i * 4 + 3);
  }
  return palette;
}

/** `fl_png8,f_png` at full size, a row at a time: a few megabytes whatever the picture's size. */
async function encodePaletteRows(header: PngHeader): Promise<{ data: Buffer; width: number; height: number }> {
  const palette = await paletteFor(await colourCounts(header));
  return { data: await writePalettePng(header, palette), width: header.width, height: header.height };
}

/**
 * Run `job` on `input` (the original's bytes). `reference` is the size of Cloudinary's copy
 * when it differs from the original (big photos): a first `c_crop` picked on that copy is
 * scaled to the original.
 */
export function runImageJob(
  input: Buffer,
  mime: string,
  job: ImageJob,
  options: { reference?: Size | null } = {},
): Promise<EngineResult> {
  const header = job.palette && job.steps.length === 0 && mime.toLowerCase() === "image/png" ? readPngHeader(input) : null;
  if (streamsPalette(job, mime, header) && header.width * header.height > STREAM_MIN_PIXELS) {
    // Holds two rows and at most PALETTE_STREAM_MAX_COLOURS colours, so it does not take the
    // instance's pixel budget. A picture with more colours (a photo) goes the libvips way below.
    return slot(1, async () => {
      try {
        const out = await encodePaletteRows(header);
        return { bytes: out.data, contentType: contentTypeForFormat(job.format), format: job.format, width: out.width, height: out.height };
      } catch (error) {
        if (error instanceof TooManyColours) return null;
        if (error instanceof EngineError) throw error;
        throw new EngineError("This file could not be read.");
      }
    }).then((made) => made ?? runSlotted(input, mime, job, options));
  }
  return runSlotted(input, mime, job, options);
}

/** The job through libvips (or PDFium), admitted by its source pixels. */
function runSlotted(input: Buffer, mime: string, job: ImageJob, options: { reference?: Size | null }): Promise<EngineResult> {
  return jobWeight(input, mime).then((weight) => slot(weight, async () => {
    if (job.palette && job.steps.length === 0 && weight > PALETTE_FULL_MAX_PIXELS) {
      throw new EngineError("This picture is too big for a full-size 8-bit copy.");
    }
    if (job.steps.length === 0 && !isPdfMime(mime) && weight > STREAM_MIN_PIXELS) {
      let out: { data: Buffer; width: number; height: number };
      try {
        out = await encodeStreamed(input, job);
      } catch {
        throw new EngineError("This file could not be read.");
      }
      return { bytes: out.data, contentType: contentTypeForFormat(job.format), format: job.format, width: out.width, height: out.height };
    }
    let decoded: Decoded;
    try {
      decoded = await decode(input, mime, job);
    } catch (error) {
      const missingPage = error instanceof Error && /page does not exist/.test(error.message);
      throw new EngineError(missingPage ? "That PDF page does not exist." : "This file could not be read.");
    }
    let pixels = decoded.pixels;
    const steps = decoded.firstStepDone ? job.steps.slice(1) : job.steps;
    const reference = options.reference;
    const cropScale =
      reference && reference.width > 0 && reference.width !== decoded.source.width
        ? decoded.source.width / reference.width
        : 1;
    // An SVG is still a vector to Cloudinary until a step draws on it (see GEOMETRY_OPS).
    let vector = mime.toLowerCase() === "image/svg+xml";
    for (let index = 0; index < steps.length; index++) {
      // Only a crop that comes first is in the source's pixels (lib/download-crop.ts puts it there).
      const sourcePixels = !decoded.firstStepDone && index === 0;
      if (!GEOMETRY_OPS.has(steps[index].op)) vector = false;
      pixels = await step(pixels, steps[index], sourcePixels ? cropScale : 1, vector);
    }
    const out = await encode(pixels, job);
    return {
      bytes: out.data,
      contentType: contentTypeForFormat(job.format),
      format: job.format,
      width: out.width,
      height: out.height,
    };
  }));
}
