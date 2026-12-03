/**
 * Layout names for Core brand pages. Pure: the importer, the brand page, and
 * the migration backfill all follow the same rules (the SQL copy lives in
 * supabase/migrations/20261008140000_core_variant_layout.sql).
 */

import { pickCoverAssetId, type CoverCandidate } from "./core-cover";
import { coreKitDisplayName, coreSectionId } from "./core-sections";
import type { MediaUrls } from "./media";

export const CORE_LAYOUTS = [
  "Stacked",
  "Horizontal",
  "Secondary Stacked",
  "Secondary Horizontal",
  "Icon",
  "Wordmark",
  "Secondary Horizontal Tagline",
  "Secondary Stacked Tagline",
  "Stacked Tagline",
  "Horizontal Tagline",
  "Tagline",
  "Vertical",
  "Digital",
  "Other",
] as const;

export type CoreLayout = (typeof CORE_LAYOUTS)[number];

const GLUED: readonly [string, string][] = [
  ["secondaryhorizontaltagline", "secondary horizontal tagline"],
  ["secondarystackedtagline", "secondary stacked tagline"],
  ["secondaryhorizontal", "secondary horizontal"],
  ["secondarystacked", "secondary stacked"],
  ["horizontaltagline", "horizontal tagline"],
  ["stackedtagline", "stacked tagline"],
  ["facebookcover", "facebook cover"],
  ["facebookprofile", "facebook profile"],
  ["fbcover", "facebook cover"],
  ["fbprofile", "facebook profile"],
  ["googleprofile", "google profile"],
  ["gbpprofile", "google profile"],
  ["gbpcover", "google cover"],
];

const RULES: readonly { layout: CoreLayout; pattern: RegExp }[] = [
  { layout: "Digital", pattern: /\b(digital|facebook|google)\b/ },
  { layout: "Secondary Horizontal Tagline", pattern: /\bsecondary horizontal tagline\b/ },
  { layout: "Secondary Stacked Tagline", pattern: /\bsecondary stacked tagline\b/ },
  { layout: "Secondary Horizontal", pattern: /\bsecondary horizontal\b/ },
  { layout: "Secondary Stacked", pattern: /\bsecondary stacked\b/ },
  { layout: "Stacked Tagline", pattern: /\bstacked tagline\b/ },
  { layout: "Horizontal Tagline", pattern: /\bhorizontal tagline\b/ },
  { layout: "Stacked", pattern: /\bstacked\b/ },
  { layout: "Horizontal", pattern: /\bhorizontal\b/ },
  { layout: "Vertical", pattern: /\bvertical\b/ },
  { layout: "Icon", pattern: /\bicon\b/ },
  { layout: "Wordmark", pattern: /\bword ?mark\b/ },
  { layout: "Tagline", pattern: /\btagline\b/ },
];

export function loosenCoreText(value: string): string {
  let text = value.replace(/([a-z0-9])([A-Z])/g, "$1 $2");
  text = text.toLowerCase().replace(/[^a-z0-9]+/g, " ");
  for (const [from, to] of GLUED) text = text.replaceAll(from, to);
  text = text.replace(/\bgbp\b/g, "google").replace(/\bfb\b/g, "facebook");
  return text.replace(/\s+/g, " ").trim();
}

export function isCoreLayout(value: string | null | undefined): value is CoreLayout {
  return CORE_LAYOUTS.some((layout) => layout === value);
}

/** Filename, kit name, and folder words. Unknown names are Other. */
export function parseCoreLayout(...sources: Array<string | null | undefined>): CoreLayout {
  const text = loosenCoreText(sources.filter((part) => Boolean(part && part.trim())).join(" "));
  if (!text) return "Other";
  for (const rule of RULES) {
    if (rule.pattern.test(text)) return rule.layout;
  }
  return "Other";
}

export function layoutSlug(layout: string): string {
  const slug = layout
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "other";
}

export function layoutRank(layout: string): number {
  const index = CORE_LAYOUTS.indexOf(layout as CoreLayout);
  return index === -1 ? CORE_LAYOUTS.length - 1 : index;
}

