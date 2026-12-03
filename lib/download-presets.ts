/** Named download presets → Cloudinary delivery URLs. No I/O. */

import { placeExplicitCrop, type PixelCrop } from "./download-crop";

export const DOWNLOAD_FORMATS = ["original", "jpg", "png", "webp"] as const;
export type DownloadFormat = (typeof DOWNLOAD_FORMATS)[number];

export type DownloadPresetSpec = {
  name: string;
  slug: string;
  format: DownloadFormat;
  max_width: number | null;
  max_height: number | null;
  quality: number | null;
  /** Width:height such as "1:1". Null means no crop. */
  crop_aspect: string | null;
  /**
   * Exact Cloudinary chain (no `fl_attachment`). When set, the builder uses
   * this instead of composing width, height, and quality. Built-in sizes set it.
   */
  transform?: string | null;
};

export type DownloadPresetRow = DownloadPresetSpec & {
  id: string;
  sort_order: number;
  active: boolean;
  built_in?: boolean;
  use_line?: string | null;
  menu_group?: string | null;
};

export type PresetWrite = DownloadPresetSpec & { active: boolean };

const ASPECT_RE = /^[1-9]\d*:[1-9]\d*$/;
const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const EXT_RE = /\.(jpe?g|png|gif|webp|svg|pdf|avif|tiff?|mp4|mov|webm|heic)$/i;
const TRANSFORM_RE = /^[A-Za-z0-9_,:./-]+$/;

/**
 * A stored frame this wide or tall (or the inverse) is treated as a graphic:
 * wordmarks and banners, not a photo that should be content-cropped.
 */
export const EXTREME_ASPECT = 2.5;

const GRAPHIC_WORD = /\b(logo|logos|wordmark|wordmarks|icon|icons|graphic|graphics|brand|mark|badge)\b/i;

const MIME_EXT: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/svg+xml": "svg",
  "image/tiff": "tif",
  "image/tif": "tif",
  "image/avif": "avif",
  "image/heic": "heic",
  "application/pdf": "pdf",
  "video/mp4": "mp4",
  "video/quicktime": "mov",
  "video/webm": "webm",
};

export function isDownloadFormat(value: string): value is DownloadFormat {
  return (DOWNLOAD_FORMATS as readonly string[]).includes(value);
}

function mimeBase(mime: string): string {
  return mime.toLowerCase().split(";")[0]?.trim() ?? "";
}

/** SVG and PDF stay as the stored file. Other presets are refused by the download route. */
export function isOriginalOnlyMime(mime: string): boolean {
  const base = mimeBase(mime);
  return base === "image/svg+xml" || base === "application/pdf";
}

export type CropSubject = {
  mime: string;
  width?: number | null;
  height?: number | null;
  /** Known alpha channel. PNG and SVG are graphics even when this is omitted. */
  transparent?: boolean | null;
  tags?: readonly string[];
  filename?: string | null;
  title?: string | null;
};

/**
 * Logos and flat graphics are padded into a fixed frame. Photos are filled.
 *
 * Graphic when any of these is true:
 * - MIME is `image/png` or `image/svg+xml` (brand files; the Norwalk logo is a PNG)
 * - `transparent` is true
 * - width / height is at least {@link EXTREME_ASPECT} in either direction
 * - tags, filename, or title contain logo, wordmark, icon, graphic, brand, mark, or badge
 *
 * JPEG and other photo types stay photos unless one of those signals matches.
 * Padding uses `b_white`: Autumn Lake marks sit on white, and a white margin
 * keeps the whole wordmark. `b_auto` samples an edge and can tint that margin.
 */
