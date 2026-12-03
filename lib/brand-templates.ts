import "server-only";
import { isUuid } from "./assets";
import { FacilityDetailsMissingError, getFacilityDetails } from "./facility-details";
import { missingPrintFields, toPrintDetails, type FacilityPrintDetails } from "./facility-details-rules";
import { CORPORATE_CHOICE, type TemplateItem } from "./brand-template-rules";
import type { LogoSource } from "./brand-template-logos";

/** The facility (or Corporate) a template is made for, as the context and render routes read it. */
export type TemplatePlace = {
  facility: FacilityPrintDetails | null;
  /** Shown in the page and in file names. */
  place: string;
  needsReview: boolean;
  /** Printed fields that are blank: `address` and `website` on letterheads, `address` on envelopes. */
  missing: string[];
  source: LogoSource;
  alt: string;
};

function missingFor(item: TemplateItem, facility: FacilityPrintDetails): string[] {
  if (item.id === "letterhead") return missingPrintFields(facility);
  if (item.id === "envelope") return missingPrintFields(facility).filter((field) => field === "address");
  return [];
}

export type PlaceResult = { ok: true; value: TemplatePlace } | { ok: false; status: number; error: string };

export async function resolveTemplatePlace(item: TemplateItem, choice: unknown): Promise<PlaceResult> {
  const value = typeof choice === "string" ? choice.trim() : "";
  if (value === CORPORATE_CHOICE) {
    if (!item.corporate) return { ok: false, status: 400, error: `Pick a facility for the ${item.label.toLowerCase()}.` };
    return {
      ok: true,
      value: {
        facility: null,
        place: "Corporate",
        needsReview: false,
        missing: [],
        source: { corporate: true },
        alt: "Autumn Lake Healthcare",
      },
    };
  }
  if (!isUuid(value)) return { ok: false, status: 400, error: "Pick a facility." };
  let row;
  try {
    row = await getFacilityDetails(value);
  } catch (error) {
    if (error instanceof FacilityDetailsMissingError) return { ok: false, status: 503, error: error.message };
    throw error;
  }
  if (!row) return { ok: false, status: 404, error: "That facility was not found." };
  const facility = toPrintDetails(row);
  return {
    ok: true,
    value: {
      facility,
      place: row.display_name,
      needsReview: row.needs_review,
      missing: missingFor(item, facility),
      source: { corporate: false, kitId: row.core_kit_id },
      alt: `Autumn Lake Healthcare ${row.display_name}`,
    },
  };
}
