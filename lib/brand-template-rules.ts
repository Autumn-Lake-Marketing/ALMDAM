/**
 * Brand templates (Core → Brand templates): which items exist, what each one asks for, and which
 * Core kit logo file it uses. Pure and client-safe. Layouts and colours live in
 * lib/brand-template-html.ts; logo loading in lib/brand-template-logos.ts.
 *
 * Templates are code: to add an item (folders, step-and-repeat), add it here and a builder there.
 */

import { loosenCoreText, parseCoreLayout, type CoreLayout } from "./core-layout";
import {
  isValidPhone,
  isValidWebsite,
  normalizePhone,
  normalizeWebsite,
  type FacilityPrintDetails,
  type ParseResult,
} from "./facility-details-rules";

export const TEMPLATE_ITEM_IDS = ["letterhead", "business-card", "envelope", "email-signature", "name-tag"] as const;
export type TemplateItemId = (typeof TEMPLATE_ITEM_IDS)[number];

export type TemplateOutput = "pdf" | "png" | "html";

/**
 * `phone` is the person's own number (P. on cards, P: in signatures). `office`, `fax`, and
 * `website` are the facility's, filled in from facility details and editable per card.
 */
export const PERSON_FIELD_IDS = ["name", "title", "phone", "office", "fax", "email", "website"] as const;
export type PersonFieldId = (typeof PERSON_FIELD_IDS)[number];
export type PersonFields = Record<PersonFieldId, string>;

export const EMPTY_PERSON: PersonFields = { name: "", title: "", phone: "", office: "", fax: "", email: "", website: "" };

/** Facility details a field starts from. */
export type FacilityDefault = "mainPhone" | "fax" | "website";

export type PersonFieldSpec = {
  id: PersonFieldId;
  label: string;
  required: boolean;
  maxLength: number;
  placeholder: string;
  type: "text" | "tel" | "email" | "url";
  /** Starts as this facility value; the person can change or clear it. */
  facilityDefault?: FacilityDefault;
};

/** Which Core logo a template wants. Every file is still checked: approved, not expired. */
export type LogoPreference = {
  /** Best first. Layouts not listed rank after these. */
  layouts: readonly CoreLayout[];
  /** `single`: one-colour orange lockup (tinted to the template orange when the file is not). `two`: the full-colour lockup as is. */
  color: "single" | "two";
  /**
   * Corporate uses the designer's own mark from public/brand/templates instead of the Corporate
   * Core kit: `wordmark` is AUTUMN LAKE HEALTHCARE from the business card back, `horizontal` the
   * tree and wordmark from the envelope.
   */
  corporateArt?: CorporateArt;
};

export type CorporateArt = "wordmark" | "horizontal";

export type TemplateSide = { id: "front" | "back"; label: string };

export type TemplateItem = {
  id: TemplateItemId;
  label: string;
  description: string;
  /** Corporate (no facility) is offered. */
  corporate: boolean;
  fields: readonly PersonFieldSpec[];
  photo: boolean;
  outputs: readonly TemplateOutput[];
  logo: LogoPreference;
  /** Two-sided items: one PNG per side, both sides in the PDF. */
  sides?: readonly TemplateSide[];
  /** Offers a print PDF with 0.125 in bleed and crop marks beside the plain PDF. */
  printMarks?: boolean;
  /** Offers the sand and orange designs. */
  envelopeStyles?: boolean;
};

const NAME: PersonFieldSpec = { id: "name", label: "Name", required: true, maxLength: 60, placeholder: "Jane Doe", type: "text" };
const TITLE: PersonFieldSpec = { id: "title", label: "Title", required: false, maxLength: 80, placeholder: "Administrator", type: "text" };
const PHONE: PersonFieldSpec = { id: "phone", label: "Phone", required: false, maxLength: 40, placeholder: "410-555-0100", type: "tel" };
const EMAIL: PersonFieldSpec = { id: "email", label: "Email", required: false, maxLength: 120, placeholder: "jdoe@autumnhc.net", type: "email" };
const CARD_TITLE: PersonFieldSpec = { ...TITLE, required: true };
const CARD_CELL: PersonFieldSpec = { ...PHONE, label: "Cell (P.)", placeholder: "732-555-0100" };
const CARD_EMAIL: PersonFieldSpec = { ...EMAIL, label: "Email (E.)", required: true };
const CARD_OFFICE: PersonFieldSpec = { id: "office", label: "Office (O.)", required: false, maxLength: 40, placeholder: "410-555-0100", type: "tel", facilityDefault: "mainPhone" };
const CARD_FAX: PersonFieldSpec = { id: "fax", label: "Fax (F.)", required: false, maxLength: 40, placeholder: "410-555-0101", type: "tel", facilityDefault: "fax" };
const CARD_WEBSITE: PersonFieldSpec = { id: "website", label: "Website", required: false, maxLength: 200, placeholder: "www.autumnlakehealthcare.com", type: "url", facilityDefault: "website" };

