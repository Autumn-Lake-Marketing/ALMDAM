/** Path/name prefix grouping for Core browse. No taxonomy table. */

export type CoreSectionId = "corporate" | "facility" | "other";

export const CORE_SECTIONS: {
  id: Exclude<CoreSectionId, "other">;
  title: string;
}[] = [
  { id: "corporate", title: "Corporate" },
  { id: "facility", title: "Facilities" },
];

const PREFIX = /^(corporate|facility)\s*·\s*/i;

export function coreSectionId(name: string): CoreSectionId {
  const m = PREFIX.exec(name.trim());
  if (!m) return "other";
  return m[1].toLowerCase() === "corporate" ? "corporate" : "facility";
}

/** `Corporate · Stacked` → `Stacked`. Unprefixed names stay as-is. */
export function coreKitDisplayName(name: string): string {
  const trimmed = name.trim();
  const stripped = trimmed.replace(PREFIX, "").trim();
  return stripped || trimmed;
}

export function coreSectionTitle(id: CoreSectionId): string {
  if (id === "corporate") return "Corporate";
  if (id === "facility") return "Facilities";
  return "Other";
}

export function parseCoreSectionParam(
  raw: string | string[] | undefined,
): CoreSectionId | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (v === "corporate" || v === "facility" || v === "other") return v;
  return null;
}

export function coreSectionHref(id: CoreSectionId): string {
  return `/branding?section=${id}`;
}

/**
 * Sections are a name prefix, not a table: `Stacked` filed under Corporate is saved as
 * `Corporate · Stacked`. "other" drops the prefix.
 */
export function coreKitNameInSection(name: string, section: CoreSectionId): string {
  const base = coreKitDisplayName(name);
  if (section === "corporate") return `Corporate · ${base}`;
  if (section === "facility") return `Facility · ${base}`;
  return base;
}
