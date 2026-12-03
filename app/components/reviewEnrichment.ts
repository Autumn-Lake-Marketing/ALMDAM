import { tagsWithTyped } from "@/lib/tag-input-rules";

/**
 * Enrichment fields on /review and /assets/[id] (per-row editor, bulk bar, detail).
 *
 * To add a future tag/label type: append a field here, render it in
 * EnrichmentFields, and persist the new key in applyReview / bulkEnrichAssets.
 * Not a plugin framework.
 */
export const ENRICHMENT_FIELDS = [
  { key: "facility", label: "Facilities" },
  { key: "descriptive_tags", label: "Descriptive tags" },
] as const;

export const REVIEW_ENRICHMENT_FIELDS = ENRICHMENT_FIELDS;

export type EnrichmentKey = (typeof ENRICHMENT_FIELDS)[number]["key"];
export type ReviewEnrichmentKey = EnrichmentKey;

export type EnrichmentDraft = { facilityIds: string[]; tags: string[]; tagInput: string };

/** Chips plus the half-typed tag (split on commas, semicolons, and new lines), so nothing typed is lost. */
export function committedTags(draft: EnrichmentDraft): string[] {
  return tagsWithTyped(draft.tags, draft.tagInput);
}

export function parseTagList(value: string): string[] {
  return value
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
}

export function addTags(existing: string[], raw: string): string[] {
  const next = [...existing];
  for (const name of parseTagList(raw)) {
    if (!next.some((t) => t.toLowerCase() === name.toLowerCase())) next.push(name);
  }
  return next;
}

export function formatFacilities(facilities: { name: string }[]): string {
  return facilities.length > 0 ? facilities.map((f) => f.name).join(", ") : "Unassigned";
}
