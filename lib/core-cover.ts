/**
 * Core kit cover preference.
 *
 * two-color SVG → SVG → two-color/Black raster → other raster.
 * Never .ai / .pdf / .eps / postscript as cover.
 */

import { isSvgMime } from "./core-download";

export type CoverCandidate = {
  id: string;
  filename: string;
  mime_type: string;
  label?: string;
};

const PRINT_EXTS = new Set([".ai", ".pdf", ".eps", ".ps"]);
const RASTER_EXTS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".tif", ".tiff"]);

function extOf(filename: string): string {
  const i = filename.lastIndexOf(".");
  return i >= 0 ? filename.slice(i).toLowerCase() : "";
}

function haystack(c: CoverCandidate): string {
  return `${c.filename} ${c.label ?? ""}`.toLowerCase().replace(/[_-]+/g, " ");
}

export function isPrintVector(mime: string, filename: string): boolean {
  if (PRINT_EXTS.has(extOf(filename))) return true;
  const m = mime.toLowerCase();
  return m.includes("pdf") || m.includes("postscript") || m.includes("illustrator") || m.includes("eps");
}

export function isRasterImage(mime: string, filename: string): boolean {
  const m = mime.toLowerCase();
  if (m === "image/png" || m === "image/jpeg" || m === "image/jpg" || m === "image/webp" || m === "image/gif" || m === "image/tiff") {
    return true;
  }
  return RASTER_EXTS.has(extOf(filename));
}

export function isTwoColorNamed(c: CoverCandidate): boolean {
  const h = haystack(c);
  return /\btwo\s*colou?rs?\b|\b2\s*colou?rs?\b|\bfull\s*colou?rs?\b|\bmulti\s*colou?rs?\b/.test(h);
}

export function isPdfFile(mime: string, filename: string): boolean {
  if (/\.pdf$/i.test(filename)) return true;
  return mime.toLowerCase().includes("pdf");
}

/** Studio Full color: raster for PNG/JPEG, SVG if that's the two-color source, PDF for print. */
export function pickTwoColorSources<T extends CoverCandidate>(items: T[]): {
  preview: T | null;
  raster: T | null;
  svg: T | null;
  pdf: T | null;
} {
  const two = items.filter(isTwoColorNamed);
  const svg = two.find((v) => isSvgMime(v.mime_type, v.filename)) ?? null;
  const rasters = two.filter(
    (v) => isRasterImage(v.mime_type, v.filename) && !isPrintVector(v.mime_type, v.filename),
  );
  const raster =
    rasters.find((v) => /\.png$/i.test(v.filename) || v.mime_type.toLowerCase() === "image/png") ??
    rasters[0] ??
    null;
  const pdf = two.find((v) => isPdfFile(v.mime_type, v.filename)) ?? null;
  return { preview: raster ?? svg ?? pdf, raster, svg, pdf };
}

export function isDarkNamed(c: CoverCandidate): boolean {
  return /\b(dark|maroon|burgundy|burgandy)\b/.test(haystack(c));
}

export function isBlackNamed(c: CoverCandidate): boolean {
  return /\bblack\b/.test(haystack(c));
}

/** Lower is better. Print vectors last. */
export function coverScore(c: CoverCandidate): number {
  if (isPrintVector(c.mime_type, c.filename)) return 90;
  const svg = isSvgMime(c.mime_type, c.filename);
  const raster = isRasterImage(c.mime_type, c.filename);
  const two = isTwoColorNamed(c);
  if (svg && two) return 0;
  if (svg) return 1;
  if (raster && two) return 2;
  if (raster && isBlackNamed(c)) return 3;
  if (raster && isDarkNamed(c)) return 4;
  if (raster) return 5;
  return 50;
}

export function compareCoverPreference(a: CoverCandidate, b: CoverCandidate): number {
  return coverScore(a) - coverScore(b) || a.filename.localeCompare(b.filename) || a.id.localeCompare(b.id);
}

export function sortByCoverPreference<T extends CoverCandidate>(items: T[]): T[] {
  return [...items].sort(compareCoverPreference);
}

export function pickCoverAssetId(items: CoverCandidate[]): string | null {
  if (items.length === 0) return null;
  return sortByCoverPreference(items)[0]?.id ?? null;
}

export function isForbiddenCover(c: CoverCandidate): boolean {
  return isPrintVector(c.mime_type, c.filename);
}