/** Stacked, then Horizontal, then the first layout in strip order. */
export function defaultCoreLayout(layouts: readonly string[]): string {
  if (layouts.includes("Stacked")) return "Stacked";
  if (layouts.includes("Horizontal")) return "Horizontal";
  const sorted = [...layouts].sort((a, b) => layoutRank(a) - layoutRank(b) || a.localeCompare(b));
  return sorted[0] ?? "Other";
}

export function layoutFromSlug(slug: string | null | undefined, layouts: readonly string[]): string {
  const wanted = (slug ?? "").trim().toLowerCase();
  const hit = layouts.find((layout) => layoutSlug(layout) === wanted);
  return hit ?? defaultCoreLayout(layouts);
}

/** "Black" + Secondary Stacked → "Secondary Stacked · Black". Already prefixed stays put. */
export function withLayoutPrefix(layout: string, label: string): string {
  const clean = label.trim().replace(/\s+/g, " ");
  if (!layout || layout === "Other") return (clean || "variant").slice(0, 64).trim();
  if (!clean) return layout.slice(0, 64).trim();
  const base = clean;
  const head = layout.toLowerCase();
  const lower = base.toLowerCase();
  if (
    lower === head ||
    lower.startsWith(`${head} `) ||
    lower.startsWith(`${head}·`) ||
    lower.startsWith(`${head} ·`)
  ) {
    return base.slice(0, 64).trim();
  }
  return `${layout} · ${base}`.slice(0, 64).trim();
}

export function coreBrandHref(
  kit: { id: string; name: string },
  opts?: { from?: string | null },
): string {
  const section = coreSectionId(kit.name);
  let path = `/branding/brand/${kit.id}`;
  if (section === "corporate") {
    const layout = parseCoreLayout(kit.name);
    path = layout === "Other" ? "/branding/brand/corporate" : `/branding/brand/corporate?layout=${layoutSlug(layout)}`;
  }
  const from = opts?.from?.trim();
  if (!from) return path;
  return `${path}${path.includes("?") ? "&" : "?"}from=${encodeURIComponent(from)}`;
}

/** Page for one Branding core asset (a logo layout in a kit) and its versions. */
export function coreAssetHref(id: string): string {
  return `/branding/assets/${id}`;
}

/** The brand page with this core asset's layout picked (where its files are downloaded). */
export function coreAssetBrandHref(core: { kit_id: string; kit_name: string; layout: string }): string {
  const base = coreSectionId(core.kit_name) === "corporate" ? "/branding/brand/corporate" : `/branding/brand/${core.kit_id}`;
  return core.layout && core.layout !== "Other" ? `${base}?layout=${layoutSlug(core.layout)}` : base;
}

/** "Alice Manor · Stacked", "Corporate · Stacked"; a kit's unlabelled files are just the brand. */
export function coreAssetTitle(core: { kit_name: string; layout: string }): string {
  const brand = coreSectionId(core.kit_name) === "corporate" ? "Corporate" : coreKitDisplayName(core.kit_name);
  if (!core.layout || core.layout === "Other") return brand;
  return brand.toLowerCase() === core.layout.toLowerCase() || brand.toLowerCase().endsWith(` ${core.layout.toLowerCase()}`)
    ? brand
    : `${brand} · ${core.layout}`;
}

export type DeliveryKind = "transparent" | "print" | "white";

export type DeliveryNote = {
  kind: DeliveryKind;
  label: string;
};

const TRANSPARENT_TIP =
  "The area around the logo is transparent, so it sits on any color. The checkerboard just shows the transparent part; it won't be in your file.";

export function transparentTip(): string {
  return TRANSPARENT_TIP;
}

export function deliveryForFormat(format: string): DeliveryNote {
  if (format === "pdf") return { kind: "print", label: "Print file (vector)" };
  if (format === "jpeg" || format === "jpg") return { kind: "white", label: "White background" };
  return { kind: "transparent", label: "Transparent background" };
}

