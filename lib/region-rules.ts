/**
 * Regions (Nov 24, 2026): an admin-kept list that uploads can be assigned to, alongside
 * facilities. Pure and browser-safe. Database code is in lib/regions.ts.
 */

export type Region = { id: string; name: string };

export const REGION_NAME_MAX = 80;
/** At most this many regions on one link or one upload. */
export const REGION_IDS_MAX = 50;

export const REGIONS_MIGRATION = "20261124120000_regions.sql";
export const REGIONS_UNAVAILABLE_MESSAGE =
  "Regions are not in the database yet. Apply the 20261124120000_regions.sql migration, then try again.";
export const REGION_NAME_TAKEN = "A region with that name already exists.";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Trimmed, inner runs of spaces read as one. Null when empty or too long. */
export function normalizeRegionName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.replace(/\s+/g, " ").trim();
  if (!name || name.length > REGION_NAME_MAX) return null;
  return name;
}

export function regionNameError(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) return "Enter a region name.";
  if (normalizeRegionName(value) == null) return `Keep region names to ${REGION_NAME_MAX} characters.`;
  return null;
}

/** Region ids from a request body: an array of uuids (or one comma list), once each, capped. */
export function parseRegionIds(raw: unknown): string[] {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : [];
  const out: string[] = [];
  for (const item of list) {
    const id = String(item ?? "").trim().toLowerCase();
    if (UUID_RE.test(id) && !out.includes(id)) out.push(id);
    if (out.length >= REGION_IDS_MAX) break;
  }
  return out;
}

/** Link regions first, then the visitor's or uploader's picks, once each. */
export function mergeRegionIds(...lists: readonly (readonly string[])[]): string[] {
  return parseRegionIds(lists.flat());
}

export function sortRegions<T extends Region>(regions: readonly T[]): T[] {
  return [...regions].sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id));
}