export function isGraphicForCrop(subject: CropSubject): boolean {
  const mime = mimeBase(subject.mime);
  if (mime === "image/png" || mime === "image/svg+xml") return true;
  if (subject.transparent === true) return true;
  const width = subject.width;
  const height = subject.height;
  if (width != null && height != null && width > 0 && height > 0) {
    const ratio = width / height;
    if (ratio >= EXTREME_ASPECT || ratio <= 1 / EXTREME_ASPECT) return true;
  }
  const haystack = [subject.filename ?? "", subject.title ?? "", ...(subject.tags ?? [])].join(" ");
  return GRAPHIC_WORD.test(haystack);
}

/** Fixed-aspect component. Graphics pad on white; photos use content-aware gravity. */
export function fixedAspectCrop(aspect: string, graphic: boolean): string {
  return graphic ? `c_pad,b_white,ar_${aspect}` : `c_fill,g_auto,ar_${aspect}`;
}

/**
 * Order of the fixed-aspect component and the size cap. Photos crop first, then cap: the crop
 * picks the subject from the whole picture. Graphics cap first, then pad: padding a full-size
 * logo first made a canvas bigger than the file (an 8000 × 4500 logo padded to 1:1 is 8000 ×
 * 8000, 64 MP; to 9:16, 8000 × 14222, 114 MP), and Cloudinary answered those watermarked share
 * downloads with HTTP 400. Capping first pads at most the size's own box, and the result is the
 * same picture: the whole mark, centred, on white, at the size's aspect.
 */
export function orderAspectAndCap(aspectPart: string, capPart: string, graphic: boolean): string[] {
  return graphic ? [capPart, aspectPart] : [aspectPart, capPart];
}

export const PNG_INSTEAD_HINT =
  "This file has a transparent background, so this size downloads as PNG.";

/**
 * JPG presets stay JPG for opaque photos. PNG, SVG, and transparent files
 * download as PNG so a white JPG does not flatten the mark.
 */
export function deliveredDownloadFormat(
  format: DownloadFormat,
  mime: string,
  transparent?: boolean | null,
): { format: DownloadFormat; pngHint: boolean } {
  if (format !== "jpg") return { format, pngHint: false };
  const base = mimeBase(mime);
  const svg = base === "image/svg+xml";
  const png = base === "image/png";
  const transparentSource = transparent === true || svg || (png && transparent !== false);
  if (!transparentSource) return { format: "jpg", pngHint: false };
  return { format: "png", pngHint: true };
}

const SHAPED_BOX_RE = /^c_(?:lfill|fill),g_auto,w_(\d+),h_(\d+)$/;

function gcd(a: number, b: number): number {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y) {
    const next = x % y;
    x = y;
    y = next;
  }
  return x || 1;
}

/**
 * Shaped sizes crop to the aspect first, then cap with `c_limit` so a small
 * file keeps the shape and is never enlarged. Graphics pad; photos fill.
 */
export function shapeDeliveryChain(
  stored: string,
  cropAspect: string | null | undefined,
  graphic: boolean,
): string {
  const parts = stored.split("/").filter(Boolean);
  if (parts.length === 0) return stored;
  const match = parts[0].match(SHAPED_BOX_RE);
  if (match) {
    const width = Number(match[1]);
    const height = Number(match[2]);
    const aspect =
      cropAspect && ASPECT_RE.test(cropAspect) ? cropAspect : `${width / gcd(width, height)}:${height / gcd(width, height)}`;
    const formatBits: string[] = [];
    const tail: string[] = [];
    for (const part of parts.slice(1)) {
      const tokens = part.split(",").filter(Boolean);
      const formatTokens = tokens.filter((token) => token.startsWith("f_") || token.startsWith("q_"));
      const other = tokens.filter((token) => !token.startsWith("f_") && !token.startsWith("q_"));
      formatBits.push(...formatTokens);
      if (other.length > 0) tail.push(other.join(","));
    }
    const limit = ["c_limit", `w_${width}`, `h_${height}`, ...formatBits].join(",");
    return [...orderAspectAndCap(fixedAspectCrop(aspect, graphic), limit, graphic), ...tail].join("/");
  }
  const aspectMatch = parts[0].match(/^c_(?:fill,g_auto|pad,b_white),ar_([1-9]\d*:[1-9]\d*)$/);
  if (aspectMatch) {
    const aspectPart = fixedAspectCrop(aspectMatch[1], graphic);
    const cap = parts[1]?.startsWith("c_limit,") ? parts[1] : null;
    if (!cap) return [aspectPart, ...parts.slice(1)].join("/");
    return [...orderAspectAndCap(aspectPart, cap, graphic), ...parts.slice(2)].join("/");
  }
  return stored;
}

