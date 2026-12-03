import Link from "next/link";
import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { listFacilities } from "@/lib/assets";
import { NoticeForm, SubmitButton } from "@/app/components/ui/SubmitButton";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { FacilityDetailsMissingError, getFacilityDetails, listFacilityKitOptions } from "@/lib/facility-details";
import { FACILITY_FIELD_LIMITS } from "@/lib/facility-details-rules";
import { saveFacilityDetails } from "../actions";

export const metadata = { title: "Edit facility details" };

const field = "field mt-1 w-full";

export default async function EditFacilityDetailsPage({ params }: { params: Promise<{ id: string }> }) {
  const [user, { id }] = await Promise.all([requireRole("admin"), params]);
  if (user instanceof Response) return null;
  const [row, kits, facilities] = await Promise.all([
    getFacilityDetails(id).catch((error: unknown) => {
      if (error instanceof FacilityDetailsMissingError) return null;
      throw error;
    }),
    listFacilityKitOptions(),
    listFacilities(),
  ]);
  if (!row) notFound();

  return (
    <>
      <PageHeader
        back={{ href: "/admin/facilities", label: "Facility details" }}
        title={row.display_name}
        subtitle={
          <>
            Printed on brand templates.{" "}
            Preview the{" "}
            <Link className="link" href={`/branding/templates?item=letterhead&facility=${row.id}`}>
              letterhead
            </Link>
            ,{" "}
            <Link className="link" href={`/branding/templates?item=business-card&facility=${row.id}`}>
              business card
            </Link>
            , or{" "}
            <Link className="link" href={`/branding/templates?item=envelope&facility=${row.id}`}>
              envelope
            </Link>
            .
          </>
        }
      />
      <NoticeForm action={saveFacilityDetails} className="card max-w-3xl space-y-5 p-5 sm:p-6">
        <input type="hidden" name="id" value={row.id} />
        <label className="block text-sm">
          <span className="field-label">Name</span>
          <input name="display_name" required maxLength={FACILITY_FIELD_LIMITS.display_name} defaultValue={row.display_name} className={field} />
          <span className="field-hint">Shown in the template picker and file names. The printed name is part of the logo.</span>
        </label>

        <fieldset className="space-y-3">
          <legend className="field-label">Mailing address</legend>
          <label className="block text-sm">
            <span className="text-ink-muted">Street</span>
            <input name="street" maxLength={FACILITY_FIELD_LIMITS.street} defaultValue={row.street ?? ""} className={field} />
          </label>
          <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_6rem_8rem]">
            <label className="block text-sm">
              <span className="text-ink-muted">City</span>
              <input name="city" maxLength={FACILITY_FIELD_LIMITS.city} defaultValue={row.city ?? ""} className={field} />
            </label>
            <label className="block text-sm">
              <span className="text-ink-muted">State</span>
              <input name="state" maxLength={2} defaultValue={row.state ?? ""} placeholder="MD" className={`${field} uppercase`} />
            </label>
            <label className="block text-sm">
              <span className="text-ink-muted">ZIP</span>
              <input name="zip" maxLength={10} inputMode="numeric" defaultValue={row.zip ?? ""} placeholder="21215" className={field} />
            </label>
          </div>
        </fieldset>

        <label className="block text-sm">
          <span className="field-label">Website</span>
          <input name="website" maxLength={FACILITY_FIELD_LIMITS.website} defaultValue={row.website ?? ""} placeholder="www.autumnlakeexample.com" className={field} />
          <span className="field-hint">Printed in capitals on the letterhead and business cards.</span>
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="field-label">Main phone</span>
            <input name="main_phone" type="tel" maxLength={FACILITY_FIELD_LIMITS.phone} defaultValue={row.main_phone ?? ""} placeholder="410-555-0100" className={field} />
          </label>
          <label className="block text-sm">
            <span className="field-label">Fax</span>
            <input name="fax" type="tel" maxLength={FACILITY_FIELD_LIMITS.phone} defaultValue={row.fax ?? ""} placeholder="410-555-0101" className={field} />
          </label>
        </div>
        <p className="field-hint -mt-3">
          Business cards start with these as the O. and F. lines; each person can change them on their card. Letterheads and
          envelopes do not print phone or fax.
        </p>

        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="field-label">Branding kit (logo)</span>
            <select name="core_kit_id" defaultValue={row.core_kit_id ?? ""} className={field}>
              <option value="">Not linked</option>
              {kits.map((kit) => (
                <option key={kit.id} value={kit.id}>
                  {kit.name.replace(/^facility\s*·\s*/i, "")}
                </option>
              ))}
            </select>
          </label>
          <label className="block text-sm">
            <span className="field-label">Library facility</span>
            <select name="facility_id" defaultValue={row.facility_id ?? ""} className={field}>
              <option value="">None</option>
              {facilities
                .filter((f) => f.name.toLowerCase() !== "corporate")
                .map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
            </select>
          </label>
        </div>

        <label className="block text-sm">
          <span className="field-label">Notes</span>
          <textarea name="notes" rows={3} maxLength={FACILITY_FIELD_LIMITS.notes} defaultValue={row.notes ?? ""} className={field} />
          <span className="field-hint">For admins only. Never printed.</span>
        </label>

        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="needs_review" defaultChecked={row.needs_review} />
          Not checked yet (templates show a reminder until this is cleared)
        </label>

        <div className="flex items-center gap-3">
          <SubmitButton idle="Save details" pending="Saving…" />
          {row.updated_by_email ? (
            <span className="text-xs text-ink-muted">Last changed by {row.updated_by_email}</span>
          ) : null}
        </div>
      </NoticeForm>
    </>
  );
}