/** Card fields that come from facility details. */
export const FACILITY_CONTACT_FIELDS = ["office", "fax", "website"] as const;
export type FacilityContactField = (typeof FACILITY_CONTACT_FIELDS)[number];

export const TEMPLATE_ITEMS: readonly TemplateItem[] = [
  {
    id: "letterhead",
    label: "Letterhead",
    description: "US Letter with the facility logo, address, and website.",
    corporate: false,
    fields: [],
    photo: false,
    outputs: ["pdf", "png"],
    logo: { layouts: ["Horizontal", "Secondary Horizontal", "Horizontal Tagline", "Secondary Horizontal Tagline", "Stacked"], color: "single" },
  },
  {
    id: "business-card",
    label: "Business card",
    description: "3.5 × 2 in, two sides: your details on the front, the facility logo on the back.",
    corporate: true,
    fields: [NAME, CARD_TITLE, CARD_CELL, CARD_EMAIL, CARD_OFFICE, CARD_FAX, CARD_WEBSITE],
    photo: false,
    outputs: ["pdf", "png"],
    // The back: the facility lockup in one colour on maroon, beside the leaves.
    logo: { layouts: ["Horizontal", "Secondary Horizontal", "Horizontal Tagline", "Secondary Horizontal Tagline", "Stacked", "Secondary Stacked"], color: "single", corporateArt: "wordmark" },
    sides: [
      { id: "front", label: "Front" },
      { id: "back", label: "Back" },
    ],
    printMarks: true,
  },
  {
    id: "envelope",
    label: "Envelope",
    description: "#10 envelope (9.5 × 4.125 in) with the logo and return address.",
    corporate: true,
    fields: [],
    photo: false,
    outputs: ["pdf", "png"],
    logo: { layouts: ["Horizontal", "Secondary Horizontal", "Horizontal Tagline", "Secondary Horizontal Tagline", "Stacked"], color: "single", corporateArt: "horizontal" },
    envelopeStyles: true,
  },
  {
    id: "email-signature",
    label: "Email signature",
    description: "Name, title, phone, and email beside the logo. Copy it into Outlook or Gmail.",
    corporate: true,
    fields: [NAME, TITLE, PHONE, EMAIL],
    photo: false,
    outputs: ["html", "png"],
    logo: { layouts: ["Stacked", "Secondary Stacked", "Stacked Tagline", "Horizontal"], color: "two" },
  },
  {
    id: "name-tag",
    label: "Name tag",
    description: "3.75 × 2.25 in badge with name, title, logo, and an optional photo.",
    corporate: true,
    fields: [NAME, TITLE],
    photo: true,
    outputs: ["pdf", "png"],
    logo: { layouts: ["Horizontal", "Secondary Horizontal", "Horizontal Tagline", "Secondary Horizontal Tagline", "Stacked"], color: "single" },
  },
];

export function templateItem(id: string | null | undefined): TemplateItem | null {
  return TEMPLATE_ITEMS.find((item) => item.id === id) ?? null;
}

export function isTemplateItemId(value: unknown): value is TemplateItemId {
  return typeof value === "string" && TEMPLATE_ITEM_IDS.some((id) => id === value);
}

/** The picker value for the parent brand. Facilities use their facility_details id. */
export const CORPORATE_CHOICE = "corporate";

/** What Corporate prints: the address on AL_Envelope.pdf and the website on the corporate card. No office or fax on file. */
export const CORPORATE_DETAILS: FacilityPrintDetails = {
  displayName: "Autumn Lake Healthcare",
  street: "4201 Route 9",
  city: "Howell",
  state: "NJ",
  zip: "07731",
  website: "www.autumnlakehealthcare.com",
  mainPhone: null,
  fax: null,
};

/** Office, fax, and website a card starts with: the facility's (or Corporate's), blank when not on file. */
export function facilityContactDefaults(facility: FacilityPrintDetails | null): Record<FacilityContactField, string> {
  const d = facility ?? CORPORATE_DETAILS;
  return { office: d.mainPhone ?? "", fax: d.fax ?? "", website: d.website ?? "" };
}

export type EnvelopeStyle = "sand" | "orange";

export const ENVELOPE_STYLES: readonly { id: EnvelopeStyle; label: string; description: string }[] = [
  { id: "sand", label: "Sand", description: "Orange logo and address, tree in the corner." },
  { id: "orange", label: "Orange", description: "Sand logo and address, Keep good going." },
];

export function parseEnvelopeStyle(value: unknown): EnvelopeStyle {
  return value === "orange" ? "orange" : "sand";
}

