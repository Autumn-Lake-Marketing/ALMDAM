import { connection } from "next/server";
import { Palette } from "lucide-react";
import { requireRole } from "@/lib/auth";
import { hasRole } from "@/lib/auth-rules";
import { BrandTemplateStudio, type StudioFacility } from "@/app/components/BrandTemplateStudio";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { emailArt, previewArt, previewFontFiles } from "@/lib/brand-template-assets";
import { templateFontCss } from "@/lib/brand-template-html";
import { CORPORATE_CHOICE, TEMPLATE_ITEMS, isTemplateItemId, type TemplateItemId } from "@/lib/brand-template-rules";
import { FacilityDetailsMissingError, listFacilityDetails } from "@/lib/facility-details";
import type { FacilityDetails } from "@/lib/facility-details-rules";

export const metadata = { title: "Brand templates" };

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

export default async function BrandTemplatesPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const [user, sp] = await Promise.all([requireRole("viewer"), searchParams]);
  if (user instanceof Response) return null;

  let rows: FacilityDetails[] | null;
  try {
    rows = await listFacilityDetails();
  } catch (error) {
    if (!(error instanceof FacilityDetailsMissingError)) throw error;
    rows = null;
  }

  const header = (
    <PageHeader
      back={{ href: "/branding", label: "Branding" }}
      title="Brand templates"
      subtitle="Pick an item and a facility. The facility's logo, address, and website fill in, and you can download a print PDF or PNG."
    />
  );

  if (!rows) {
    return (
      <>
        {header}
        <EmptyState
          icon={Palette}
          title="Facility details are not set up yet"
          description="An admin needs to apply the facility details migration (20261018120000_facility_details.sql) before templates can be made."
        />
      </>
    );
  }

  const facilities: StudioFacility[] = rows.map((row) => ({
    id: row.id,
    name: row.display_name,
    needsReview: row.needs_review,
    linked: Boolean(row.core_kit_id),
  }));
  const rawItem = first(sp.item);
  const initialItem: TemplateItemId = isTemplateItemId(rawItem) ? rawItem : TEMPLATE_ITEMS[0].id;
  const rawFacility = first(sp.facility);
  const initialFacility =
    rawFacility === CORPORATE_CHOICE || facilities.some((f) => f.id === rawFacility) ? rawFacility : "";

  return (
    <>
      {header}
      {/* Template fonts for the live preview (the preview lives in a shadow root and uses document fonts). */}
      <style>{templateFontCss(previewFontFiles())}</style>
      <BrandTemplateStudio
        facilities={facilities}
        previewArt={previewArt()}
        emailArt={emailArt()}
        initialItem={initialItem}
        initialFacility={initialFacility}
        isAdmin={hasRole(user.role, "admin")}
      />
    </>
  );
}
