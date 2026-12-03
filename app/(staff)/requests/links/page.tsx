import { connection } from "next/server";
import { Link2 } from "lucide-react";
import { RequestLinksPanel } from "@/app/components/requests/RequestLinksPanel";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { listRequestLinks } from "@/lib/asset-requests";
import { listFacilities } from "@/lib/assets";
import { requireCapability } from "@/lib/auth";
import { getFeatureFlags, publicRequestLinksEnabled } from "@/lib/feature-flags";
import { isMissingRelation } from "@/lib/pg-errors";

export const metadata = { title: "Request links" };

export default async function RequestLinksPage() {
  await connection();
  const user = await requireCapability("requests");
  if (user instanceof Response) return null;
  const flags = await getFeatureFlags();
  if (!publicRequestLinksEnabled(flags)) {
    return (
      <EmptyState
        icon={Link2}
        title="Request links are turned off"
        description="An admin can turn public request links back on under Settings, Requests. Existing status pages keep working."
        action={{ href: "/requests", label: "Back to requests" }}
      />
    );
  }
  let links: Awaited<ReturnType<typeof listRequestLinks>> = [];
  let facilities: Awaited<ReturnType<typeof listFacilities>> = [];
  let unavailable = false;
  try {
    [links, facilities] = await Promise.all([listRequestLinks(), listFacilities()]);
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    unavailable = true;
  }
  return (
    <div>
      <PageHeader
        back={{ href: "/requests", label: "Requests" }}
        title="Request links"
        subtitle="A public form for a facility. It does not show the library."
      />
      {unavailable ? (
        <p className="text-sm text-ink-muted">Asset requests are not in the database yet. Apply the migration, then reload.</p>
      ) : (
        <RequestLinksPanel links={links} facilities={facilities} />
      )}
    </div>
  );
}
