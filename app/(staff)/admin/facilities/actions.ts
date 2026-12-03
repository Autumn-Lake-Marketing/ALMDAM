"use server";

import { requireRole } from "@/lib/auth";
import { notice, type FormNotice } from "@/lib/form-notice";
import {
  FacilityDetailsConflictError,
  FacilityDetailsMissingError,
  updateFacilityDetails,
} from "@/lib/facility-details";
import { parseFacilityDetailsForm } from "@/lib/facility-details-rules";

/** Admin edit of one facility's printed details (brand templates). */
export async function saveFacilityDetails(_prev: FormNotice | null, formData: FormData): Promise<FormNotice> {
  const user = await requireRole("admin");
  if (user instanceof Response) return notice(false, "Only admins can edit facility details.");
  const id = String(formData.get("id") ?? "");
  const parsed = parseFacilityDetailsForm(Object.fromEntries(formData.entries()));
  if (!parsed.ok) return notice(false, parsed.error);
  try {
    const saved = await updateFacilityDetails(id, parsed.value, { id: user.id, email: user.email });
    if (!saved) return notice(false, "That facility was not found.");
    return notice(true, `Saved ${saved.display_name}.`);
  } catch (error) {
    if (error instanceof FacilityDetailsConflictError || error instanceof FacilityDetailsMissingError) {
      return notice(false, error.message);
    }
    throw error;
  }
}