function applyDeliveredFormat(chain: string, format: DownloadFormat): string {
  if (format === "png") return chain.replace(/f_jpg\b/g, "f_png");
  if (format === "jpg") return chain.replace(/f_png\b/g, "f_jpg");
  if (format === "webp") return chain.replace(/f_(?:jpg|png)\b/g, "f_webp");
  return chain;
}

export function presetsForMime<T extends { format: DownloadFormat }>(
  presets: readonly T[],
  mime: string,
): T[] {
  if (!isOriginalOnlyMime(mime)) return [...presets];
  return presets.filter((preset) => preset.format === "original");
}

export function extensionForMime(mime: string): string | null {
  const base = mime.toLowerCase().split(";")[0]?.trim() ?? "";
  return MIME_EXT[base] ?? null;
}

function normalizeExt(ext: string): string {
  const lower = ext.replace(/^\./, "").toLowerCase();
  if (lower === "jpeg") return "jpg";
  if (lower === "tiff") return "tif";
  return lower;
}

/** Lowercase kebab slug from a preset name. "Email / small" → "email-small". */
export function slugFromName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

/**
 * Attachment basename without extension: alphanumeric, dash, underscore.
 * Spaces collapse to a single dash. The result is at most 80 characters.
 */
export function sanitizeDownloadName(title: string, slug: string): string {
  const clean = (value: string) =>
    value
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/\s+/g, "-")
      .replace(/[^A-Za-z0-9_-]+/g, "-")
      .replace(/-+/g, "-")
      .replace(/^[-_]+|[-_]+$/g, "");
  const slugPart = clean(slug).toLowerCase().slice(0, 40).replace(/[-_]+$/g, "") || "file";
  const room = Math.max(1, 80 - slugPart.length - 1);
  let titlePart = clean(title).slice(0, room).replace(/[-_]+$/g, "");
  if (!titlePart) titlePart = "asset";
  let base = `${titlePart}-${slugPart}`;
  if (base.length > 80) base = base.slice(0, 80).replace(/[-_]+$/g, "");
  return base || "asset";
}

/** Strip a trailing file extension so the delivery URL can supply its own. */
export function splitPublicId(publicId: string): { id: string; ext: string | null } {
  const trimmed = publicId.replace(/^\/+/, "");
  const match = trimmed.match(EXT_RE);
  if (!match || match.index == null) return { id: trimmed, ext: null };
  return { id: trimmed.slice(0, match.index), ext: normalizeExt(match[1]) };
}

export function parseCloudinaryDelivery(url: string): {
  cloudName: string;
  resourceType: "image" | "video" | "raw";
  extension: string | null;
} | null {
  const match = url.match(/^https?:\/\/res\.cloudinary\.com\/([^/]+)\/(image|video|raw)\/upload\/(.+)$/i);
  if (!match) return null;
  const last = match[3].split("/").pop() ?? "";
  const ext = last.match(EXT_RE)?.[1] ?? null;
  return {
    cloudName: match[1],
    resourceType: match[2].toLowerCase() as "image" | "video" | "raw",
    extension: ext ? normalizeExt(ext) : null,
  };
}

export function titleFromFilename(filename: string): string {
  const base = filename.split(/[/\\]/).pop() ?? filename;
  const stripped = base.replace(EXT_RE, "");
  return stripped || base;
}

function resourceTypeOf(value: string): "image" | "video" | "raw" {
  if (value === "video" || value === "raw") return value;
  return "image";
}

