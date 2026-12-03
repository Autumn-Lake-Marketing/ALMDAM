/** Mono-master pick + RGBA recolor for Core swatches when there is no SVG tint path. */

import {
  isBlackNamed,
  isPrintVector,
  isRasterImage,
  isTwoColorNamed,
  pickTwoColorSources,
  type CoverCandidate,
} from "./core-cover";
import { isSvgMime } from "./core-download";
import { BRAND_SWATCHES, hexToRgb, type BrandSwatchId } from "./svg-tint";
import type { MediaUrls } from "./media";

export type MonoCandidate = CoverCandidate & {
  cloudinary_url?: string;
};

function haystack(c: CoverCandidate): string {
  return `${c.filename} ${c.label ?? ""}`.toLowerCase().replace(/[_-]+/g, " ");
}

export function isLightNamed(c: CoverCandidate): boolean {
  return /\b(white|light)\b/.test(haystack(c));
}

export function isOrangeNamed(c: CoverCandidate): boolean {
  return /\borange\b/.test(haystack(c));
}

export function isMaroonNamed(c: CoverCandidate): boolean {
  return /\b(maroon|burgundy|burgandy)\b/.test(haystack(c));
}

export function isMonoNamed(c: CoverCandidate): boolean {
  return isBlackNamed(c) || /\bmono\b/.test(haystack(c));
}

/** Uploaded file that already is this brand color (skip print vectors). */
export function uploadedForSwatch<T extends CoverCandidate>(
  variants: T[],
  id: BrandSwatchId,
): T | undefined {
  const hits = variants.filter((v) => {
    if (isPrintVector(v.mime_type, v.filename)) return false;
    if (isTwoColorNamed(v)) return false;
    const h = haystack(v);
    if (id === "black") return /\bblack\b/.test(h);
    if (id === "white") return /\bwhite\b/.test(h) || /\blight\b/.test(h);
    if (id === "orange") return /\borange\b/.test(h);
    return /\bmaroon\b/.test(h) || /\bburgundy\b/.test(h) || /\bburgandy\b/.test(h);
  });
  return hits.find((v) => isSvgMime(v.mime_type, v.filename)) ?? hits[0];
}

function usablePreviewFile(c: CoverCandidate): boolean {
  if (isPrintVector(c.mime_type, c.filename)) return false;
  return isSvgMime(c.mime_type, c.filename) || isRasterImage(c.mime_type, c.filename);
}

function chromaticOrComposite(c: CoverCandidate): boolean {
  return isLightNamed(c) || isOrangeNamed(c) || isMaroonNamed(c) || isTwoColorNamed(c);
}

function monoRank(c: CoverCandidate): number {
  // SVG first (quality), then raster.
  return isSvgMime(c.mime_type, c.filename) ? 0 : 1;
}

/**
 * Black / mono file to recolor. Prefers a black-named SVG, then black PNG,
 * then a non-chromatic raster as a last resort (“darkest” without pixel stats).
 */
export function pickMonoMaster<T extends CoverCandidate>(variants: T[]): T | undefined {
  const usable = variants.filter(usablePreviewFile);
  const named = usable.filter(isMonoNamed);
  const pool = named.length > 0 ? named : usable.filter((v) => isRasterImage(v.mime_type, v.filename) && !chromaticOrComposite(v));
  if (pool.length === 0) return undefined;
  return [...pool].sort(
    (a, b) =>
      monoRank(a) - monoRank(b) ||
      a.filename.localeCompare(b.filename) ||
      a.id.localeCompare(b.id),
  )[0];
}

export function canSvgTint(tintable: boolean, masterSvgAssetId: string | null | undefined): boolean {
  return Boolean(tintable && masterSvgAssetId);
}

export function studioColorLabel(id: BrandSwatchId): string {
  if (id === "orange") return "Orange";
  return BRAND_SWATCHES.find((s) => s.id === id)?.label ?? id;
}

export type StudioColorChoice = {
  id: BrandSwatchId | "original" | "full";
  label: string;
  hex: string | null;
  variantKey: string;
  svg: boolean;
  kind: "swatch" | "uploaded";
  /** Server-signed display URLs of the file this choice shows (null for SVG tint swatches). */
  media: MediaUrls | null;
  mime: string | null;
  filename: string | null;
  svgVariantKey?: string;
  pdfVariantKey?: string;
};

export function studioColorChoices(
  variants: (CoverCandidate & { media?: MediaUrls })[],
  opts: { tintable: boolean; masterSvgAssetId: string | null },
): StudioColorChoice[] {
  const svgTint = canSvgTint(opts.tintable, opts.masterSvgAssetId);
  const mono = pickMonoMaster(variants);
  const choices: StudioColorChoice[] = [];
  const two = pickTwoColorSources(variants);
  if (two.preview) {
    const preview = two.preview;
    choices.push({
      id: "full",
      label: "Full color",
      hex: null,
      variantKey: `uploaded:${preview.id}`,
      svg: Boolean(two.svg) || isSvgMime(preview.mime_type, preview.filename),
      kind: "uploaded",
      media: preview.media ?? null,
      mime: preview.mime_type,
      filename: preview.filename,
      svgVariantKey:
        two.svg && two.svg.id !== preview.id ? `uploaded:${two.svg.id}` : undefined,
      pdfVariantKey: two.pdf ? `uploaded:${two.pdf.id}` : undefined,
    });
  }
  for (const s of BRAND_SWATCHES) {
    if (svgTint) {
      choices.push({
        id: s.id,
        label: studioColorLabel(s.id),
        hex: s.hex,
        variantKey: `swatch:${s.hex}`,
        svg: true,
        kind: "swatch",
        media: null,
        mime: null,
        filename: null,
      });
      continue;
    }
    const uploaded = uploadedForSwatch(variants, s.id);
    if (uploaded) {
      choices.push({
        id: s.id,
        label: studioColorLabel(s.id),
        hex: s.hex,
        variantKey: `uploaded:${uploaded.id}`,
        svg: isSvgMime(uploaded.mime_type, uploaded.filename),
        kind: "uploaded",
        media: uploaded.media ?? null,
        mime: uploaded.mime_type,
        filename: uploaded.filename,
      });
      continue;
    }
    if (mono) {
      choices.push({
        id: s.id,
        label: studioColorLabel(s.id),
        hex: s.hex,
        variantKey: `swatch:${s.hex}`,
        svg: isSvgMime(mono.mime_type, mono.filename),
        kind: "swatch",
        media: mono.media ?? null,
        mime: mono.mime_type,
        filename: mono.filename,
      });
    }
  }
  if (choices.length === 0) {
    const original = variants.find((v) => !isPrintVector(v.mime_type, v.filename)) ?? variants[0];
    if (original) {
      choices.push({
        id: "original",
        label: original.label || "Original",
        hex: null,
        variantKey: `uploaded:${original.id}`,
        svg: isSvgMime(original.mime_type, original.filename),
        kind: "uploaded",
        media: original.media ?? null,
        mime: original.mime_type,
        filename: original.filename,
      });
    }
  }
  return choices;
}

/** Recolor opaque ink to `hex`, keeping coverage from luminance × alpha. */
export function recolorRgba(data: Uint8Array | Uint8ClampedArray, hex: string): void {
  const rgb = hexToRgb(hex);
  if (!rgb) return;
  for (let i = 0; i + 3 < data.length; i += 4) {
    const ink = 1 - (data[i] + data[i + 1] + data[i + 2]) / 765;
    data[i] = rgb.r;
    data[i + 1] = rgb.g;
    data[i + 2] = rgb.b;
    data[i + 3] = Math.round(data[i + 3] * ink);
  }
}
