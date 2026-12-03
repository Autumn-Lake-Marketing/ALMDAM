/**
 * Cloudinary delivery chains as plain data, for the in-house image engine (lib/image-engine.ts).
 *
 * The app keeps one transform language: the Cloudinary chain that `buildDownloadUrl`,
 * `derivativeUrl`, the watermark builders, Core, and brand templates already produce. With the
 * R2 engine on, the same chain is parsed here and run by Sharp, so both backends get identical
 * parameters. A chain with any token this parser does not know returns null and that file stays
 * on Cloudinary. Pure: no I/O.
 */

import { createHash } from "node:crypto";

/**
 * Bump when the engine's output changes, so cached derivatives are made again.
 * 2: PDFs on a clear background, no alpha channel on opaque output, mozjpeg up to 36 MP.
 * 3: Cloudinary's truncating sizes, rule-of-thirds `g_auto`, text layers drawn one per `l_text`
 *    in an Arial-metric bold face, smaller PNGs (filters, exact palettes, q_auto quantising).
 * 4: Cloudinary's measured rounding (nearest, halves up; the `g_auto` region down), text layers
 *    cut to the ink and growing the picture when they reach past it, turned-then-outlined tiles,
 *    `g_auto` on the centroid of edge energy, `e_trim` at 10 %, `f_auto` winning over a later `f_`.
 * 5: Mitchell resampling (Cloudinary's edges; no Lanczos ringing that moved `e_trim` a pixel), the
 *    tiled tree laid out as Cloudinary tiles an image overlay (turned box, from the top-left,
 *    `x_`/`y_` ignored).
 * 6: Lanczos 3 again, `e_trim` as ImageMagick's fuzz match (alpha-weighted colour, three corners),
 *    and the `g_auto` region sized as Cloudinary sizes it (lib/image-geometry.ts autoRegion).
 * 7: the protected mark tiled on Cloudinary's grid (Nov 15, 2026): the 46 and 34 px "Autumn Lake"
 *    layers at Cloudinary's measured boxes, the tree tile's width cut to a whole pixel; full-size
 *    jobs on huge originals streamed from the decoder (same pixels).
 * 8: Nov 16, 2026: a tiled layer bigger than the picture grows it (small PDF pages, wide short
 *    logos), PDF pages at the rounded pixel size (not the floored point size), SVGs cut to their
 *    whole-pixel size and cropped as vectors, `c_pad` laying the whole picture on its colour, and
 *    full-size `fl_png8` copies of big PNGs written row by row (same pixels for ≤ 256 colours).
 * 9: Nov 17, 2026: a tiled layer's first tile is placed as Cloudinary places it (whole-pixel
 *    centres, moved by the layer's `x_` / `y_`), and the picture grows wherever that tile reaches
 *    past it, even when the tile is smaller than the picture (the tagline's tiled share mark is
 *    262 px tall, its restricted mark has the picture 27 px down, wide banners grow a little).
 */
export const ENGINE_VERSION = 9;

export type OutputFormat = "jpg" | "png" | "webp" | "avif" | "gif";

export type MarkGravity = "ne" | "nw" | "se" | "sw" | "center";

