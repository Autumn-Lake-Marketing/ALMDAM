import { requireRole } from "@/lib/auth";
import { dropboxImportEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { CoreImportClient } from "@/app/components/CoreImportClient";
import { PageHeader } from "@/app/components/ui/PageHeader";

export const metadata = { title: "Import branding logos" };

export default async function CoreImportPage() {
  const user = await requireRole("admin");
  if (user instanceof Response) return null;
  const flags = await getFeatureFlags();

  return (
    <>
      <PageHeader
        back={{ href: "/admin", label: "Admin" }}
        title="Import branding logos"
        subtitle="Bring a Dropbox folder of Corporate and Facility logos into Branding. Files already in a kit are skipped."
      />
      <CoreImportClient dropboxOn={dropboxImportEnabled(flags)} />
    </>
  );
}
