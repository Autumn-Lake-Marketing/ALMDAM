import { connection } from "next/server";
import { requireRole } from "@/lib/auth";
import { getExpiryBypassRole } from "@/lib/asset-expiry";
import { getFeatureFlags, photoReleasesEnabled } from "@/lib/feature-flags";
import { countExpiringReleases } from "@/lib/photo-releases";
import { SectionSettings } from "../section-settings";

export const metadata = { title: "Settings – Compliance" };

export default async function ComplianceSettingsPage() {
  await connection();
  const user = await requireRole("admin");
  if (user instanceof Response) return null;
  const flags = await getFeatureFlags();
  const releasesOn = photoReleasesEnabled(flags);
  const [bypass, expiring] = await Promise.all([
    getExpiryBypassRole(),
    releasesOn ? countExpiringReleases() : Promise.resolve(0),
  ]);
  return (
    <div className="space-y-6">
      <SectionSettings
        section="compliance"
        flags={flags}
        bypass={bypass}
        linkBadges={releasesOn ? { "releases-expiring": expiring } : undefined}
      />
    </div>
  );
}
