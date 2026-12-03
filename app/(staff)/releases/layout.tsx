import { FileSignature } from "lucide-react";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { getFeatureFlags, photoReleasesEnabled } from "@/lib/feature-flags";

export const metadata = { title: "Releases" };

export default async function ReleasesLayout({ children }: { children: React.ReactNode }) {
  const flags = await getFeatureFlags();
  if (!photoReleasesEnabled(flags)) {
    return (
      <EmptyState
        icon={FileSignature}
        title="Photo releases are turned off"
        description="An admin can turn Photo releases back on under Settings, Compliance. Approve does not wait on a release while this is off."
        action={{ href: "/", label: "Back to Library" }}
      />
    );
  }
  return children;
}