/** Card sides a PNG can be made of. */
export function parseCardSide(value: unknown): "front" | "back" | null {
  return value === "front" || value === "back" ? value : null;
}

/** `Cell (P.)` → `cell`, for messages. */
export function plainLabel(spec: Pick<PersonFieldSpec, "label">): string {
  return spec.label.replace(/\s*\(.*\)$/, "").toLowerCase();
}

const PHONE_FIELDS: ReadonlySet<PersonFieldId> = new Set(["phone", "office", "fax"]);

const EMAIL_RE = /^[^\s@<>"]+@[^\s@<>"]+\.[a-z]{2,}$/i;

/**
 * Only the fields this item uses are kept; the rest come back blank. A facility field that is
 * not sent at all starts from `defaults`; one sent blank stays blank (the person cleared it).
 */
export function parsePersonFields(
  item: TemplateItem,
  raw: unknown,
  defaults: Partial<Record<FacilityContactField, string>> = {},
): ParseResult<PersonFields> {
  const source = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const out: PersonFields = { ...EMPTY_PERSON };
  for (const spec of item.fields) {
    const sent = source[spec.id];
    const fallback = spec.facilityDefault && sent === undefined ? (defaults[spec.id as FacilityContactField] ?? "") : "";
    const value = (typeof sent === "string" ? sent : fallback).replace(/\s+/g, " ").trim();
    if (!value) {
      if (spec.required) return { ok: false, error: `Enter the ${plainLabel(spec)}.` };
      continue;
    }
    if (value.length > spec.maxLength) {
      return { ok: false, error: `Keep the ${plainLabel(spec)} under ${spec.maxLength} characters.` };
    }
    if (spec.id === "email" && !EMAIL_RE.test(value)) return { ok: false, error: "Enter a full email address." };
    if (PHONE_FIELDS.has(spec.id)) {
      const phone = normalizePhone(value) ?? "";
      if (!isValidPhone(phone)) {
        return { ok: false, error: `Enter the ${spec.id === "phone" ? "phone" : plainLabel(spec)} like 410-555-0100.` };
      }
      out[spec.id] = phone;
      continue;
    }
    if (spec.id === "website") {
      const website = normalizeWebsite(value) ?? "";
      if (!isValidWebsite(website)) return { ok: false, error: "Enter the website like www.autumnlakeexample.com." };
      out.website = website;
      continue;
    }
    out[spec.id] = value;
  }
  return { ok: true, value: out };
}

/** Lower-case words joined by dashes, for file names. */
export function fileSlug(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60)
    .replace(/-+$/g, "");
}

/** `arlington-west-letterhead.pdf`, `corporate-business-card-jane-doe-front.png`, `…-print.pdf`. */
export function templateFilename(
  item: TemplateItemId,
  place: string,
  person: Pick<PersonFields, "name">,
  ext: "pdf" | "png" | "htm",
  suffix?: string | null,
): string {
  const parts = [fileSlug(place) || "facility", item];
  const who = fileSlug(person.name);
  if (who) parts.push(who);
  const tail = suffix ? fileSlug(suffix) : "";
  if (tail) parts.push(tail);
  return `${parts.join("-")}.${ext}`;
}

// ---- Logo choice -------------------------------------------------------------------------------

export type LogoCandidate = {
  id: string;
  filename: string;
  mime_type: string;
  label: string;
  layout?: string | null;
  position?: number;
  /** Kit name, so `Corporate · Stacked` files read as Stacked. */
  kitName: string;
};

export type LogoFormat = "svg" | "png" | "jpeg";
export type LogoColor = "single" | "two" | "maroon" | "black" | "light" | "unknown";

export function logoFormat(c: Pick<LogoCandidate, "mime_type" | "filename">): LogoFormat | null {
  const mime = c.mime_type.toLowerCase();
  const ext = c.filename.includes(".") ? c.filename.slice(c.filename.lastIndexOf(".") + 1).toLowerCase() : "";
  if (mime.includes("svg") || ext === "svg") return "svg";
  if (mime.includes("png") || ext === "png") return "png";
  if (mime.includes("jpeg") || mime === "image/jpg" || ext === "jpg" || ext === "jpeg") return "jpeg";
  return null;
}

export function logoColor(c: Pick<LogoCandidate, "filename" | "label">): LogoColor {
  const text = loosenCoreText(`${c.filename} ${c.label}`);
  if (/\b(light|white|reverse|reversed|knock ?out|inverse)\b/.test(text)) return "light";
  if (/\b(two colou?r|2 colou?r|twocolou?r|full colou?r|multi ?colou?r)\b/.test(text)) return "two";
  if (/\b(single colou?r|singlecolou?r|one colou?r|1 colou?r|orange|mono)\b/.test(text)) return "single";
  if (/\b(maroon|burgundy|burgandy)\b/.test(text)) return "maroon";
  if (/\bblack\b/.test(text)) return "black";
  return "unknown";
}

