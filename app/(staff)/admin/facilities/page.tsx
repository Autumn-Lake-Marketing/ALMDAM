import Link from "next/link";
import { Building2 } from "lucide-react";
import { requireRole } from "@/lib/auth";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { FacilityDetailsMissingError, listFacilityDetails } from "@/lib/facility-details";
import { cityStateZip, type FacilityDetails } from "@/lib/facility-details-rules";

export const metadata = { title: "Facility details" };

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

export default async function FacilityDetailsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const [user, sp] = await Promise.all([requireRole("admin"), searchParams]);
  if (user instanceof Response) return null;

  const header = (
    <PageHeader
      back={{ href: "/admin", label: "Admin" }}
      title="Facility details"
      subtitle="The address, website, and phones printed on brand templates, and the Branding kit each facility's logo comes from."
    />
  );

  let rows: FacilityDetails[];
  try {
    rows = await listFacilityDetails();
  } catch (error) {
    if (!(error instanceof FacilityDetailsMissingError)) throw error;
    return (
      <>
        {header}
        <EmptyState
          icon={Building2}
          title="Facility details are not set up yet"
          description="Apply the migration 20261018120000_facility_details.sql. It creates the table and fills it from the facility letterheads."
        />
      </>
    );
  }

  const q = first(sp.q).trim().toLowerCase();
  const show = first(sp.show);
  const toCheck = rows.filter((row) => row.needs_review).length;
  const unlinked = rows.filter((row) => !row.core_kit_id).length;
  const visible = rows.filter((row) => {
    if (show === "review" && !row.needs_review) return false;
    if (show === "unlinked" && row.core_kit_id) return false;
    if (!q) return true;
    return [row.display_name, row.facility_name, row.street, row.city, row.website]
      .filter(Boolean)
      .some((value) => String(value).toLowerCase().includes(q));
  });

  return (
    <>
      {header}
      <form className="mb-4 flex flex-wrap items-end gap-3" action="/admin/facilities">
        <label className="block text-sm">
          <span className="field-label">Search</span>
          <input type="search" name="q" defaultValue={first(sp.q)} placeholder="Name, city, or website" className="field mt-1 w-64" />
        </label>
        <label className="block text-sm">
          <span className="field-label">Show</span>
          <select name="show" defaultValue={show} className="field mt-1">
            <option value="">All ({rows.length})</option>
            <option value="review">Not checked yet ({toCheck})</option>
            <option value="unlinked">No Branding kit linked ({unlinked})</option>
          </select>
        </label>
        <button type="submit" className="btn btn-secondary">
          Apply
        </button>
      </form>

      <div className="card overflow-x-auto">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">Facility</th>
              <th scope="col">Address</th>
              <th scope="col">Website</th>
              <th scope="col">Main phone</th>
              <th scope="col">Branding kit</th>
              <th scope="col">
                <span className="sr-only">Edit</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {visible.length === 0 ? (
              <tr>
                <td colSpan={6} className="text-ink-muted">
                  No facilities match.
                </td>
              </tr>
            ) : (
              visible.map((row) => (
                <tr key={row.id}>
                  <td>
                    <span className="font-medium text-ink">{row.display_name}</span>
                    {row.needs_review ? <span className="badge ml-2">Not checked</span> : null}
                  </td>
                  <td className="text-ink-muted">
                    {row.street ? (
                      <>
                        {row.street}
                        <br />
                        {cityStateZip(row)}
                      </>
                    ) : (
                      <span className="italic">No address</span>
                    )}
                  </td>
                  <td className="text-ink-muted">{row.website ?? <span className="italic">None</span>}</td>
                  <td className="text-ink-muted">{row.main_phone ?? <span className="italic">None</span>}</td>
                  <td className="text-ink-muted">
                    {row.core_kit_name ? row.core_kit_name.replace(/^facility\s*·\s*/i, "") : <span className="italic">Not linked</span>}
                  </td>
                  <td className="text-right">
                    <Link href={`/admin/facilities/${row.id}`} className="btn btn-secondary btn-sm">
                      Edit
                    </Link>
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
