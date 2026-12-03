import { Inbox } from "lucide-react";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { requireRole } from "@/lib/auth";
import { assetRequestsEnabled, getFeatureFlags } from "@/lib/feature-flags";

export default async function RequestsLayout({ children }: { children: React.ReactNode }) {
  // Guests open My requests for their own access requests (batch 10-28, item 3); every page below
  // checks its own role or capability.
  const user = await requireRole("guest");
  if (user instanceof Response) return null;
  const flags = await getFeatureFlags();
  if (!assetRequestsEnabled(flags)) {
    return (
      <EmptyState
        icon={Inbox}
        title="Requests are turned off"
        description="An admin can turn asset requests back on under Settings, Requests."
        action={{ href: "/", label: "Back to Library" }}
      />
    );
  }
  return children;
}