export type TransformStep =
  /** `c_limit`: shrink to fit inside, never enlarge. */
  | { op: "limit"; width?: number; height?: number }
  /** `c_fit`: fit inside, may enlarge. */
  | { op: "fit"; width?: number; height?: number }
  /** `c_scale`: exact size; one side alone keeps the aspect ratio. */
  | { op: "scale"; width?: number; height?: number }
  /** `c_fill` (may enlarge) and `c_lfill` (never enlarges). `g_auto` uses Sharp's attention strategy. */
  | { op: "fill"; width?: number; height?: number; aspect?: string; gravity: "auto" | "center"; enlarge: boolean }
  /** `c_pad`: fit inside (may enlarge), then pad to the box with a solid colour. */
  | { op: "pad"; width?: number; height?: number; aspect?: string; background: string }
  /** `c_crop,x_,y_,w_,h_`: a source-pixel rectangle. */
  | { op: "crop"; x: number; y: number; width: number; height: number }
  /** `e_trim`: cut the border that matches the top-left colour (or transparency). */
  | { op: "trim" }
  /** `e_colorize:<level>,co_rgb:<hex>`: blend every pixel toward one colour; alpha stays. */
  | { op: "colorize"; level: number; hex: string }
  /**
   * One `l_text` layer, as Cloudinary draws it: the text is made into its own picture (a line box
   * of the font's ascent plus descent, the advance width wide, grown by the outline on every
   * side), then laid over the picture at its gravity and offset, or tilted and tiled.
   */
  | {
      op: "text";
      text: string;
      /** Font size in pixels of the picture (Cloudinary's `Arial_36`). */
      size: number;
      bold: boolean;
      /** `co_rgb`, without `#`. Text and outline colour; Cloudinary's default is black. */
      color: string;
      /** `e_outline:outer:<px>`: outline width outside the letters, 0 for none. */
      outline: number;
      opacity: number;
      gravity: MarkGravity;
      x: number;
      y: number;
      /** `a_`: degrees, positive turns clockwise. */
      angle: number;
      tiled: boolean;
    }
  /**
   * The tilted, tiled tree (restricted and expired previews, tiled share marks). `color`: the tree
   * recoloured by `e_colorize:100,co_rgb:<hex>` (absent for white, the tree file's own colour).
   */
  | { op: "logo-tile"; x: number; y: number; widthPercent: number; opacity: number; angle: number; color?: string };

export type ImageJob = {
  /** PDF page (1-based). Null means page 1 for a PDF and nothing for an image. */
  page: number | null;
  steps: TransformStep[];
  format: OutputFormat;
  /** Null uses the format's default. */
  quality: number | null;
  /** `fl_png8`: 8-bit palette PNG. */
  palette: boolean;
  /** `fl_png32`: 8-bit RGBA PNG, alpha kept even when every pixel is opaque. */
  rgba?: boolean;
  /** `dn_`: density written to the file. */
  dpi: number | null;
};

/** Largest original the function reads. Bigger files stay on Cloudinary (or show no preview). */
export const DERIVED_SOURCE_MAX_BYTES = 150 * 1024 * 1024;
/** Sharp refuses inputs above this so one file cannot exhaust the function's memory. */
export const ENGINE_MAX_PIXELS = 200_000_000;
/** Longest edge the engine will write. Matches the largest size a preset may ask for. */
export const ENGINE_MAX_EDGE = 10_000;

/** What the engine implements, in the words the PR and Settings use. */
export const ENGINE_CAPABILITIES = [
  "Shrink to fit, never enlarge (c_limit)",
  "Fit inside, may enlarge (c_fit)",
  "Scale to a width or height (c_scale)",
  "Crop to fill a box or an aspect ratio (c_fill, c_lfill; g_auto uses content-aware attention)",
  "Pad to a box or an aspect ratio on a colour (c_pad, b_white, b_rgb)",
  "Crop a source rectangle (c_crop with x, y, w, h)",
  "Format: JPEG, PNG, WebP, AVIF, GIF (f_auto is WebP)",
  "Quality (q_<n>, q_auto, q_auto:low|eco|good|best)",
  "Trim the border (e_trim)",
  "Recolour (e_colorize with co_rgb)",
  "8-bit palette PNG (fl_png8) and 8-bit RGBA PNG (fl_png32)",
  "Print density (dn_<dpi>)",
  "sRGB output (cs_srgb; always on)",
  "PDF page to picture (pg_<n>; page 1 by default)",
  "Text layers (l_text with co_rgb, e_outline:outer, o_, g_, x_, y_, a_, fl_tiled): corner, full cover, and centred preview marks",
  "Tiled, tilted logo mark (l_<tree>,fl_tiled)",
  "Named transforms t_almdam_grid and t_almdam_detail",
] as const;

/** Mirrors NAMED_TRANSFORM_DEFS in lib/cloudinary.ts (kept here so this file has no imports). */
const NAMED: Record<string, string> = {
  t_almdam_grid: "c_fill,w_400,h_300,f_auto,q_auto:good",
  t_almdam_detail: "c_limit,w_1600,f_auto,q_auto:good",
};

