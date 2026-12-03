import { ScrollText } from "lucide-react";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { activityLogEnabled, getFeatureFlags } from "@/lib/feature-flags";

export default async function ActivityLayout({ children }: { children: React.ReactNode }) {
  const flags = await getFeatureFlags();
  if (!activityLogEnabled(flags)) {
    return (
      <EmptyState
        icon={ScrollText}
        title="Activity log is turned off"
        description="An admin can turn the activity log back on under Settings, General."
        action={{ href: "/", label: "Back to Library" }}
      />
    );
  }
  return children;
}
