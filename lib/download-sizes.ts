/**
 * Built-in download sizes and menu rules. Pure. No database.
 * Exact Cloudinary chains match the research brief (section 1.3).
 */

import { isGraphicForCrop, type CropSubject, type DownloadFormat, type DownloadPresetSpec } from "./download-presets";
import { fitInside, largestRegion, smallestBox } from "./image-geometry";

export const SIZE_GROUPS = ["original", "social", "web", "print", "logo"] as const;
export type SizeGroup = (typeof SIZE_GROUPS)[number];

export const SIZE_GROUP_LABEL: Record<SizeGroup, string> = {
  original: "Original",
  social: "Social",
  web: "Web & email",
  print: "Print",
  logo: "Logo",
};

export type BuiltinSize = DownloadPresetSpec & {
  group: SizeGroup;
  sort: number;
  use: string;
  active: boolean;
  /** Update this existing slug in place so download history keeps its id. */
  replacesSlug?: string;
};

export const BUILTIN_DOWNLOAD_SIZES: readonly BuiltinSize[] = [
  {
    name: "Original",
    slug: "original",
    group: "original",
    sort: 0,
    use: "Hand the file to a designer or agency",
    format: "original",
    max_width: null,
    max_height: null,
    quality: null,
    crop_aspect: null,
    transform: null,
    active: true,
  },
  {
    name: "Social 4:5",
    slug: "social-4-5",
    group: "social",
    sort: 10,
    use: "Instagram and Facebook feed post",
    format: "jpg",
    max_width: 1080,
    max_height: 1350,
    quality: null,
    crop_aspect: "4:5",
    transform: "c_fill,g_auto,ar_4:5/c_limit,w_1080,h_1350,f_jpg,q_auto/cs_srgb",
    active: true,
  },
  {
    name: "Social square",
    slug: "social-square",
    group: "social",
    sort: 11,
    use: "Instagram grid, Facebook, LinkedIn, and X",
    format: "jpg",
    max_width: 1080,
    max_height: 1080,
    quality: null,
    crop_aspect: "1:1",
    transform: "c_fill,g_auto,ar_1:1/c_limit,w_1080,h_1080,f_jpg,q_auto/cs_srgb",
    active: true,
  },
  {
    name: "Story / Reel",
    slug: "story-reel",
    group: "social",
    sort: 12,
    use: "Instagram and Facebook Stories and Reels",
    format: "jpg",
    max_width: 1080,
    max_height: 1920,
    quality: null,
    crop_aspect: "9:16",
    transform: "c_fill,g_auto,ar_9:16/c_limit,w_1080,h_1920,f_jpg,q_auto/cs_srgb",
    active: true,
  },
  {
    name: "X post",
    slug: "x-post",
    group: "social",
    sort: 13,
    use: "An image for X",
    format: "jpg",
    max_width: 1200,
    max_height: 675,
    quality: null,
    crop_aspect: "16:9",
    transform: "c_fill,g_auto,ar_16:9/c_limit,w_1200,h_675,f_jpg,q_auto/cs_srgb",
    active: true,
  },
  {
    name: "Link / LinkedIn",
    slug: "link-linkedin",
    group: "social",
    sort: 14,
    use: "Blog, LinkedIn, and Facebook link preview",
    format: "jpg",
    max_width: 1200,
    max_height: 630,
    quality: null,
    crop_aspect: "1200:630",
    transform: "c_fill,g_auto,ar_1200:630/c_limit,w_1200,h_630,f_jpg,q_auto/cs_srgb",
    active: true,
  },
  {
    name: "Web large",
    slug: "web-large",
    group: "web",
    sort: 20,
    use: "Website, Canva, and general use",
    format: "jpg",
    max_width: 2560,
    max_height: 2560,
    quality: null,
    crop_aspect: null,
    transform: "c_limit,w_2560,h_2560/f_jpg,q_auto:good/cs_srgb",
    active: true,
  },
  {
    name: "16:9 HD",
    slug: "hd-16-9",
    group: "web",
    sort: 21,
    use: "Web hero, slides, or a YouTube thumbnail",
    format: "jpg",
    max_width: 1920,
    max_height: 1080,
    quality: null,
    crop_aspect: "16:9",
    transform: "c_fill,g_auto,ar_16:9/c_limit,w_1920,h_1080,f_jpg,q_auto:good/cs_srgb",
    active: true,
  },
  {
    name: "Email header",
    slug: "email-header",
    group: "web",
    sort: 22,
    use: "Newsletter or facility email banner",
    format: "jpg",
    max_width: 1200,
    max_height: null,
    quality: null,
    crop_aspect: null,
    transform: "c_limit,w_1200/f_jpg,q_auto/cs_srgb",
    active: true,
    replacesSlug: "email-small",
  },
  {
    name: "Small preview",
    slug: "small-preview",
    group: "web",
    sort: 23,
    use: "Slack, internal docs, or a quick look",
    format: "jpg",
    max_width: 640,
    max_height: 640,
    quality: null,
    crop_aspect: null,
    transform: "c_limit,w_640,h_640/f_jpg,q_auto/cs_srgb",
    active: true,
  },
  {
    name: "Print (300 DPI)",
    slug: "print-300",
    group: "print",
    sort: 30,
    use: "Flyers, posters, and office printing",
    format: "jpg",
    max_width: 3508,
    max_height: 3508,
    quality: 95,
    crop_aspect: null,
    transform: "c_limit,w_3508,h_3508/f_jpg,q_95/dn_300/cs_srgb",
    active: true,
  },
  {
    name: "Logo PNG",
    slug: "logo-png",
    group: "logo",
    sort: 40,
    use: "Logos and marks on any background",
    format: "png",
    max_width: 1000,
    max_height: 1000,
    quality: null,
    crop_aspect: null,
    transform: "c_limit,w_1000,h_1000/f_png/cs_srgb",
    active: true,
  },
  {
    name: "Meta ad 4:5",
    slug: "meta-ad-4-5",
    group: "social",
    sort: 15,
    use: "Facebook ad image",
    format: "jpg",
    max_width: 1440,
    max_height: 1800,
    quality: null,
    crop_aspect: "4:5",
    transform: "c_fill,g_auto,ar_4:5/c_limit,w_1440,h_1800,f_jpg,q_auto",
    active: false,
  },
];

