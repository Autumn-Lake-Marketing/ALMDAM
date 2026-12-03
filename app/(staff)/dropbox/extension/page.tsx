import Link from "next/link";
import { Upload } from "lucide-react";
import { requireCapability } from "@/lib/auth";
import { listFacilities } from "@/lib/assets";
import { DropboxExtensionForm } from "@/app/components/DropboxExtensionForm";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { firstSearchParam, parseExtensionFileIds } from "@/lib/dropbox";
import { dropboxImportEnabled, getFeatureFlags } from "@/lib/feature-flags";

export const metadata = { title: "Dropbox" };

export default async function DropboxExtensionPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const user = await requireCapability("upload");
  if (user instanceof Response) return null;
  if (!dropboxImportEnabled(await getFeatureFlags())) {
    return (
      <EmptyState
        icon={Upload}
        title="Dropbox import is turned off"
        description="An admin can turn Dropbox import back on under Settings, Integrations. Upload from this computer still works."
        action={{ href: "/upload", label: "Back to Upload" }}
      />
    );
  }
  const [sp, facilities] = await Promise.all([searchParams, listFacilities()]);
  const fileIds = parseExtensionFileIds(sp);
  const error = firstSearchParam(sp, "error");
  const dropboxTeamRole = firstSearchParam(sp, "require_role");

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Link
        href="/upload"
        className="back-link"
      >
        ← Upload
      </Link>
      <DropboxExtensionForm
        facilities={facilities}
        fileIds={fileIds}
        requireRole={dropboxTeamRole}
        error={error || undefined}
        me={{ id: user.id, email: user.email, displayName: user.displayName ?? null }}
      />
    </div>
  );
}