const TOKEN_RE =
  /^(?:c_(?:limit|fill|lfill|pad|fit|scale|crop)|w_\d{1,5}|h_\d{1,5}|x_\d{1,5}|y_\d{1,5}|g_(?:auto|center|centre)|ar_\d{1,5}:\d{1,5}|b_(?:white|black)|b_rgb:[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?|f_(?:auto|jpg|jpeg|png|webp|avif|gif)|q_auto(?::(?:low|eco|good|best))?|q_\d{1,3}|e_trim|e_colorize:\d{1,3}|co_rgb:[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?|fl_png8|fl_png32|cs_srgb|dn_\d{2,4}|pg_\d{1,3})$/;

export function contentTypeForFormat(format: OutputFormat): string {
  if (format === "jpg") return "image/jpeg";
  if (format === "png") return "image/png";
  if (format === "webp") return "image/webp";
  if (format === "gif") return "image/gif";
  return "image/avif";
}

function mimeBase(mime: string): string {
  return mime.toLowerCase().split(";")[0]?.trim() ?? "";
}

/** Images and PDFs can use the engine. Videos are not drawn from their bytes: their pictures come from the poster frame in R2 (lib/video-media-server.ts). */
export function engineMime(mime: string): boolean {
  const lower = mimeBase(mime);
  if (lower === "application/pdf") return true;
  if (!lower.startsWith("image/")) return false;
  // Sharp's prebuilt libvips has no HEIC (HEVC) or BMP decoder; Cloudinary keeps those.
  return !["image/heic", "image/heif", "image/bmp", "image/x-ms-bmp", "image/vnd.adobe.photoshop"].includes(lower);
}

export function isPdfMime(mime: string): boolean {
  return mimeBase(mime) === "application/pdf";
}

/** Output format when the chain has no `f_`: the URL's extension, as Cloudinary does. */
export function formatFromExtension(ext: string | null | undefined, mime: string): OutputFormat {
  const lower = (ext ?? "").toLowerCase();
  if (lower === "jpg" || lower === "jpeg") return "jpg";
  if (lower === "png") return "png";
  if (lower === "webp") return "webp";
  if (lower === "avif") return "avif";
  if (lower === "gif") return "gif";
  // A browser cannot show TIFF, HEIC, PDF, or SVG. Cloudinary would send that format back;
  // the engine sends a picture the page can draw instead.
  const base = mimeBase(mime);
  if (base === "image/svg+xml" || base === "application/pdf" || base === "image/png" || base === "image/gif") return "png";
  if (base === "image/webp") return "webp";
  return "jpg";
}

export function qualityFromToken(token: string): number | null {
  if (token === "q_auto:low") return 55;
  if (token === "q_auto:eco") return 65;
  if (token === "q_auto" || token === "q_auto:good") return 80;
  if (token === "q_auto:best") return 90;
  const match = /^q_(\d{1,3})$/.exec(token);
  if (!match) return null;
  const value = Number(match[1]);
  if (value < 1 || value > 100) return null;
  return value;
}

function expandNamed(chain: string): string {
  return chain
    .split("/")
    .filter(Boolean)
    .map((part) => NAMED[part] ?? part)
    .join("/");
}

export type DeliveryParts = {
  cloudName: string;
  resourceType: "image" | "video" | "raw";
  /** Transform components, in order, `fl_attachment:` included. */
  chain: string;
  publicId: string;
  /** Lowercase extension on the delivery path, without the dot. */
  extension: string | null;
};

const DELIVERY_RE =
  /^https?:\/\/res\.cloudinary\.com\/([^/?#]+)\/(image|video|raw)\/upload\/(?:s--[A-Za-z0-9_-]{8,32}--\/)?([^?#]+)/i;

function isTransformPart(part: string): boolean {
  if (part.startsWith("l_") || part.startsWith("fl_attachment:") || NAMED[part]) return true;
  // Any component with a known Cloudinary prefix counts as a transform, even when this parser
  // cannot run it, so the public id is not mistaken for it.
  return part.split(",").every((token) => /^[a-z]{1,2}_/.test(token) || token.startsWith("e_") || token.startsWith("fl_"));
}

/**
 * Split a delivery URL into cloud, resource type, chain, public id, and extension. A version
 * (`v123`) ends the chain. Null when the URL is not a Cloudinary upload URL.
 */
export function parseDeliveryParts(url: string): DeliveryParts | null {
  const match = DELIVERY_RE.exec(url);
  if (!match) return null;
  const segments = match[3].split("/");
  const chain: string[] = [];
  let index = 0;
  for (; index < segments.length; index++) {
    const part = segments[index];
    if (!part) continue;
    if (/^v\d+$/.test(part)) {
      index++;
      break;
    }
    if (index === segments.length - 1 || !isTransformPart(part)) break;
    chain.push(part);
  }
  const rest = segments.slice(index).filter(Boolean);
  if (rest.length === 0) return null;
  let decoded: string;
  try {
    decoded = rest.map((segment) => decodeURIComponent(segment)).join("/");
  } catch {
    return null;
  }
  const extMatch = /\.([a-z0-9]{2,5})$/i.exec(decoded);
  return {
    cloudName: match[1],
    resourceType: match[2].toLowerCase() as DeliveryParts["resourceType"],
    chain: chain.join("/"),
    publicId: extMatch ? decoded.slice(0, extMatch.index) : decoded,
    extension: extMatch ? extMatch[1].toLowerCase() : null,
  };
}

/** `fl_attachment:<name>` in a chain, or null. */
export function attachmentNameOf(chain: string): string | null {
  for (const part of chain.split("/")) {
    const match = /^fl_attachment:([A-Za-z0-9_-]{1,120})$/.exec(part);
    if (match) return match[1];
  }
  return null;
}

/** No pixels change: an attachment name or sRGB only. The stored original is served as-is. */
export function isIdentityChain(chain: string): boolean {
  const parts = expandNamed(chain).split("/").filter(Boolean);
  return parts.every((part) => part.startsWith("fl_attachment:") || part === "cs_srgb");
}

/** True when the chain draws a mark (guest, restricted, or watermarked previews). */
export function chainHasMark(chain: string): boolean {
  return chain.split("/").some((part) => part.startsWith("l_"));
}

function hexOf(token: string | undefined): string | null {
  if (!token) return null;
  if (token === "b_white") return "ffffff";
  if (token === "b_black") return "000000";
  const match = /^(?:b_rgb|co_rgb):([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(token);
  if (!match) return null;
  const raw = match[1].toLowerCase();
  return raw.length === 3 ? raw.split("").map((c) => c + c).join("") : raw;
}

const GRAVITY_TOKENS: Record<string, MarkGravity> = {
  g_north_east: "ne",
  g_north_west: "nw",
  g_south_east: "se",
  g_south_west: "sw",
  g_center: "center",
  g_centre: "center",
};

function numberToken(tokens: string[], prefix: string, pattern = /^-?\d{1,5}$/): number | null {
  const token = tokens.find((item) => item.startsWith(prefix));
  if (!token) return null;
  const raw = token.slice(prefix.length);
  if (!pattern.test(raw)) return null;
  return Number(raw);
}

const TEXT_TOKEN_RE = /^(?:co_rgb:(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})|e_outline:outer:\d{1,2}(?::0)?|o_\d{1,3}|g_[a-z_]+|x_-?\d{1,5}|y_-?\d{1,5}|a_-?\d{1,3}|fl_tiled)$/;

/** One `l_text` component as a text step, or null when it has anything the engine does not draw. */
function parseTextLayer(tokens: string[], opacity: number): Extract<TransformStep, { op: "text" }> | null {
  const match = /^l_text:([A-Za-z]+)_(\d{1,3})(_bold)?:([^,]+)$/.exec(tokens[0]);
  if (!match) return null;
  if (tokens.slice(1).some((token) => !TEXT_TOKEN_RE.test(token))) return null;
  let text: string;
  try {
    text = decodeURIComponent(match[4]);
  } catch {
    return null;
  }
  text = text.replace(/\s+/g, " ").trim();
  if (!text || text.length > 80) return null;
  const size = Number(match[2]);
  if (size < 8 || size > 200) return null;
  const gravityToken = tokens.find((token) => token.startsWith("g_"));
  const gravity = gravityToken ? GRAVITY_TOKENS[gravityToken] : "center";
  if (!gravity) return null;
  const outlineToken = tokens.find((token) => token.startsWith("e_outline"));
  const outline = outlineToken ? Number(outlineToken.split(":")[2]) : 0;
  if (outline > 40) return null;
  const angle = numberToken(tokens, "a_", /^-?\d{1,3}$/) ?? 0;
  if (Math.abs(angle) > 360) return null;
  return {
    op: "text",
    text,
    size,
    bold: Boolean(match[3]),
    color: hexOf(tokens.find((token) => token.startsWith("co_rgb:"))) ?? "000000",
    outline,
    opacity,
    gravity,
    x: numberToken(tokens, "x_") ?? 0,
    y: numberToken(tokens, "y_") ?? 0,
    angle,
    tiled: tokens.includes("fl_tiled"),
  };
}

/**
 * One overlay component. Each `l_text` is its own step (the readable marks are a light outlined
 * copy under the dark text, drawn in that order, as Cloudinary does). The tiled tree is the only
 * image overlay the app draws.
 */
function parseOverlay(part: string, steps: TransformStep[]): boolean {
  const tokens = part.split(",");
  const opacity = numberToken(tokens, "o_", /^\d{1,3}$/) ?? 100;
  if (opacity < 1 || opacity > 100) return false;
  if (part.startsWith("l_text:")) {
    const step = parseTextLayer(tokens, opacity);
    if (!step) return false;
    steps.push(step);
    return true;
  }
  // `l_<public id with colons>,...,fl_tiled`: the tiled tree.
  if (!tokens.includes("fl_tiled") || !tokens.includes("fl_relative")) return false;
  const width = tokens.find((token) => /^w_0\.\d{1,2}$/.test(token));
  if (!width) return false;
  const x = numberToken(tokens, "x_") ?? 0;
  const y = numberToken(tokens, "y_") ?? 0;
  const angle = numberToken(tokens, "a_") ?? 0;
  // `e_colorize:100,co_rgb:<hex>` paints the whole tree one colour (the grey mark, item 9). Any
  // other strength would blend, which the engine does not draw: that chain stays on Cloudinary.
  const colorize = tokens.find((token) => token.startsWith("e_colorize"));
  const tint = hexOf(tokens.find((token) => token.startsWith("co_rgb:")));
  if (colorize && colorize !== "e_colorize:100") return false;
  const color = colorize && tint && tint.toLowerCase() !== "ffffff" ? tint.toLowerCase() : null;
  steps.push({
    op: "logo-tile",
    x,
    y,
    widthPercent: Math.round(Number(width.slice(2)) * 100),
    opacity,
    angle,
    ...(color ? { color } : {}),
  });
  return true;
}

function dimension(tokens: string[], prefix: "w_" | "h_" | "x_" | "y_"): number | null {
  const value = numberToken(tokens, prefix, /^\d{1,5}$/);
  if (value == null) return null;
  if (value > ENGINE_MAX_EDGE * 3) return null;
  return value;
}

function pushResize(steps: TransformStep[], mode: string, tokens: string[]): boolean {
  const width = dimension(tokens, "w_");
  const height = dimension(tokens, "h_");
  // A size that is there but out of range is refused, never ignored.
  if (width == null && tokens.some((token) => token.startsWith("w_"))) return false;
  if (height == null && tokens.some((token) => token.startsWith("h_"))) return false;
  if ((width != null && width < 1) || (height != null && height < 1)) return false;
  if ((width ?? 0) > ENGINE_MAX_EDGE || (height ?? 0) > ENGINE_MAX_EDGE) return false;
  const aspectToken = tokens.find((token) => token.startsWith("ar_"));
  const aspect = aspectToken ? aspectToken.slice(3) : undefined;
  if (aspect && !/^[1-9]\d*:[1-9]\d*$/.test(aspect)) return false;
  const size = { ...(width != null ? { width } : {}), ...(height != null ? { height } : {}) };
  if (mode === "crop") {
    const x = dimension(tokens, "x_") ?? 0;
    const y = dimension(tokens, "y_") ?? 0;
    if (width == null || height == null) return false;
    steps.push({ op: "crop", x, y, width, height });
    return true;
  }
  if (mode === "limit" || mode === "fit" || mode === "scale") {
    if (width == null && height == null) return true;
    steps.push({ op: mode, ...size });
    return true;
  }
  if (mode === "fill" || mode === "lfill") {
    if (width == null && height == null && !aspect) return false;
    steps.push({
      op: "fill",
      ...size,
      ...(aspect ? { aspect } : {}),
      gravity: tokens.includes("g_auto") ? "auto" : "center",
      enlarge: mode === "fill",
    });
    return true;
  }
  if (mode === "pad") {
    const background = hexOf(tokens.find((token) => token.startsWith("b_")) ?? "b_white");
    if (!background) return false;
    if (width == null && height == null && !aspect) return false;
    steps.push({ op: "pad", ...size, ...(aspect ? { aspect } : {}), background: `#${background}` });
    return true;
  }
  return false;
}

/**
 * Parse one delivery chain (the part between `/upload/` and the public id).
 * `extension` is the delivery path's extension; it sets the format when there is no `f_`.
 * Returns null when any token is one the engine does not implement.
 */
export function parseCloudinaryChain(
  chain: string,
  options: { mime: string; extension?: string | null },
): ImageJob | null {
  if (chain.includes("..")) return null;
  const expanded = expandNamed(chain.trim());
  const steps: TransformStep[] = [];
  let format: OutputFormat | null = null;
  let quality: number | null = null;
  let palette = false;
  let rgba = false;
  let dpi: number | null = null;
  let page: number | null = null;
  let autoFormat = false;

  for (const part of expanded.split("/")) {
    if (!part) continue;
    if (part.startsWith("fl_attachment:")) {
      if (!/^fl_attachment:[A-Za-z0-9_-]{0,120}$/.test(part)) return null;
      continue;
    }
    if (part.startsWith("l_")) {
      if (!parseOverlay(part, steps)) return null;
      continue;
    }
    const tokens = part.split(",");
    if (tokens.some((token) => !TOKEN_RE.test(token))) return null;
    const pageToken = tokens.find((token) => token.startsWith("pg_"));
    if (pageToken) {
      const value = Number(pageToken.slice(3));
      if (!Number.isInteger(value) || value < 1) return null;
      page = value;
    }
    const cropMode = tokens.find((token) => token.startsWith("c_"));
    if (cropMode) {
      if (!pushResize(steps, cropMode.slice(2), tokens)) return null;
    } else if (tokens.some((token) => /^(?:w|h|x|y|ar|g)_/.test(token) || token.startsWith("b_"))) {
      // Sizes without a crop mode mean `c_scale` in Cloudinary; the app never sends that.
      return null;
    }
    if (tokens.includes("e_trim")) steps.push({ op: "trim" });
    const color = tokens.find((token) => token.startsWith("e_colorize:"));
    const colorHex = hexOf(tokens.find((token) => token.startsWith("co_rgb:")));
    if (color) {
      const level = Number(color.slice("e_colorize:".length));
      if (!colorHex || level < 0 || level > 100) return null;
      steps.push({ op: "colorize", level, hex: colorHex });
    } else if (colorHex) {
      return null;
    }
    for (const token of tokens) {
      // `f_auto` anywhere in the chain wins over a later `f_png` or `f_jpg`, as on Cloudinary
      // (the PDF previews add `/f_png` after a named transform with `f_auto`, and Cloudinary
      // still answers in its automatic format). The engine's automatic format is WebP.
      if (token === "f_auto") {
        format = "webp";
        autoFormat = true;
      } else if (!autoFormat) {
        if (token === "f_jpg" || token === "f_jpeg") format = "jpg";
        else if (token === "f_png" || token === "f_webp" || token === "f_avif" || token === "f_gif") {
          format = token.slice(2) as OutputFormat;
        }
      }
      const q = token.startsWith("q_") ? qualityFromToken(token) : null;
      if (token.startsWith("q_") && q == null) return null;
      if (q != null) quality = q;
      if (token === "fl_png8") {
        palette = true;
        rgba = false;
      }
      if (token === "fl_png32") {
        palette = false;
        rgba = true;
      }
      if (token.startsWith("dn_")) {
        const value = Number(token.slice(3));
        if (value < 36 || value > 1200) return null;
        dpi = value;
      }
    }
  }

  const resolved = format ?? formatFromExtension(options.extension, options.mime);
  const output: OutputFormat = palette ? "png" : resolved;
  return { page, steps, format: output, quality, palette, ...(rgba && output === "png" ? { rgba: true } : {}), dpi };
}

/** A job with every step and output setting in a fixed order, for hashing. */
export function canonicalJob(job: ImageJob): string {
  return JSON.stringify({
    e: ENGINE_VERSION,
    p: job.page,
    s: job.steps.map((step) => Object.entries(step).sort(([a], [b]) => a.localeCompare(b))),
    f: job.format,
    q: job.quality,
    pl: job.palette,
    rgba: job.rgba === true,
    d: job.dpi,
  });
}

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Identity of one stored original. R2 keys are unique per upload and never rewritten, so the key
 * alone names the bytes (and a file's deletion can find its derivatives from the key). Never
 * shown to anyone.
 */
export function sourceHash(originalKey: string): string {
  return sha256(`source:v1:${originalKey}`).slice(0, 40);
}

/**
 * Source id of derivatives made from bytes held in memory rather than an R2 original (Core tint
 * sources, lib/media-engine-server.ts `derivedFromBytes`). `derivedPrefix` of it is their prefix.
 */
export function bytesSourceId(mime: string, bytesSha256Hex: string): string {
  return `bytes:${mime}:${bytesSha256Hex}`;
}

/** Every derivative of one stored original. */
export function derivedPrefix(originalKey: string): string {
  return `derived/${sourceHash(originalKey)}/`;
}

/**
 * `derived/<source hash>/<job hash>.<ext>`. Both parts are hashes, so the key says nothing
 * about the file, and every derivative of one version shares a prefix (deleted with the file).
 */
export function derivedObjectKey(source: string, job: ImageJob): string {
  if (!/^[0-9a-f]{40}$/.test(source)) throw new Error("Invalid source hash.");
  return `derived/${source}/${sha256(canonicalJob(job))}.${job.format}`;
}

/** Longest edge a job asks for, used to pick a PDF render scale. */
export function largestRequestedEdge(job: ImageJob): number | null {
  let max = 0;
  for (const step of job.steps) {
    if ("width" in step && typeof step.width === "number") max = Math.max(max, step.width);
    if ("height" in step && typeof step.height === "number") max = Math.max(max, step.height);
  }
  return max > 0 ? max : null;
}

export type DerivedCache = "hit" | "miss";

export type DerivedStore = {
  get(key: string): Promise<{ bytes: Buffer; contentType: string } | null>;
  exists(key: string): Promise<boolean>;
  put(key: string, bytes: Buffer, contentType: string): Promise<void>;
};

/**
 * Return the stored derivative, or make it once and store it. `produce` runs at most once per
 * key per process at a time: concurrent requests for the same key share one run.
 */
const inflight = new Map<string, Promise<{ bytes: Buffer; contentType: string }>>();

export async function ensureDerived(
  store: DerivedStore,
  key: string,
  produce: () => Promise<{ bytes: Buffer; contentType: string }>,
): Promise<{ bytes: Buffer; contentType: string; cache: DerivedCache }> {
  const existing = await store.get(key);
  if (existing) return { ...existing, cache: "hit" };
  let running = inflight.get(key);
  if (!running) {
    running = (async () => {
      const made = await produce();
      await store.put(key, made.bytes, made.contentType);
      return made;
    })();
    inflight.set(key, running);
    void running.finally(() => inflight.delete(key)).catch(() => undefined);
  }
  const made = await running;
  return { ...made, cache: "miss" };
}

/** In-memory store for tests and the bench. */
export function memoryDerivedStore(): DerivedStore & { keys(): string[]; puts: number } {
  const saved = new Map<string, { bytes: Buffer; contentType: string }>();
  const store = {
    puts: 0,
    keys: () => [...saved.keys()],
    async get(key: string) {
      return saved.get(key) ?? null;
    },
    async exists(key: string) {
      return saved.has(key);
    },
    async put(key: string, bytes: Buffer, contentType: string) {
      store.puts++;
      saved.set(key, { bytes, contentType });
    },
  };
  return store;
}
