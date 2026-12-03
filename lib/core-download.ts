/** Download builder sizes/formats. Shared by the Core UI and the generate route. */

export const SIZE_PRESETS = [
  { id: "favicon", label: "Favicon", longEdge: 32 },
  { id: "app_icon", label: "App icon", longEdge: 512 },
  { id: "app_icon_large", label: "App icon large", longEdge: 1024 },
  { id: "social", label: "Social", longEdge: 1080 },
  { id: "web_large", label: "Large (2000 px)", longEdge: 2000 },
  { id: "original", label: "Original", longEdge: null },
] as const;

export type SizePresetId = (typeof SIZE_PRESETS)[number]["id"];

export const UNNAMED_SIZES = [128, 256, 640, 1600] as const;

/** Plain sizes on the Core brand page. Width is the long ask; height follows the logo. */
export const SIMPLE_CORE_SIZES = [
  { id: "small", label: "Small", use: "Email signatures, icons", width: 300 },
  { id: "medium", label: "Medium", use: "Websites, documents, slides", width: 1000 },
  { id: "large", label: "Large", use: "Presentations, big screens", width: 2000 },
  { id: "print", label: "Print", use: "Flyers, banners, printing", width: 3600 },
  { id: "original", label: "Original", use: "Full size as designed", width: null },
] as const;

export type SimpleCoreSizeId = (typeof SIMPLE_CORE_SIZES)[number]["id"];
export type SimpleCoreWidthId = Exclude<SimpleCoreSizeId, "original">;

/**
 * The Branding studio's raster sizes (Nov 8, 2026, item 14): the longest side in pixels, the logo's
 * own shape kept (no fixed frame), never enlarged. Sent as `long:<px>`. The older Small / Medium /
 * Large / Print ids above stay valid for tray items already saved and for AI apps.
 */
export const LONG_EDGE_CORE_SIZES = [3840, 2560, 1920, 1280] as const;
export type LongEdgeCoreSize = (typeof LONG_EDGE_CORE_SIZES)[number];

export function isLongEdgeCoreSize(value: number): value is LongEdgeCoreSize {
  return (LONG_EDGE_CORE_SIZES as readonly number[]).includes(value);
}

export const CORE_PX_MIN = 1;
export const CORE_PX_MAX = 8000;

export const CORE_SIZE_UNITS = [
  { id: "px", label: "Pixels" },
  { id: "in", label: "Inches" },
  { id: "cm", label: "Centimeters" },
  { id: "mm", label: "Millimeters" },
] as const;

export type CoreSizeUnit = (typeof CORE_SIZE_UNITS)[number]["id"];

export const CORE_PRINT_QUALITIES = [
  { dpi: 72, label: "Screen (72 per inch)" },
  { dpi: 150, label: "Standard print (150)" },
  { dpi: 300, label: "High-quality print (300)" },
] as const;

export type CoreDpi = (typeof CORE_PRINT_QUALITIES)[number]["dpi"];

export const DOWNLOAD_FORMATS = ["png", "jpeg", "svg"] as const;
export type DownloadFormat = (typeof DOWNLOAD_FORMATS)[number] | "pdf";

export type DownloadSize =
  | { kind: "original" }
  | { kind: "preset"; id: Exclude<SizePresetId, "original"> }
  | { kind: "unnamed"; longEdge: (typeof UNNAMED_SIZES)[number] }
  | { kind: "freeform"; width: number }
  | { kind: "simple"; id: SimpleCoreWidthId }
  | { kind: "long"; edge: LongEdgeCoreSize }
  | { kind: "shared"; slug: string }
  | { kind: "custom"; axis: "width" | "height"; px: number; dpi: CoreDpi | null }
  | { kind: "limit"; maxWidth: number | null; maxHeight: number | null };

export type LogoPresetInput = {
  slug: string;
  name?: string | null;
  format?: string | null;
  max_width?: number | null;
  max_height?: number | null;
  crop_aspect?: string | null;
  transform?: string | null;
  use_line?: string | null;
  use?: string | null;
  active?: boolean | null;
};

export type LogoSharedSize = {
  slug: string;
  name: string;
  use: string | null;
  maxWidth: number | null;
  maxHeight: number | null;
};

const SIMPLE_WIDTH: Record<SimpleCoreWidthId, number> = {
  small: 300,
  medium: 1000,
  large: 2000,
  print: 3600,
};

const CROP_TRANSFORM = /\bc_(fill|lfill|crop|thumb)\b/;

export function isSvgMime(mime: string, filename?: string): boolean {
  const m = mime.toLowerCase();
  if (m === "image/svg+xml" || m === "image/svg") return true;
  return Boolean(filename && /\.svg$/i.test(filename));
}

export function isVectorDownload(format: string): boolean {
  return format === "svg" || format === "pdf";
}

