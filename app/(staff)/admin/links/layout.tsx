import { Link2 } from "lucide-react";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { getFeatureFlags, publicUploadLinksEnabled } from "@/lib/feature-flags";

export default async function LinksLayout({ children }: { children: React.ReactNode }) {
  const flags = await getFeatureFlags();
  if (!publicUploadLinksEnabled(flags)) {
    return (
      <EmptyState
        icon={Link2}
        title="Outside upload links are turned off"
        description="An admin can turn them back on under Settings, Sharing. Links you already sent stay in place and start working again when this is on."
        action={{ href: "/", label: "Back to Library" }}
      />
    );
  }
  return children;
}
