/**
 * Branding cards in Library search (decisions of Oct 25, 2026, item 4). Pure: no database.
 *
 * When the search words match a facility or Branding, the Library shows that facility's logos as
 * cards above the files: one card per main layout, in this order, only the layouts the kit has,
 * at most five. Each card shows the logo in full color and opens the facility's brand page with
 * that layout picked (coreAssetBrandHref: /branding/brand/<kit id>?layout=<slug>). Other layouts (Icon, Tagline, ...)
 * and other kits are behind the "See all" tile, which opens the Branding type with the same words.
 *
 * Whose logos (Oct 27, 2026, item 2): a facility the words name wins; otherwise the person's own
 * facility (the facility on their profile, through its kit); otherwise the corporate Autumn Lake
 * logos. The most downloaded kit is only a last tie-break, so one busy facility (Windsor) is no
 * longer everyone's default.
 */

import { isPrintVector, isRasterImage, isTwoColorNamed, type CoverCandidate } from "./core-cover";
import { isSvgMime } from "./core-download";
import { coreSectionId } from "./core-sections";

export const MAIN_BRANDING_LAYOUTS = [
  "Stacked",
  "Horizontal",
  "Secondary Stacked",
  "Secondary Horizontal",
  "Digital",
] as const;

export type MainBrandingLayout = (typeof MAIN_BRANDING_LAYOUTS)[number];

export function isMainBrandingLayout(layout: string): layout is MainBrandingLayout {
  return (MAIN_BRANDING_LAYOUTS as readonly string[]).includes(layout);
}

/** One core asset (kit + layout) that matches every search word. */
export type BrandingMatchRow = {
  id: string;
  kit_id: string;
  kit_name: string;
  layout: string;
  /** The whole search text is in the kit's name (or the facility it belongs to). */
  kit_phrase: boolean;
  /** Downloads of the kit's files in the last 90 days. */
  kit_downloads: number;
  /** The kit is the one for the facility on the searcher's profile (item 2). */
  own_facility?: boolean;
};

/** Every Corporate kit ("Corporate · Stacked", "Corporate · Horizontal", ...) is one brand. */
export const CORPORATE_BRAND = "corporate";

/** The brand a kit's logos belong to: its kit, or the one corporate brand for every Corporate kit. */
export function brandOf(row: Pick<BrandingMatchRow, "kit_id" | "kit_name">): string {
  return coreSectionId(row.kit_name) === "corporate" ? CORPORATE_BRAND : `kit:${row.kit_id}`;
}

/**
 * How a brand ranks for this search, lower is better: a facility the whole search text names (0),
 * the searcher's own facility (1), the corporate logos (2), any other (3). Ties go to the most
 * downloaded lately, then by name.
 */
function brandRank(row: BrandingMatchRow & { brand: string }): number {
  if (row.kit_phrase) return 0;
  if (row.own_facility) return 1;
  if (row.brand === CORPORATE_BRAND) return 2;
  return 3;
}

/**
 * The brand whose logos become cards: among brands with at least one main layout that matches, the
 * best by brandRank (a facility the words name, then the searcher's own facility, then Corporate),
 * then the most downloaded lately, then by name. Its main layouts, in MAIN_BRANDING_LAYOUTS order
 * (Corporate's from its kits together). Empty when no main layout matches.
 */
export function pickBrandingCards(rows: readonly BrandingMatchRow[]): BrandingMatchRow[] {
  const main = rows.filter((row) => isMainBrandingLayout(row.layout)).map((row) => ({ ...row, brand: brandOf(row) }));
  if (main.length === 0) return [];
  const brands = new Map<string, BrandingMatchRow & { brand: string }>();
  for (const row of main) {
    const seen = brands.get(row.brand);
    // A brand counts as named, own, or as popular as its best kit.
    brands.set(
      row.brand,
      seen
        ? {
            ...seen,
            kit_phrase: seen.kit_phrase || row.kit_phrase,
            own_facility: Boolean(seen.own_facility || row.own_facility),
            kit_downloads: Math.max(seen.kit_downloads, row.kit_downloads),
          }
        : row,
    );
  }
  const best = [...brands.values()].sort(
    (a, b) =>
      brandRank(a) - brandRank(b) ||
      b.kit_downloads - a.kit_downloads ||
      a.kit_name.localeCompare(b.kit_name, undefined, { sensitivity: "base" }) ||
      a.kit_id.localeCompare(b.kit_id),
  )[0];
  if (!best) return [];
  const order = (layout: string) => MAIN_BRANDING_LAYOUTS.indexOf(layout as MainBrandingLayout);
  const seen = new Set<string>();
  return main
    .filter((row) => row.brand === best.brand)
    .sort((a, b) => order(a.layout) - order(b.layout) || a.kit_name.localeCompare(b.kit_name) || a.id.localeCompare(b.id))
    .filter((row) => (seen.has(row.layout) ? false : (seen.add(row.layout), true)))
    .slice(0, MAIN_BRANDING_LAYOUTS.length)
    .map((row) => {
      const { brand, ...rest } = row;
      void brand;
      return rest;
    });
}

/**
 * How well a version shows "the logo in full color" on a card, lower is better: full-color
 * (two-color) SVG, then full-color PNG or other picture, then any SVG, then any PNG or picture.
 * Print files (PDF, AI, EPS) are never a card picture (Infinity).
 */
export function fullColorCoverScore(c: CoverCandidate): number {
  if (isPrintVector(c.mime_type, c.filename)) return Number.POSITIVE_INFINITY;
  const svg = isSvgMime(c.mime_type, c.filename);
  const raster = isRasterImage(c.mime_type, c.filename);
  if (!svg && !raster) return Number.POSITIVE_INFINITY;
  const full = isTwoColorNamed(c);
  const png = /\.png$/i.test(c.filename) || c.mime_type.toLowerCase() === "image/png";
  if (full && svg) return 0;
  if (full && png) return 1;
  if (full) return 2;
  if (svg) return 3;
  if (png) return 4;
  return 5;
}

/** The version a Branding card shows, or null when none can be shown. */
export function pickFullColorCover<T extends CoverCandidate>(versions: readonly T[]): T | null {
  let best: T | null = null;
  let bestScore = Number.POSITIVE_INFINITY;
  for (const version of versions) {
    const score = fullColorCoverScore(version);
    if (score < bestScore) {
      best = version;
      bestScore = score;
    }
  }
  return best;
}
