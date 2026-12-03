import { BarChart3 } from "lucide-react";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { analyticsEnabled, getFeatureFlags } from "@/lib/feature-flags";

export default async function AnalyticsLayout({ children }: { children: React.ReactNode }) {
  const flags = await getFeatureFlags();
  if (!analyticsEnabled(flags)) {
    return (
      <EmptyState
        icon={BarChart3}
        title="Analytics is turned off"
        description="An admin can turn analytics back on under Settings, General."
        action={{ href: "/", label: "Back to Library" }}
      />
    );
  }
  return children;
}