export function presetById(id: string): (typeof SIZE_PRESETS)[number] | undefined {
  return SIZE_PRESETS.find((p) => p.id === id);
}

export function simpleCoreSize(id: string): (typeof SIMPLE_CORE_SIZES)[number] | undefined {
  return SIMPLE_CORE_SIZES.find((size) => size.id === id);
}

export function isCoreDpi(value: number): value is CoreDpi {
  return value === 72 || value === 150 || value === 300;
}

export function isCoreSizeUnit(value: string): value is CoreSizeUnit {
  return CORE_SIZE_UNITS.some((unit) => unit.id === value);
}

export function parseDownloadFormat(raw: string | null): DownloadFormat | null {
  const v = (raw ?? "").trim().toLowerCase();
  if (v === "jpg") return "jpeg";
  if (v === "pdf") return "pdf";
  return DOWNLOAD_FORMATS.find((f) => f === v) ?? null;
}

function inPixelBounds(n: number): boolean {
  return Number.isInteger(n) && n >= CORE_PX_MIN && n <= CORE_PX_MAX;
}

export function parseDownloadSize(raw: string | null): DownloadSize | null {
  const v = (raw ?? "").trim().toLowerCase();
  if (!v || v === "original") return { kind: "original" };
  const simple = SIMPLE_CORE_SIZES.find((size) => size.id === v);
  if (simple) {
    return simple.width == null ? { kind: "original" } : { kind: "simple", id: simple.id as SimpleCoreWidthId };
  }
  const preset = SIZE_PRESETS.find((p) => p.id === v);
  if (preset) {
    return preset.longEdge == null
      ? { kind: "original" }
      : { kind: "preset", id: preset.id as Exclude<SizePresetId, "original"> };
  }
  if (v.startsWith("unnamed:")) {
    const n = Number(v.slice("unnamed:".length));
    if ((UNNAMED_SIZES as readonly number[]).includes(n)) {
      return { kind: "unnamed", longEdge: n as (typeof UNNAMED_SIZES)[number] };
    }
    return null;
  }
  if (v.startsWith("long:")) {
    const n = Number(v.slice("long:".length));
    return isLongEdgeCoreSize(n) ? { kind: "long", edge: n } : null;
  }
  if (v.startsWith("freeform:")) {
    const n = Number(v.slice("freeform:".length));
    if (!Number.isInteger(n) || n < CORE_PX_MIN || n > CORE_PX_MAX) return null;
    return { kind: "freeform", width: n };
  }
  const custom = /^custom:([wh]):(\d+)(?::dpi:(72|150|300))?$/.exec(v);
  if (v.startsWith("custom:")) {
    if (!custom) return null;
    const px = Number(custom[2]);
    if (!inPixelBounds(px)) return null;
    const dpi = custom[3] ? (Number(custom[3]) as CoreDpi) : null;
    return {
      kind: "custom",
      axis: custom[1] === "w" ? "width" : "height",
      px,
      dpi,
    };
  }
  const shared = /^shared:([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(v);
  if (v.startsWith("shared:")) {
    if (!shared || shared[1].length > 80) return null;
    return { kind: "shared", slug: shared[1] };
  }
  const n = Number(v);
  if ((UNNAMED_SIZES as readonly number[]).includes(n)) {
    return { kind: "unnamed", longEdge: n as (typeof UNNAMED_SIZES)[number] };
  }
  return null;
}

/** Inches, centimeters, and millimeters become pixels at the chosen print quality. */
export function measureToPixels(amount: number, unit: CoreSizeUnit, dpi: CoreDpi): number | null {
  if (!Number.isFinite(amount) || amount <= 0) return null;
  if (unit === "px") {
    if (!Number.isInteger(amount)) return null;
    return inPixelBounds(amount) ? amount : null;
  }
  if (!isCoreDpi(dpi)) return null;
  const inches = unit === "in" ? amount : unit === "cm" ? amount / 2.54 : amount / 25.4;
  const px = Math.round(inches * dpi);
  return inPixelBounds(px) ? px : null;
}

export function parseMeasureAmount(raw: string): number | null {
  const text = raw.trim();
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const n = Number(text);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

export function encodeCustomSize(axis: "width" | "height", px: number, dpi: CoreDpi | null): string | null {
  if (!inPixelBounds(px)) return null;
  const edge = axis === "width" ? "w" : "h";
  if (dpi == null) return `custom:${edge}:${px}`;
  if (!isCoreDpi(dpi)) return null;
  return `custom:${edge}:${px}:dpi:${dpi}`;
}

/** A shared download size is safe for a logo when it does not crop. */
export function logoLimitFromPreset(
  preset: LogoPresetInput,
): { maxWidth: number | null; maxHeight: number | null } | null {
  if (preset.active === false) return null;
  const slug = preset.slug.trim().toLowerCase();
  if (!slug || slug === "original" || preset.format === "original") return null;
  if (preset.crop_aspect && preset.crop_aspect.trim()) return null;
  if (preset.transform && CROP_TRANSFORM.test(preset.transform)) return null;
  const maxWidth = finitePixel(preset.max_width);
  const maxHeight = finitePixel(preset.max_height);
  if (maxWidth == null && maxHeight == null) return null;
  if (preset.max_width != null && maxWidth == null) return null;
  if (preset.max_height != null && maxHeight == null) return null;
  return { maxWidth, maxHeight };
}

export function logoSharedSizes(presets: readonly LogoPresetInput[]): LogoSharedSize[] {
  const out: LogoSharedSize[] = [];
  for (const preset of presets) {
    const limit = logoLimitFromPreset(preset);
    if (!limit) continue;
    const name = (preset.name ?? "").trim() || preset.slug;
    const use = (preset.use_line ?? preset.use ?? "").trim();
    out.push({
      slug: preset.slug.trim().toLowerCase(),
      name,
      use: use || null,
      maxWidth: limit.maxWidth,
      maxHeight: limit.maxHeight,
    });
  }
  return out;
}

function finitePixel(value: number | null | undefined): number | null {
  if (value == null) return null;
  if (!Number.isInteger(value) || value < CORE_PX_MIN || value > CORE_PX_MAX) return null;
  return value;
}

export function sizeLabel(size: DownloadSize): string {
  if (size.kind === "original") return "original";
  if (size.kind === "preset") {
    const p = SIZE_PRESETS.find((x) => x.id === size.id);
    return p ? `${p.id.replaceAll("_", "-")}-${p.longEdge}` : size.id;
  }
  if (size.kind === "unnamed") return String(size.longEdge);
  if (size.kind === "freeform") return `w${size.width}`;
  if (size.kind === "simple") return `${size.id}-${SIMPLE_WIDTH[size.id]}`;
  if (size.kind === "long") return `${size.edge}px`;
  if (size.kind === "shared") return size.slug;
  if (size.kind === "custom") return size.axis === "width" ? `w${size.px}` : `h${size.px}`;
  const w = size.maxWidth ?? 0;
  const h = size.maxHeight ?? 0;
  return `limit-${w}x${h}`;
}

export function longEdgeOf(size: DownloadSize): number | null {
  if (size.kind === "original") return null;
  if (size.kind === "preset") {
    const p = SIZE_PRESETS.find((x) => x.id === size.id);
    return p?.longEdge ?? null;
  }
  if (size.kind === "unnamed") return size.longEdge;
  if (size.kind === "long") return size.edge;
  if (size.kind === "simple") return SIMPLE_WIDTH[size.id];
  return null;
}

function boundBox(width: number, height: number): { width: number; height: number } | null {
  if (!inPixelBounds(width) || !inPixelBounds(height)) return null;
  return { width, height };
}

/** AR-locked box. Simple sizes lock width. Legacy long-edge presets fit in an N×N box. */
export function boxForSize(
  size: DownloadSize,
  sourceW: number,
  sourceH: number,
): { width: number; height: number } | null {
  if (size.kind === "original" || size.kind === "shared") return null;
  const ar = sourceW > 0 && sourceH > 0 ? sourceW / sourceH : 1;
  if (size.kind === "freeform") {
    return boundBox(size.width, Math.max(1, Math.round(size.width / ar)));
  }
  if (size.kind === "custom") {
    if (size.axis === "width") return boundBox(size.px, Math.max(1, Math.round(size.px / ar)));
    return boundBox(Math.max(1, Math.round(size.px * ar)), size.px);
  }
  if (size.kind === "simple") {
    const width = SIMPLE_WIDTH[size.id];
    return boundBox(width, Math.max(1, Math.round(width / ar)));
  }
  if (size.kind === "limit") {
    return fitLimitBox(size.maxWidth, size.maxHeight, ar);
  }
  const edge = longEdgeOf(size);
  if (edge == null) return null;
  if (ar >= 1) return boundBox(edge, Math.max(1, Math.round(edge / ar)));
  return boundBox(Math.max(1, Math.round(edge * ar)), edge);
}

function fitLimitBox(
  maxWidth: number | null,
  maxHeight: number | null,
  aspect: number,
): { width: number; height: number } | null {
  if (maxWidth && maxHeight) {
    let width = maxWidth;
    let height = Math.max(1, Math.round(width / aspect));
    if (height > maxHeight) {
      height = maxHeight;
      width = Math.max(1, Math.round(height * aspect));
    }
    return boundBox(width, height);
  }
  if (maxWidth) return boundBox(maxWidth, Math.max(1, Math.round(maxWidth / aspect)));
  if (maxHeight) return boundBox(Math.max(1, Math.round(maxHeight * aspect)), maxHeight);
  return null;
}

function densitySuffix(dpi: CoreDpi | null | undefined): string {
  if (dpi == null) return "";
  return `/dn_${dpi}`;
}

/**
 * Cloudinary chain built only from a parsed size. Shared slugs are resolved
 * to a limit box first. `dn_` sets PNG/JPEG DPI; `dpr` would rescale, so it is never used.
 */
export const CORE_SMALLER_THAN_SIZE =
  "Your file is smaller than this size; you'll get the full original";

export function cloudinaryDownloadTransform(size: DownloadSize, format: "png" | "jpeg"): string {
  const fmt = format === "jpeg" ? "jpg" : "png";
  if (size.kind === "original") return `f_${fmt}`;
  if (size.kind === "freeform") return `c_scale,w_${size.width},f_${fmt}`;
  if (size.kind === "custom") {
    const edge = size.axis === "width" ? `w_${size.px}` : `h_${size.px}`;
    return `c_scale,${edge}/c_limit,w_${CORE_PX_MAX},h_${CORE_PX_MAX},f_${fmt}${densitySuffix(size.dpi)}`;
  }
  if (size.kind === "simple") {
    return `c_limit,w_${SIMPLE_WIDTH[size.id]},h_${CORE_PX_MAX},f_${fmt}`;
  }
  if (size.kind === "limit") {
    const bits = ["c_limit"];
    if (size.maxWidth) bits.push(`w_${size.maxWidth}`);
    if (size.maxHeight) bits.push(`h_${size.maxHeight}`);
    if (bits.length === 1) return `f_${fmt}`;
    return `${bits.join(",")},f_${fmt}`;
  }
  if (size.kind === "shared") {
    throw new Error("Resolve a shared logo size before building a transform.");
  }
  const edge = longEdgeOf(size);
  if (edge == null) return `f_${fmt}`;
  return `c_limit,w_${edge},h_${edge},f_${fmt}`;
}

export function formatExt(format: DownloadFormat): string {
  return format === "jpeg" ? "jpg" : format;
}

export function formatLabel(format: DownloadFormat): string {
  return format === "jpeg" ? "JPEG" : format.toUpperCase();
}

/** Words shown in the kit builder. Filenames use `sizeLabel`, which stays tied to the size id. */
export function uiSizeLabel(size: DownloadSize): string {
  if (size.kind === "original") return "original";
  if (size.kind === "preset") {
    const p = SIZE_PRESETS.find((x) => x.id === size.id);
    return p?.label ?? size.id;
  }
  if (size.kind === "unnamed") return `${size.longEdge} px`;
  if (size.kind === "freeform") return `${size.width} px wide`;
  if (size.kind === "simple") return simpleCoreSize(size.id)?.label ?? size.id;
  if (size.kind === "long") return `${size.edge} px longest side`;
  if (size.kind === "shared") return size.slug;
  if (size.kind === "custom") return size.axis === "width" ? `${size.px} px wide` : `${size.px} px tall`;
  if (size.maxWidth && size.maxHeight) return `${size.maxWidth} × ${size.maxHeight} px`;
  if (size.maxWidth) return `${size.maxWidth} px wide`;
  if (size.maxHeight) return `${size.maxHeight} px tall`;
  return "size";
}

/** UI caption; filenames still use `sizeLabel` (lowercase `original`). */
export function displaySizeLabel(label: string): string {
  return label === "original" ? "Original" : label;
}

export function downloadFilename(kitName: string, variantLabel: string, size: DownloadSize, format: DownloadFormat): string {
  const slug = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "file";
  return `${slug(kitName)}-${slug(variantLabel)}-${sizeLabel(size)}.${formatExt(format)}`;
}

export const VARIANT_ROLE_PRESETS = ["multicolor", "black", "white", "orange", "maroon", "master_svg"] as const;

export function guessVariantLabel(filename: string): string {
  const stem = filename.replace(/\.[^.]+$/, "");
  const compact = stem.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  if (/\bmaster\b/.test(compact) && /\.svg$/i.test(filename)) return "master_svg";
  if (/\bmulti\s*colou?r\b/.test(compact) || /\bfull\s*colou?r\b/.test(compact)) return "multicolor";
  if (/\bblack\b/.test(compact)) return "black";
  if (/\bwhite\b/.test(compact)) return "white";
  if (/\borange\b/.test(compact)) return "orange";
  if (/\bmaroon\b/.test(compact) || /\bburgundy\b/.test(compact)) return "maroon";
  if (/\.svg$/i.test(filename)) return "master_svg";
  const slug = stem
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return slug.slice(0, 64) || "variant";
}