export const PRINT_SIZE_NOTE = "For press printing, send the Original to your printer.";

export const SHAPE_PRESETS = [
  { id: "4:5", label: "4:5 portrait", width: 1080, height: 1350 },
  { id: "1:1", label: "Square", width: 1080, height: 1080 },
  { id: "9:16", label: "Story", width: 1080, height: 1920 },
  { id: "16:9", label: "16:9", width: 1920, height: 1080 },
  { id: "1200:630", label: "Link preview", width: 1200, height: 630 },
] as const;

export type SizeFit = "fill" | "limit";

export type PersonalSizeInput = {
  name: string;
  shape: string;
  width: number | null;
  height: number | null;
  format: DownloadFormat;
  fit: SizeFit;
};

export function pixelLine(preset: { max_width: number | null; max_height: number | null }): string | null {
  if (preset.max_width != null && preset.max_height != null) return `${preset.max_width}×${preset.max_height}`;
  if (preset.max_width != null) return `${preset.max_width} px wide`;
  if (preset.max_height != null) return `${preset.max_height} px tall`;
  return null;
}

function positivePixel(value: number | null | undefined): number | null {
  if (value == null || !Number.isInteger(value) || value < 1) return null;
  return value;
}

function aspectRatio(aspect: string | null | undefined): number | null {
  if (!aspect) return null;
  const match = /^(\d+):(\d+)$/.exec(aspect);
  if (!match) return null;
  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 1 || height < 1) return null;
  return width / height;
}

function pxPair(width: number, height: number): string {
  return `${width} × ${height} px`;
}

function nominalSize(maxWidth: number | null, maxHeight: number | null): string {
  if (maxWidth != null && maxHeight != null) return pxPair(maxWidth, maxHeight);
  if (maxWidth != null) return `${maxWidth} px wide`;
  if (maxHeight != null) return `${maxHeight} px tall`;
  return "Custom size";
}

