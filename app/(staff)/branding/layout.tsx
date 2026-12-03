import { Layers } from "lucide-react";
import { BrandingShell, CoreDownloadProvider } from "@/app/components/CoreDownloadTray";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { coreAssetsEnabled, getFeatureFlags } from "@/lib/feature-flags";

export const metadata = { title: "Branding" };

export default async function CoreLayout({ children }: { children: React.ReactNode }) {
  const flags = await getFeatureFlags();
  if (!coreAssetsEnabled(flags)) {
    return (
      <EmptyState
        icon={Layers}
        title="Branding is turned off"
        description="An admin can turn Branding back on under Settings, Library. Files already imported stay in the library."
        action={{ href: "/", label: "Back to Library" }}
      />
    );
  }
  // The download tray slides in on the right once something is added (item 1); hidden before that.
  return (
    <CoreDownloadProvider>
      <BrandingShell>{children}</BrandingShell>
    </CoreDownloadProvider>
  );
}