/**
 * Cloudinary delivery URL with `fl_attachment`.
 *
 * Transform chain (each `/` component runs left to right; skipped when unused):
 * 1. Fixed aspect, only when `crop_aspect` is set and format is not original.
 *    Photos: `c_fill,g_auto,ar_<w>:<h>` (content-aware, no scale in this step).
 *    Logos and graphics ({@link isGraphicForCrop}): `c_pad,b_white,ar_<w>:<h>`
 *    so the full mark fits with a white margin. Same split for every aspect
 *    (square, story, landscape). No width or height here, so this step does
 *    not scale.
 * 2. Limit + format + quality, when format is jpg, png, or webp:
 *    `c_limit,w_*,h_*` only for dimensions that are set (`c_limit` never
 *    upscales), then `f_<format>`, then `q_<n>` when quality is set.
 *    With no max width or height the component is `f_<format>` and optional `q_*`.
 * 3. `fl_attachment:<sanitized-title>-<slug>` with no extension. A dot in the
 *    custom filename makes Cloudinary return HTTP 400 (Chrome shows
 *    `ERR_INVALID_RESPONSE`). Cloudinary appends the delivery extension itself,
 *    so the response is `Content-Disposition: attachment; filename="<basename>.<ext>"`.
 *
 * Format `original` emits only step 3 and keeps the source extension on the
 * public-id path (not inside `fl_attachment`).
 * Pass `attachment: false` to skip step 3. Embeds use that and stream the bytes.
 * PDF returns null unless the preset format is original. SVG does the same
 * for limit-only presets that have no stored transform. An SVG with
 * `crop_aspect` set, or any stored raster transform (`f_jpg` / `f_png`),
 * is delivered as that raster.
 *
 * A stored `transform` replaces steps 1–2 after a shaped box is rewritten to
 * crop-then-limit. That crop does not enlarge the file. PNG, SVG, and
 * transparent sources stay PNG when the preset asked for JPG.
 * An explicit `crop` replaces the automatic fill or pad with `c_crop` and
 * leaves the resize cap in place. `c_limit` still does not enlarge.
 */