/**
 * Pixels the download will actually produce. `c_limit` never enlarges a file,
 * so a small photo is "Comes out 523 × 654 px — your file is smaller".
 * Unknown source pixels fall back to the size's box.
 */
export function outputSizeLine(input: {
  format: string;
  maxWidth: number | null;
  maxHeight: number | null;
  cropAspect: string | null;
  sourceWidth?: number | null;
  sourceHeight?: number | null;
  graphic?: boolean;
}): string {
  const sourceWidth = positivePixel(input.sourceWidth);
  const sourceHeight = positivePixel(input.sourceHeight);
  if (input.format === "original") {
    if (sourceWidth && sourceHeight) return pxPair(sourceWidth, sourceHeight);
    return "Original file";
  }
  if (!sourceWidth || !sourceHeight) return nominalSize(input.maxWidth, input.maxHeight);

  // Same pixel math as the engine and Cloudinary (lib/image-geometry.ts): sides rounded to the
  // nearest pixel, the limiting side exact, the `g_auto` region rounded down. Photos crop to the
  // aspect (`g_auto`), then cap; graphics cap, then pad.
  const ratio = aspectRatio(input.cropAspect);
  const source = { width: sourceWidth, height: sourceHeight };
  const capOf = (size: { width: number; height: number }) => {
    const fit = fitInside(size, input.maxWidth ?? undefined, input.maxHeight ?? undefined);
    return fit.scale < 1 - 1e-9 ? { size: fit.out, scaled: true } : { size, scaled: false };
  };
  let out: { width: number; height: number };
  let scaled: boolean;
  if (ratio && input.graphic) {
    const capped = capOf(source);
    out = smallestBox(capped.size, ratio);
    scaled = capped.scaled;
  } else {
    const capped = capOf(ratio ? largestRegion(source, ratio, "auto") : source);
    out = capped.size;
    scaled = capped.scaled;
  }
  const { width, height } = out;
  const short =
    (input.maxWidth != null || input.maxHeight != null) &&
    !scaled &&
    ((input.maxWidth != null && width < input.maxWidth) || (input.maxHeight != null && height < input.maxHeight));
  if (short) return `Comes out ${pxPair(width, height)} — your file is smaller`;
  return pxPair(width, height);
}

export function builtinBySlug(slug: string): BuiltinSize | undefined {
  return BUILTIN_DOWNLOAD_SIZES.find((size) => size.slug === slug);
}

/** A size is hidden when the file is smaller than the size, so we never offer an upscale. Unknown pixels stay visible. */
export function sizeLargerThanSource(
  preset: { format: string; max_width: number | null; max_height: number | null; crop_aspect: string | null },
  width: number | null | undefined,
  height: number | null | undefined,
): boolean {
  if (preset.format === "original") return false;
  if (width == null || height == null || width < 1 || height < 1) return false;
  const tw = preset.max_width;
  const th = preset.max_height;
  if (tw == null && th == null) return false;
  if (preset.crop_aspect) {
    if (tw != null && width < tw) return true;
    if (th != null && height < th) return true;
    return false;
  }
  if (tw != null && th != null) return width < tw && height < th;
  if (tw != null) return width < tw;
  return height < (th ?? 0);
}

export type PersonalSizeOption = {
  id: string;
  name: string;
  format: DownloadFormat;
  max_width: number | null;
  max_height: number | null;
  crop_aspect: string | null;
  fit?: SizeFit | null;
  transform?: string | null;
  quality?: number | null;
};

export type MenuSize = {
  slug: string;
  name: string;
  format: DownloadFormat;
  use?: string | null;
  group?: string | null;
  sort?: number;
  max_width: number | null;
  max_height: number | null;
  quality?: number | null;
  crop_aspect: string | null;
  transform?: string | null;
  /** Known pixels are smaller than this size, so it cannot be picked. */
  oversized?: boolean;
};

export type MenuSection = {
  id: string;
  label: string;
  items: MenuSize[];
};

