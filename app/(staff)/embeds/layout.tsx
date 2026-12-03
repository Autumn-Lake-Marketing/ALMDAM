import { Link2 } from "lucide-react";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { requireRole } from "@/lib/auth";
import { embedLinksEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { settingHref } from "@/lib/settings-registry";

export default async function EmbedsLayout({ children }: { children: React.ReactNode }) {
  const user = await requireRole("admin");
  if (user instanceof Response) return null;
  const flags = await getFeatureFlags();
  if (!embedLinksEnabled(flags)) {
    return (
      <EmptyState
        icon={Link2}
        title="Embed links are turned off"
        description="An admin can turn embed links back on under Settings, Sharing. Existing rows stay. Turning the toggle on serves non-revoked links again."
        action={{ href: settingHref("embed_links_enabled"), label: "Settings" }}
      />
    );
  }
  return children;
}