export function buildDownloadUrl(input: {
  publicId: string;
  resourceType: string;
  mime: string;
  title: string;
  preset: DownloadPresetSpec;
  /**
   * False omits `fl_attachment` so the URL can be fetched and streamed.
   * Default true (download / zip). Embeds pass false and never send this URL to the browser.
   */
  attachment?: boolean;
  /**
   * Extra `c_limit,w_<n>` after the download chain so a thumbnail keeps the
   * same crop and shape. Omit for the file the user actually downloads.
   */
  displayWidth?: number | null;
  cloudName: string;
  sourceExtension?: string | null;
  width?: number | null;
  height?: number | null;
  transparent?: boolean | null;
  tags?: readonly string[];
  filename?: string | null;
  /** Source-pixel crop. Omitted keeps automatic placement. */
  crop?: PixelCrop | null;
  /**
   * Embeds only (lib/embed-rules.ts embedRendersPdfPage): a sized preset on a PDF draws the PDF's
   * first page at that size, as the PDF previews do. Downloads, bulk, and shares never pass it, so
   * a PDF stays Original only there.
   */
  pdfFirstPage?: boolean;
}): string | null {
  const cloudName = input.cloudName.trim();
  const publicId = input.publicId.trim();
  if (!cloudName || !publicId) return null;
  if (!isDownloadFormat(input.preset.format)) return null;
  const stored = (input.preset.transform ?? "").trim();
  const svg = mimeBase(input.mime) === "image/svg+xml";
  if (input.preset.format !== "original" && isOriginalOnlyMime(input.mime)) {
    const svgRaster = svg && (Boolean(input.preset.crop_aspect) || /f_(png|jpg)/.test(stored));
    const pdfPage = input.pdfFirstPage === true && mimeBase(input.mime) === "application/pdf";
    if (!svgRaster && !pdfPage) return null;
  }
  if (stored && (!TRANSFORM_RE.test(stored) || stored.includes("..") || stored.includes("fl_attachment"))) {
    return null;
  }

  const graphic = isGraphicForCrop({
    mime: input.mime,
    width: input.width,
    height: input.height,
    transparent: input.transparent,
    tags: input.tags,
    filename: input.filename,
    title: input.title,
  });
  const deliveredFormat = deliveredDownloadFormat(input.preset.format, input.mime, input.transparent);
  const storedChain = stored
    ? applyDeliveredFormat(shapeDeliveryChain(stored, input.preset.crop_aspect, graphic), deliveredFormat.format)
    : "";

  const stripped = splitPublicId(publicId);
  const sourceExt = normalizeExt(
    input.sourceExtension || stripped.ext || extensionForMime(input.mime) || "bin",
  );
  const delivered = storedChain.includes("f_png") ? "png" : deliveredFormat.format;
  const ext = delivered === "original" ? sourceExt : delivered;
  if (!/^[a-z0-9]+$/.test(ext)) return null;

  const parts: string[] = [];
  if (storedChain) {
    parts.push(...storedChain.split("/").filter(Boolean));
  } else if (input.preset.format !== "original") {
    let aspectPart: string | null = null;
    if (input.preset.crop_aspect) {
      if (!ASPECT_RE.test(input.preset.crop_aspect)) return null;
      aspectPart = fixedAspectCrop(input.preset.crop_aspect, graphic);
    }
    const limit: string[] = [];
    if (input.preset.max_width != null || input.preset.max_height != null) {
      limit.push("c_limit");
      if (input.preset.max_width != null) {
        if (!Number.isInteger(input.preset.max_width) || input.preset.max_width < 1) return null;
        limit.push(`w_${input.preset.max_width}`);
      }
      if (input.preset.max_height != null) {
        if (!Number.isInteger(input.preset.max_height) || input.preset.max_height < 1) return null;
        limit.push(`h_${input.preset.max_height}`);
      }
    }
    limit.push(`f_${deliveredFormat.format === "original" ? input.preset.format : deliveredFormat.format}`);
    if (input.preset.quality != null) {
      if (!Number.isInteger(input.preset.quality) || input.preset.quality < 1 || input.preset.quality > 100) {
        return null;
      }
      limit.push(`q_${input.preset.quality}`);
    }
    const capPart = limit.join(",");
    if (!aspectPart) parts.push(capPart);
    else if (capPart.startsWith("c_limit,")) parts.push(...orderAspectAndCap(aspectPart, capPart, graphic));
    else parts.push(aspectPart, capPart);
  }

  if (input.crop) {
    const placed = placeExplicitCrop(parts, input.crop);
    if (!placed) return null;
    parts.splice(0, parts.length, ...placed);
  }

  if (input.displayWidth != null) {
    if (!Number.isInteger(input.displayWidth) || input.displayWidth < 1 || input.displayWidth > 4096) {
      return null;
    }
    parts.push(`c_limit,w_${input.displayWidth}`);
  }

  // Basename only. Cloudinary rejects `fl_attachment` values that contain a dot
  // and appends the extension from `f_*` or the delivered format.
  // Embeds omit the flag (`attachment: false`) and stream the bytes themselves.
  if (input.attachment !== false) {
    const filename = sanitizeDownloadName(input.title, input.preset.slug);
    parts.push(`fl_attachment:${filename}`);
  }

  const path = `${stripped.id}.${ext}`
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => encodeURIComponent(segment))
    .join("/");
  if (!path) return null;

  const chain = parts.length > 0 ? `${parts.join("/")}/` : "";
  return `https://res.cloudinary.com/${encodeURIComponent(cloudName)}/${resourceTypeOf(input.resourceType)}/upload/${chain}${path}`;
}