export function menuSizeFromPreset(preset: {
  name: string;
  slug: string;
  format: DownloadFormat;
  use?: string | null;
  use_line?: string | null;
  group?: string | null;
  menu_group?: string | null;
  sort?: number;
  sort_order?: number;
  max_width?: number | null;
  max_height?: number | null;
  quality?: number | null;
  crop_aspect?: string | null;
  transform?: string | null;
}): MenuSize {
  const builtin = builtinBySlug(preset.slug);
  return {
    slug: preset.slug,
    name: preset.name,
    format: preset.format,
    use: preset.use_line ?? preset.use ?? builtin?.use ?? null,
    group: preset.menu_group ?? preset.group ?? builtin?.group ?? null,
    sort: preset.sort_order ?? preset.sort ?? builtin?.sort ?? 0,
    max_width: preset.max_width !== undefined ? preset.max_width : (builtin?.max_width ?? null),
    max_height: preset.max_height !== undefined ? preset.max_height : (builtin?.max_height ?? null),
    quality: preset.quality !== undefined ? preset.quality : (builtin?.quality ?? null),
    crop_aspect: preset.crop_aspect !== undefined ? preset.crop_aspect : (builtin?.crop_aspect ?? null),
    transform: preset.transform !== undefined ? preset.transform : (builtin?.transform ?? null),
  };
}

export function menuSizeFromPersonal(size: PersonalSizeOption): MenuSize {
  return {
    slug: size.id,
    name: size.name,
    format: size.format,
    use: null,
    group: null,
    sort: 0,
    max_width: size.max_width,
    max_height: size.max_height,
    quality: size.quality ?? null,
    crop_aspect: size.crop_aspect,
    transform: size.transform ?? null,
  };
}

export function presetSpecFromMenu(item: MenuSize): DownloadPresetSpec {
  return {
    name: item.name,
    slug: item.slug,
    format: item.format,
    max_width: item.max_width,
    max_height: item.max_height,
    quality: item.quality ?? null,
    crop_aspect: item.crop_aspect,
    transform: item.transform ?? null,
  };
}

function groupRank(group: string | null | undefined, logoFirst: boolean): number {
  if (logoFirst && group === "logo") return 0;
  if (group === "original") return 1;
  if (group === "social") return 2;
  if (group === "web") return 3;
  if (group === "print") return 4;
  if (group === "logo") return 5;
  return 6;
}

export function menuSections(
  presets: readonly MenuSize[],
  subject: CropSubject & { width?: number | null; height?: number | null },
  personal: readonly MenuSize[] = [],
): MenuSection[] {
  const logoFirst = isGraphicForCrop(subject);
  const mark = (preset: MenuSize): MenuSize => ({
    ...preset,
    oversized: sizeLargerThanSource(preset, subject.width, subject.height),
  });
  const ordered = presets.map(mark).sort((a, b) => {
    const group = groupRank(a.group, logoFirst) - groupRank(b.group, logoFirst);
    if (group !== 0) return group;
    return (a.sort ?? 0) - (b.sort ?? 0) || a.name.localeCompare(b.name);
  });
  const sections: MenuSection[] = [];
  for (const item of ordered) {
    const id = (SIZE_GROUPS as readonly string[]).includes(item.group ?? "")
      ? (item.group as SizeGroup)
      : "custom";
    const label = id === "custom" ? "Other" : SIZE_GROUP_LABEL[id];
    const last = sections[sections.length - 1];
    if (last && last.id === id) last.items.push(item);
    else sections.push({ id, label, items: [item] });
  }
  const mine = personal.map(mark);
  if (mine.length > 0) sections.push({ id: "mine", label: "My sizes", items: mine });
  return sections;
}

const PERSONAL_FORMATS = new Set<DownloadFormat>(["jpg", "png", "webp"]);