export function logoLayout(c: Pick<LogoCandidate, "layout" | "filename" | "kitName" | "label">): string {
  if (c.layout && c.layout !== "Other") return c.layout;
  return parseCoreLayout(c.filename, c.kitName, c.label);
}

const COLOR_RANK: Record<LogoPreference["color"], Record<LogoColor, number>> = {
  single: { single: 0, two: 1, unknown: 2, maroon: 3, black: 4, light: 99 },
  two: { two: 0, unknown: 1, single: 2, maroon: 3, black: 4, light: 99 },
};

const FORMAT_RANK: Record<LogoFormat, number> = { svg: 0, png: 1, jpeg: 2 };

/** Layouts that are never a template logo: social images. */
const NEVER_LAYOUTS = new Set(["Digital"]);

/** Usable files, best first: preferred layout, then colour, then SVG over PNG over JPEG. */
export function rankTemplateLogos<T extends LogoCandidate>(candidates: readonly T[], pref: LogoPreference): T[] {
  const scored: { c: T; key: number[] }[] = [];
  for (const c of candidates) {
    const format = logoFormat(c);
    if (!format) continue;
    const layout = logoLayout(c);
    if (NEVER_LAYOUTS.has(layout)) continue;
    const color = COLOR_RANK[pref.color][logoColor(c)];
    if (color >= 99) continue;
    const listed = pref.layouts.indexOf(layout as CoreLayout);
    const layoutScore = listed === -1 ? pref.layouts.length + (layout === "Other" ? 2 : 1) : listed;
    scored.push({ c, key: [layoutScore, color, FORMAT_RANK[format], c.position ?? 0] });
  }
  scored.sort((a, b) => {
    for (let i = 0; i < a.key.length; i++) {
      if (a.key[i] !== b.key[i]) return a.key[i] - b.key[i];
    }
    return a.c.filename.localeCompare(b.c.filename);
  });
  return scored.map((row) => row.c);
}

export function pickTemplateLogo<T extends LogoCandidate>(candidates: readonly T[], pref: LogoPreference): T | null {
  return rankTemplateLogos(candidates, pref)[0] ?? null;
}

/** One-colour templates recolour any file that is not already the orange lockup. */
export function logoNeedsTint(c: Pick<LogoCandidate, "filename" | "label">, pref: LogoPreference): boolean {
  return pref.color === "single" && logoColor(c) !== "single";
}

/** Short words for the logo picker: `Horizontal · Single Color (SVG)`. */
export function logoChoiceLabel(c: LogoCandidate): string {
  const format = logoFormat(c);
  const label = c.label.trim() || c.filename;
  return format ? `${label} (${format.toUpperCase()})` : label;
}

// ---- Photo (name tag) --------------------------------------------------------------------------

/** Vercel caps a request body at 4.5 MB; the page shrinks photos well below this first. */
export const PHOTO_MAX_BYTES = 3 * 1024 * 1024;

export type PhotoType = "image/jpeg" | "image/png" | "image/webp";

/** The real type from the first bytes. Anything else is refused. */
export function sniffPhotoType(bytes: Uint8Array): PhotoType | null {
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }
  if (
    bytes.length >= 12 &&
    String.fromCharCode(bytes[0], bytes[1], bytes[2], bytes[3]) === "RIFF" &&
    String.fromCharCode(bytes[8], bytes[9], bytes[10], bytes[11]) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

/** A `data:` URL from the browser, re-encoded with its sniffed type. Null when it is not a photo we accept. */
export function parsePhotoDataUrl(raw: unknown): ParseResult<string | null> {
  if (raw == null || raw === "") return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false, error: "That photo could not be read." };
  const match = /^data:[a-z/+.-]+;base64,([A-Za-z0-9+/=\s]+)$/i.exec(raw);
  if (!match) return { ok: false, error: "That photo could not be read." };
  const base64 = match[1].replace(/\s+/g, "");
  if (base64.length > Math.ceil((PHOTO_MAX_BYTES * 4) / 3) + 4) {
    return { ok: false, error: "Use a photo under 3 MB." };
  }
  const bytes = Uint8Array.from(atob(base64), (ch) => ch.charCodeAt(0));
  if (bytes.length > PHOTO_MAX_BYTES) return { ok: false, error: "Use a photo under 3 MB." };
  const type = sniffPhotoType(bytes);
  if (!type) return { ok: false, error: "Use a JPEG, PNG, or WebP photo." };
  return { ok: true, value: `data:${type};base64,${base64}` };
}
