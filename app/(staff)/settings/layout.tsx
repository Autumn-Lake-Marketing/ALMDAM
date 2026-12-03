import { Suspense } from "react";
import { connection } from "next/server";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { WorkShortcuts } from "@/app/components/ui/WorkShortcuts";
import { loadWorkShortcuts } from "@/lib/work-menu";
import { requireRole } from "@/lib/auth";
import { getFeatureFlags } from "@/lib/feature-flags";
import { sectionEntries, SETTINGS_SECTIONS } from "@/lib/settings-registry";
import { HashHighlight } from "./hash-highlight";
import { LegacyAnchorRedirect } from "./legacy-anchor";
import { SettingsAlerts } from "./settings-alerts";
import { SettingsNav } from "./settings-nav";
import { SettingsSearch } from "./settings-search";

export const metadata = { title: "Settings" };

export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  await connection();
  const [user, flags] = await Promise.all([requireRole("admin"), getFeatureFlags()]);
  if (user instanceof Response) return null;
  // The common work pages as quick jumps (redesign mix); Settings itself is left out of its own row.
  const work = await loadWorkShortcuts(user, flags, "/settings");
  const items = SETTINGS_SECTIONS.filter((section) => sectionEntries(section.id, user.role).length > 0).map(
    (section) => ({
      id: section.id,
      href: section.path,
      label: section.label,
      icon: section.icon,
    }),
  );

  return (
    <div>
      <PageHeader
        title="Settings"
        subtitle="Who can sign in, and which features are on."
        back={{ href: "/admin", label: "Admin" }}
      />
      <WorkShortcuts links={work} />
      <SettingsSearch flags={flags} role={user.role} />
      <LegacyAnchorRedirect />
      <HashHighlight />
      <div className="mt-6 lg:grid lg:grid-cols-[14rem_minmax(0,1fr)] lg:items-start lg:gap-10">
        <SettingsNav items={items} />
        <div className="min-w-0 max-w-3xl">
          <Suspense fallback={null}>
            <SettingsAlerts />
          </Suspense>
          {children}
        </div>
      </div>
    </div>
  );
}