export function deliveryForFile(
  mime: string,
  filename: string,
  hasAlpha?: boolean | null,
): DeliveryNote {
  const ext = filename.includes(".") ? filename.slice(filename.lastIndexOf(".") + 1).toLowerCase() : "";
  const kind = mime.toLowerCase();
  if (kind.includes("pdf") || ext === "pdf" || kind.includes("postscript") || ext === "ai" || ext === "eps") {
    return { kind: "print", label: "Print file (vector)" };
  }
  if (kind.includes("jpeg") || kind === "image/jpg" || ext === "jpg" || ext === "jpeg") {
    return { kind: "white", label: "White background" };
  }
  const alphaType =
    kind.includes("png") ||
    kind.includes("svg") ||
    kind.includes("webp") ||
    ext === "png" ||
    ext === "svg" ||
    ext === "webp";
  if (alphaType && hasAlpha !== false) return { kind: "transparent", label: "Transparent background" };
  if (hasAlpha === false) return { kind: "white", label: "White background" };
  return { kind: "white", label: "White background" };
}

export function isLightStageChoice(id: string | null | undefined, label: string): boolean {
  if (id === "white") return true;
  return /\b(white|light)\b/i.test(label);
}

/** Layout strips, brand tiles, and tray thumbs stay plain. White or light art sits on black. */
export function previewTileMatte(filename: string | null | undefined, label?: string | null): "white" | "black" {
  return isLightStageChoice(null, `${filename ?? ""} ${label ?? ""}`) ? "black" : "white";
}

export function digitalAssetLabel(filename: string, label: string): string {
  const text = loosenCoreText(`${filename} ${label}`);
  const facebook = /\bfacebook\b/.test(text);
  const google = /\bgoogle\b/.test(text);
  if (facebook && /\bcover\b/.test(text)) return "Facebook cover";
  if (facebook && /\bprofile\b/.test(text)) return "Facebook profile";
  if (google && /\bprofile\b/.test(text)) return "Google profile";
  if (google && /\bcover\b/.test(text)) return "Google cover";
  if (facebook) return "Facebook";
  if (google) return "Google";
  const stripped = label.replace(/^digital\s*·\s*/i, "").trim();
  return stripped || "Digital";
}

export type BrandVariantSource = CoverCandidate & {
  cloudinary_url: string;
  /** Server-signed display URLs. */
  media: MediaUrls;
  label: string;
  position: number;
  layout?: string | null;
  has_alpha?: boolean | null;
  width?: number | null;
  height?: number | null;
};

export type BrandKitSource = {
  id: string;
  name: string;
  variants: BrandVariantSource[];
};

export type BrandLayoutGroup = {
  layout: string;
  slug: string;
  kitId: string;
  variants: BrandVariantSource[];
  thumb: BrandVariantSource | null;
};

export function variantLayout(variant: BrandVariantSource, kitName: string): CoreLayout | string {
  if (isCoreLayout(variant.layout)) return variant.layout;
  return parseCoreLayout(variant.filename, kitName, variant.label);
}

export function groupBrandLayouts(kits: readonly BrandKitSource[]): BrandLayoutGroup[] {
  const groups = new Map<string, BrandLayoutGroup>();
  for (const kit of kits) {
    for (const variant of kit.variants) {
      const layout = variantLayout(variant, kit.name);
      let group = groups.get(layout);
      if (!group) {
        group = { layout, slug: layoutSlug(layout), kitId: kit.id, variants: [], thumb: null };
        groups.set(layout, group);
      }
      group.variants.push(variant);
    }
  }
  const list = [...groups.values()];
  for (const group of list) {
    group.variants.sort((a, b) => a.position - b.position || a.filename.localeCompare(b.filename));
    const coverId = pickCoverAssetId(group.variants);
    group.thumb = group.variants.find((variant) => variant.id === coverId) ?? group.variants[0] ?? null;
    const counts = new Map<string, number>();
    for (const variant of group.variants) {
      const kit = kits.find((item) => item.variants.some((row) => row.id === variant.id));
      if (!kit) continue;
      counts.set(kit.id, (counts.get(kit.id) ?? 0) + 1);
    }
    const owner = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0];
    if (owner) group.kitId = owner[0];
  }
  list.sort((a, b) => layoutRank(a.layout) - layoutRank(b.layout) || a.layout.localeCompare(b.layout));
  return list;
}