/** Thumbnail in the sizes dialog. Larger lightbox uses {@link SIZE_LIGHTBOX_WIDTH}. */
export const SIZE_PREVIEW_WIDTH = 240;
export const SIZE_LIGHTBOX_WIDTH = 1200;

/** Same delivery chain as a download, plus a display cap, and no attachment flag. */
export function buildSizePreviewUrl(
  input: Omit<Parameters<typeof buildDownloadUrl>[0], "attachment" | "displayWidth">,
  width: number,
): string | null {
  return buildDownloadUrl({ ...input, attachment: false, displayWidth: width });
}

function optionalInt(
  value: unknown,
  min: number,
  max: number,
  label: string,
): { ok: true; value: number | null } | { ok: false; error: string } {
  if (value == null) return { ok: true, value: null };
  const text = String(value).trim();
  if (!text) return { ok: true, value: null };
  if (!/^\d+$/.test(text)) return { ok: false, error: `${label} must be a whole number.` };
  const n = Number(text);
  if (n < min || n > max) return { ok: false, error: `${label} must be between ${min} and ${max}.` };
  return { ok: true, value: n };
}

/** Server-side preset fields. Format `original` stores no size, quality, or crop. */
export function parsePresetInput(input: {
  name: unknown;
  slug: unknown;
  format: unknown;
  max_width: unknown;
  max_height: unknown;
  quality: unknown;
  crop_aspect: unknown;
  active: unknown;
}): { ok: true; value: PresetWrite } | { ok: false; error: string } {
  const name = String(input.name ?? "").trim().replace(/\s+/g, " ");
  if (!name || name.length > 80) return { ok: false, error: "Name must be 1–80 characters." };

  const slugRaw = String(input.slug ?? "").trim().toLowerCase();
  const slug = slugRaw || slugFromName(name);
  if (!slug || !SLUG_RE.test(slug) || slug.length > 60) {
    return { ok: false, error: "Slug must be lowercase words separated by dashes." };
  }

  const format = String(input.format ?? "").trim();
  if (!isDownloadFormat(format)) return { ok: false, error: "Pick a format." };

  const width = optionalInt(input.max_width, 1, 10000, "Max width");
  if (!width.ok) return width;
  const height = optionalInt(input.max_height, 1, 10000, "Max height");
  if (!height.ok) return height;
  const quality = optionalInt(input.quality, 1, 100, "Quality");
  if (!quality.ok) return quality;

  const cropRaw = String(input.crop_aspect ?? "").trim();
  if (cropRaw && !ASPECT_RE.test(cropRaw)) {
    return { ok: false, error: "Crop aspect must look like 1:1 or 16:9." };
  }

  const original = format === "original";
  return {
    ok: true,
    value: {
      name,
      slug,
      format,
      max_width: original ? null : width.value,
      max_height: original ? null : height.value,
      quality: original ? null : quality.value,
      crop_aspect: original || !cropRaw ? null : cropRaw,
      active: input.active === true || input.active === "true" || input.active === "on",
    },
  };
}

/** PNG, SVG, and transparent files stay PNG, including limit-only sizes. */
export function shouldKeepPng(mime: string, transparent: boolean | null | undefined): boolean {
  return deliveredDownloadFormat("jpg", mime, transparent).format === "png";
}

export function presetSummary(preset: DownloadPresetSpec): string {
  if (preset.format === "original") return "Original file";
  const bits = [preset.format === "jpg" ? "JPG" : preset.format.toUpperCase()];
  if (preset.crop_aspect) bits.push(preset.crop_aspect);
  if (preset.max_width != null && preset.max_height != null) {
    bits.push(`${preset.max_width}×${preset.max_height}`);
  } else if (preset.max_width != null) {
    bits.push(`${preset.max_width} px wide`);
  } else if (preset.max_height != null) {
    bits.push(`${preset.max_height} px tall`);
  }
  if (preset.quality != null) bits.push(`quality ${preset.quality}`);
  return bits.join(" · ");
}
