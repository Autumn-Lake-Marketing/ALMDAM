/** Unicolor rewrite of SVG fills/strokes for Core generate (no free picker). */

export const BRAND_SWATCHES = [
  { id: "black", label: "Black", hex: "#000000" },
  { id: "white", label: "White", hex: "#FFFFFF" },
  { id: "orange", label: "Autumn Lake Orange", hex: "#ff6800" },
  { id: "maroon", label: "Maroon", hex: "#751c1b" },
] as const;

export type BrandSwatchId = (typeof BRAND_SWATCHES)[number]["id"];

const HEX6 = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i;

export function normalizeHex(hex: string): string {
  const raw = hex.trim();
  if (!HEX6.test(raw)) return "";
  let body = raw.slice(1).toLowerCase();
  if (body.length === 3) {
    body = body
      .split("")
      .map((c) => c + c)
      .join("");
  }
  return `#${body}`;
}

export function brandSwatchByHex(hex: string): (typeof BRAND_SWATCHES)[number] | null {
  const n = normalizeHex(hex);
  if (!n) return null;
  return BRAND_SWATCHES.find((s) => s.hex.toLowerCase() === n) ?? null;
}

export function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const n = normalizeHex(hex);
  if (!n) return null;
  return {
    r: parseInt(n.slice(1, 3), 16),
    g: parseInt(n.slice(3, 5), 16),
    b: parseInt(n.slice(5, 7), 16),
  };
}

function isPaintNone(value: string): boolean {
  const v = value.trim().toLowerCase();
  return v === "" || v === "none" || v === "transparent" || v === "rgba(0,0,0,0)";
}

function isUrlPaint(value: string): boolean {
  return /^\s*url\(/i.test(value);
}

const PAINT_ATTRS = "fill|stroke|stop-color|color|flood-color|lighting-color|solid-color";

function replacePaintValue(value: string, hex: string): string {
  if (isPaintNone(value) || isUrlPaint(value)) return value;
  return hex;
}

/** Flatten painted fills/strokes/stops to one swatch. Leaves none/transparent and url() paints. */
export function tintSvg(svg: string, hex: string): string {
  const color = normalizeHex(hex);
  if (!color || !svg.includes("<")) return svg;

  let out = svg.replace(
    new RegExp(`\\s(${PAINT_ATTRS})="([^"]*)"`, "gi"),
    (_m, attr: string, val: string) => ` ${attr}="${replacePaintValue(val, color)}"`,
  );
  out = out.replace(
    new RegExp(`\\s(${PAINT_ATTRS})='([^']*)'`, "gi"),
    (_m, attr: string, val: string) => ` ${attr}='${replacePaintValue(val, color)}'`,
  );

  out = out.replace(/\sstyle="([^"]*)"/gi, (_m, css: string) => ` style="${tintCss(css, color)}"`);
  out = out.replace(/\sstyle='([^']*)'/gi, (_m, css: string) => ` style='${tintCss(css, color)}'`);
  out = out.replace(/<style\b([^>]*)>([\s\S]*?)<\/style>/gi, (_m, attrs: string, css: string) => {
    return `<style${attrs}>${tintCss(css, color)}</style>`;
  });

  if (!/\s(fill|style)=/i.test(out.slice(0, out.indexOf(">") + 1))) {
    out = out.replace(/<svg\b/i, `<svg fill="${color}"`);
  }
  return out;
}

function tintCss(css: string, hex: string): string {
  return css.replace(
    /(fill|stroke|stop-color|color|flood-color|lighting-color)\s*:\s*([^;}{]+)/gi,
    (_m, prop: string, val: string) => `${prop}:${replacePaintValue(val, hex)}`,
  );
}

const SVG_TAG = /<svg\b[^>]*>/i;
const VIEWBOX = /viewBox\s*=\s*["']\s*([0-9.+-eE]+)\s+([0-9.+-eE]+)\s+([0-9.+-eE]+)\s+([0-9.+-eE]+)\s*["']/i;
const ATTR_W = /\swidth\s*=\s*["'][^"']*["']/i;
const ATTR_H = /\sheight\s*=\s*["'][^"']*["']/i;

export function svgAspect(svg: string): number | null {
  const tag = svg.match(SVG_TAG)?.[0] ?? "";
  const vb = tag.match(VIEWBOX) ?? svg.match(VIEWBOX);
  if (!vb) return null;
  const w = Number(vb[3]);
  const h = Number(vb[4]);
  if (!Number.isFinite(w) || !Number.isFinite(h) || w <= 0 || h <= 0) return null;
  return w / h;
}

const SIZE_ATTR = (name: "width" | "height") => new RegExp(`\\s${name}\\s*=\\s*["']\\s*([^"']*?)\\s*["']`, "i");

/**
 * The size a raster copy of this SVG starts from (its root width and height in px, or its viewBox
 * when they are missing or a percentage), as Cloudinary draws it before any resize: cut down to
 * whole pixels (Nov 16, 2026: `AL_Tagline_Orange.svg`, viewBox 1551.98 × 245.86, is 1551 × 245 on
 * Cloudinary; librsvg rounds it to 1552 × 246). The image engine cuts its picture to this size.
 * Null for other units (pt, mm, …) or no size at all.
 */
export function svgNominalSize(svg: string): { width: number; height: number } | null {
  const tag = svg.match(SVG_TAG)?.[0] ?? "";
  if (!tag) return null;
  const read = (name: "width" | "height"): number | "auto" | null => {
    const raw = tag.match(SIZE_ATTR(name))?.[1];
    if (raw == null || raw === "" || raw.endsWith("%")) return "auto";
    const px = /^([0-9]*\.?[0-9]+)(px)?$/i.exec(raw);
    return px ? Number(px[1]) : null;
  };
  const width = read("width");
  const height = read("height");
  if (width === null || height === null) return null;
  if (typeof width === "number" && typeof height === "number") {
    return width >= 1 && height >= 1 ? { width: whole(width), height: whole(height) } : null;
  }
  const vb = tag.match(VIEWBOX);
  const vbW = Number(vb?.[3]);
  const vbH = Number(vb?.[4]);
  if (!(vbW > 0) || !(vbH > 0)) return null;
  // One side given: the other follows the viewBox's shape.
  if (typeof width === "number" && width > 0) return { width: whole(width), height: whole((width * vbH) / vbW) };
  if (typeof height === "number" && height > 0) return { width: whole((height * vbW) / vbH), height: whole(height) };
  return { width: whole(vbW), height: whole(vbH) };
}

/** A side cut down to a whole pixel (never below 1). */
function whole(value: number): number {
  return Math.max(1, Math.floor(value + 1e-9));
}

/** Set explicit px width/height on the root <svg>, preserving viewBox AR. */
export function sizeSvg(svg: string, width: number, height: number): string {
  const tag = svg.match(SVG_TAG);
  if (!tag) return svg;
  let next = tag[0];
  if (ATTR_W.test(next)) next = next.replace(ATTR_W, ` width="${width}"`);
  else next = next.replace(/<svg\b/i, `<svg width="${width}"`);
  if (ATTR_H.test(next)) next = next.replace(ATTR_H, ` height="${height}"`);
  else next = next.replace(/<svg\b/i, `<svg height="${height}"`);
  return svg.replace(SVG_TAG, next);
}