export function parsePersonalSize(input: {
  name?: unknown;
  shape?: unknown;
  width?: unknown;
  height?: unknown;
  format?: unknown;
  fit?: unknown;
}): { ok: true; value: PersonalSizeInput & { crop_aspect: string | null; transform: string } } | { ok: false; error: string } {
  const name = String(input.name ?? "").trim().replace(/\s+/g, " ");
  if (!name || name.length > 80) return { ok: false, error: "Name must be 1–80 characters." };
  const format = String(input.format ?? "jpg").trim() as DownloadFormat;
  if (!PERSONAL_FORMATS.has(format)) return { ok: false, error: "Pick JPG, PNG, or WebP." };
  const shape = String(input.shape ?? "custom").trim();
  if (shape === "original") {
    const width = whole(input.width);
    if (width == null || width < 1 || width > 8000) {
      return { ok: false, error: "Width must be between 1 and 8000." };
    }
    return {
      ok: true,
      value: {
        name,
        shape,
        width,
        height: null,
        format,
        fit: "limit",
        crop_aspect: null,
        transform: `c_limit,w_${width}/f_${format}/cs_srgb`,
      },
    };
  }
  const known = SHAPE_PRESETS.find((item) => item.id === shape);
  const width = known ? known.width : whole(input.width);
  const height = known ? known.height : whole(input.height);
  if (!known && (width == null || height == null)) {
    return { ok: false, error: "Enter a width and a height, or pick a shape." };
  }
  if (width == null || height == null || width < 1 || height < 1 || width > 8000 || height > 8000) {
    return { ok: false, error: "Width and height must be between 1 and 8000." };
  }
  const fit = resolveFit(input.fit, known ? "fill" : "limit");
  const crop = fit === "fill" && known ? known.id : null;
  const transform =
    fit === "fill"
      ? `c_fill,g_auto,ar_${crop ?? `${width}:${height}`}/c_limit,w_${width},h_${height}/f_${format}/cs_srgb`
      : `c_limit,w_${width},h_${height}/f_${format}/cs_srgb`;
  return {
    ok: true,
    value: { name, shape, width, height, format, fit, crop_aspect: crop, transform },
  };
}

export type OneOffDownload = {
  width: number;
  height: number | null;
  fit: "fill" | "fit";
  format: DownloadFormat;
  transform: string;
  note: string;
};

/** One-off download query. Bounds pixels and format. Never accepts a raw transform. */
export function parseOneOffDownload(input: {
  w?: unknown;
  h?: unknown;
  fit?: unknown;
  fmt?: unknown;
}): { ok: true; value: OneOffDownload } | { ok: false; error: string } {
  const format = String(input.fmt ?? "").trim().toLowerCase() as DownloadFormat;
  if (!PERSONAL_FORMATS.has(format)) return { ok: false, error: "Pick JPG, PNG, or WebP." };
  const width = whole(input.w);
  if (width == null || width < 1 || width > 8000) {
    return { ok: false, error: "Width must be between 1 and 8000." };
  }
  const heightText = String(input.h ?? "").trim();
  const height = heightText === "" ? null : whole(input.h);
  if (heightText !== "" && (height == null || height < 1 || height > 8000)) {
    return { ok: false, error: "Height must be between 1 and 8000." };
  }
  const fitText = String(input.fit ?? "").trim().toLowerCase();
  if (!fitText && height == null) {
    return {
      ok: true,
      value: {
        width,
        height: null,
        fit: "fit",
        format,
        transform: `c_limit,w_${width}/f_${format}/cs_srgb`,
        note: `custom ${width} wide`,
      },
    };
  }
  if (fitText !== "fill" && fitText !== "fit") {
    return { ok: false, error: "Choose crop to fill or fit the whole image." };
  }
  if (height == null) return { ok: false, error: "Enter a width and a height." };
  const transform =
    fitText === "fill"
      ? `c_fill,g_auto,ar_${width}:${height}/c_limit,w_${width},h_${height}/f_${format}/cs_srgb`
      : `c_limit,w_${width},h_${height}/f_${format}/cs_srgb`;
  return {
    ok: true,
    value: {
      width,
      height,
      fit: fitText,
      format,
      transform,
      note: `custom ${width}x${height}`,
    },
  };
}

function resolveFit(value: unknown, fallback: SizeFit): SizeFit {
  const text = String(value ?? "").trim().toLowerCase();
  if (text === "fill") return "fill";
  if (text === "limit" || text === "fit") return "limit";
  return fallback;
}

function whole(value: unknown): number | null {
  const text = String(value ?? "").trim();
  if (!/^\d+$/.test(text)) return null;
  return Number(text);
}
