/**
 * Facility details for brand templates (letterhead, email signature, name tag). Pure: the admin
 * form, the generator, and the tests share these rules. Storage is lib/facility-details.ts.
 */

export type FacilityDetails = {
  id: string;
  facility_id: string | null;
  facility_name: string | null;
  core_kit_id: string | null;
  core_kit_name: string | null;
  display_name: string;
  street: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  website: string | null;
  main_phone: string | null;
  fax: string | null;
  notes: string | null;
  needs_review: boolean;
  updated_at: string;
  updated_by_email: string | null;
};

/** What a template prints. No ids, notes, or who edited it. */
export type FacilityPrintDetails = {
  displayName: string;
  street: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  website: string | null;
  mainPhone: string | null;
  fax: string | null;
};

export type FacilityDetailsInput = {
  display_name: string;
  facility_id: string | null;
  core_kit_id: string | null;
  street: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  website: string | null;
  main_phone: string | null;
  fax: string | null;
  notes: string | null;
  needs_review: boolean;
};

export const FACILITY_FIELD_LIMITS = {
  display_name: 120,
  street: 200,
  city: 100,
  website: 200,
  phone: 40,
  notes: 2000,
} as const;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function clean(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

function optional(value: unknown): string | null {
  const text = clean(value);
  return text ? text : null;
}

/** `https://www.Example.com/` → `www.example.com`. Paths are kept; the scheme and a trailing slash are dropped. */
export function normalizeWebsite(raw: unknown): string | null {
  let text = clean(raw);
  if (!text) return null;
  text = text.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  const slash = text.indexOf("/");
  const host = (slash === -1 ? text : text.slice(0, slash)).toLowerCase();
  const path = slash === -1 ? "" : text.slice(slash);
  return `${host}${path}`;
}

export function isValidWebsite(value: string): boolean {
  const host = value.split("/")[0];
  return /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/.test(host) && !/\s/.test(value);
}

/** Ten US digits read as 410-555-0199. Anything else (extensions, other formats) is kept as typed. */
export function normalizePhone(raw: unknown): string | null {
  const text = clean(raw);
  if (!text) return null;
  const digits = text.replace(/\D/g, "");
  const ten = digits.length === 11 && digits.startsWith("1") ? digits.slice(1) : digits;
  if (ten.length === 10 && /^[\d\s().+-]+$/.test(text)) {
    return `${ten.slice(0, 3)}-${ten.slice(3, 6)}-${ten.slice(6)}`;
  }
  return text;
}

export function isValidPhone(value: string): boolean {
  return /\d{3}/.test(value) && /^[\d\s().+\-#*x,ext]+$/i.test(value);
}

export function normalizeState(raw: unknown): string | null {
  const text = clean(raw).toUpperCase();
  return text ? text : null;
}

export function normalizeZip(raw: unknown): string | null {
  const text = clean(raw);
  return text ? text : null;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

/** The admin form. Blank optional fields are stored as null. */
export function parseFacilityDetailsForm(raw: Record<string, unknown>): ParseResult<FacilityDetailsInput> {
  const display_name = clean(raw.display_name);
  if (!display_name) return { ok: false, error: "Enter the facility name." };
  if (display_name.length > FACILITY_FIELD_LIMITS.display_name) {
    return { ok: false, error: `Keep the name under ${FACILITY_FIELD_LIMITS.display_name} characters.` };
  }

  const street = optional(raw.street);
  if (street && street.length > FACILITY_FIELD_LIMITS.street) return { ok: false, error: "The street is too long." };
  const city = optional(raw.city);
  if (city && city.length > FACILITY_FIELD_LIMITS.city) return { ok: false, error: "The city is too long." };

  const state = normalizeState(raw.state);
  if (state && !/^[A-Z]{2}$/.test(state)) return { ok: false, error: "Use the two-letter state code, like MD." };

  const zip = normalizeZip(raw.zip);
  if (zip && !/^\d{5}(-\d{4})?$/.test(zip)) return { ok: false, error: "Use a 5-digit ZIP code, like 21215." };

  const website = normalizeWebsite(raw.website);
  if (website && (website.length > FACILITY_FIELD_LIMITS.website || !isValidWebsite(website))) {
    return { ok: false, error: "Enter the website like www.autumnlakeexample.com." };
  }

  const main_phone = normalizePhone(raw.main_phone);
  if (main_phone && (main_phone.length > FACILITY_FIELD_LIMITS.phone || !isValidPhone(main_phone))) {
    return { ok: false, error: "Enter the main phone like 410-555-0100." };
  }
  const fax = normalizePhone(raw.fax);
  if (fax && (fax.length > FACILITY_FIELD_LIMITS.phone || !isValidPhone(fax))) {
    return { ok: false, error: "Enter the fax like 410-555-0101." };
  }

  const notesRaw = typeof raw.notes === "string" ? raw.notes.trim() : "";
  if (notesRaw.length > FACILITY_FIELD_LIMITS.notes) return { ok: false, error: "The notes are too long." };

  const facility_id = optional(raw.facility_id);
  if (facility_id && !UUID.test(facility_id)) return { ok: false, error: "Pick a facility from the list." };
  const core_kit_id = optional(raw.core_kit_id);
  if (core_kit_id && !UUID.test(core_kit_id)) return { ok: false, error: "Pick a Branding kit from the list." };

  const flag = raw.needs_review;
  const needs_review = flag === true || flag === "on" || flag === "true" || flag === "1";

  return {
    ok: true,
    value: {
      display_name,
      facility_id,
      core_kit_id,
      street,
      city,
      state,
      zip,
      website,
      main_phone,
      fax,
      notes: notesRaw ? notesRaw : null,
      needs_review,
    },
  };
}

/** `Baltimore, MD 21215`. Missing parts are left out. */
export function cityStateZip(d: Pick<FacilityPrintDetails, "city" | "state" | "zip">): string {
  const tail = [d.state, d.zip].filter(Boolean).join(" ");
  return [d.city, tail].filter(Boolean).join(", ");
}

/** The two printed address lines, without blanks. */
export function addressLines(d: Pick<FacilityPrintDetails, "street" | "city" | "state" | "zip">): string[] {
  return [d.street ?? "", cityStateZip(d)].filter((line) => line.trim() !== "");
}

/** Printed fields a template needs that are blank. Phone and fax are never printed on letterheads. */
export function missingPrintFields(d: Pick<FacilityPrintDetails, "street" | "city" | "state" | "zip" | "website">): string[] {
  const missing: string[] = [];
  if (!d.street || !d.city || !d.state || !d.zip) missing.push("address");
  if (!d.website) missing.push("website");
  return missing;
}

export function toPrintDetails(d: FacilityDetails): FacilityPrintDetails {
  return {
    displayName: d.display_name,
    street: d.street,
    city: d.city,
    state: d.state,
    zip: d.zip,
    website: d.website,
    mainPhone: d.main_phone,
    fax: d.fax,
  };
}
