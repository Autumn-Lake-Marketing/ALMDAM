import "server-only";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { FontFile, TemplateArt } from "./brand-template-html";
import type { CorporateArt } from "./brand-template-rules";
import { ALMDAM_ORIGIN } from "./notification-rules";

/**
 * Fonts and fixed brand art for brand templates. The browser preview loads them by URL from
 * /brand; server renders inline them as data: URIs so headless Chromium never goes to the network.
 * next.config.ts traces public/brand/** into the render route.
 */

const PUBLIC = join(process.cwd(), "public");

const FIGTREE: readonly { weight: FontFile["weight"]; path: string }[] = [
  { weight: 300, path: "/brand/fonts/figtree-300.woff2" },
  { weight: 400, path: "/brand/fonts/figtree-400.woff2" },
  { weight: 500, path: "/brand/fonts/figtree-500.woff2" },
  { weight: 600, path: "/brand/fonts/figtree-600.woff2" },
];

/**
 * TODO(brand fonts): the designs use Proxima Nova (Light, Regular, Medium, Semibold) and the
 * "Keep Good Going" script. Neither file was in the Brand Refresh download, and the Adobe Fonts
 * desktop licence does not cover embedding in server-made PDFs. Once Marketing confirms a licence
 * that allows server-side PDF embedding, put the files in brand-fonts/ (repo root, not public/, so
 * they are never served) with these names and they are used ahead of Figtree in PDF and PNG
 * downloads. The browser preview keeps Figtree. The script tagline is vector art, not a font.
 */
const LICENSED_DIR = join(process.cwd(), "brand-fonts");
const PROXIMA: readonly { weight: FontFile["weight"]; file: string }[] = [
  { weight: 300, file: "ProximaNova-Light.otf" },
  { weight: 400, file: "ProximaNova-Regular.otf" },
  { weight: 500, file: "ProximaNova-Medium.otf" },
  { weight: 600, file: "ProximaNova-Semibold.otf" },
];

const ART = {
  tagline: { path: "/brand/templates/keep-good-going.svg", type: "image/svg+xml" },
  taglineVertical: { path: "/brand/templates/keep-good-going-vertical.svg", type: "image/svg+xml" },
  taglineEmail: { path: "/brand/templates/keep-good-going-email.png", type: "image/png" },
  awards: { path: "/brand/templates/signature-awards.png", type: "image/png" },
  taglineSand: { path: "/brand/templates/keep-good-going-sand.svg", type: "image/svg+xml" },
  alhHorizontal: { path: "/brand/templates/alh-horizontal.svg", type: "image/svg+xml" },
  leaves: { path: "/brand/templates/card-leaves.svg", type: "image/svg+xml" },
  envelopeTree: { path: "/brand/templates/envelope-tree.svg", type: "image/svg+xml" },
} as const;

type ArtKey = keyof typeof ART;
const ART_KEYS = Object.keys(ART) as ArtKey[];

function artMap(value: (key: ArtKey) => string): TemplateArt {
  return Object.fromEntries(ART_KEYS.map((key) => [key, value(key)])) as TemplateArt;
}

const dataCache = new Map<string, string>();

function dataUri(absPath: string, type: string): string {
  const hit = dataCache.get(absPath);
  if (hit) return hit;
  const uri = `data:${type};base64,${readFileSync(absPath).toString("base64")}`;
  dataCache.set(absPath, uri);
  return uri;
}

/** Fonts for the browser preview (by URL). */
export function previewFontFiles(): FontFile[] {
  return FIGTREE.map((f) => ({ family: "ALH Figtree", weight: f.weight, src: f.path, format: "woff2" }));
}

/** Fonts for server renders, inlined. Licensed Proxima Nova files are added when present. */
export function renderFontFiles(): FontFile[] {
  const files: FontFile[] = FIGTREE.map((f) => ({
    family: "ALH Figtree",
    weight: f.weight,
    src: dataUri(join(PUBLIC, f.path), "font/woff2"),
    format: "woff2",
  }));
  for (const f of PROXIMA) {
    const abs = join(LICENSED_DIR, f.file);
    if (!existsSync(abs)) continue;
    files.push({ family: "ALH Brand Sans", weight: f.weight, src: dataUri(abs, "font/otf"), format: "opentype" });
  }
  return files;
}

/** Art for the on-page preview: same-site paths. */
export function previewArt(): TemplateArt {
  return artMap((key) => ART[key].path);
}

/** Art for a copied email signature: full production URLs, so the reader's mail app can load them. */
export function emailArt(): TemplateArt {
  return artMap((key) => `${ALMDAM_ORIGIN}${ART[key].path}`);
}

/** Art for server renders, inlined. */
export function renderArt(): TemplateArt {
  return artMap((key) => dataUri(join(PUBLIC, ART[key].path), ART[key].type));
}

/**
 * The designer's own Corporate marks, traced from the PDFs (vector, orange #f36329). Size is the
 * SVG viewBox, which is the inked box. Business cards and envelopes use these for Corporate.
 */
export const CORPORATE_ART: Record<CorporateArt, { path: string; width: number; height: number }> = {
  // AUTUMN LAKE / HEALTHCARE from the Corporate_BC_Example back.
  wordmark: { path: "/brand/templates/card-wordmark.svg", width: 137.356, height: 23.812 },
  // Tree and wordmark (AL_SingleColor_Secondary_Horizontal) from the card front and the envelope.
  horizontal: { path: "/brand/templates/alh-horizontal.svg", width: 107.942, height: 17.008 },
};

export function publicFileText(path: string): string {
  return readFileSync(join(PUBLIC, path), "utf8");
}

/** The corporate stacked logo shipped with the app, for signatures when Core has no Corporate kit yet. */
export const CORPORATE_STACKED_FALLBACK = {
  path: "/brand/logo-stacked.png",
  url: `${ALMDAM_ORIGIN}/brand/logo-stacked.png`,
} as const;

export function publicFileDataUri(path: string, type: string): string {
  return dataUri(join(PUBLIC, path), type);
}
