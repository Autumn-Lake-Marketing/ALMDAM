import Link from "next/link";
import { Layers } from "lucide-react";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { requireCapability } from "@/lib/auth";
import { listFacilities } from "@/lib/assets";
import { listRegions } from "@/lib/regions";
import { assetExpiryEnabled, coreAssetsEnabled, dropboxImportEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { UploadForm } from "@/app/components/UploadForm";
import { maxOriginalBytes } from "@/lib/originals-config";
import { r2OriginalsActive } from "@/lib/originals";
import { can } from "@/lib/access-grant-rules";
import { reachesCollections } from "@/lib/collection-access-rules";
import { UPLOAD_FROM_PARAM, uploadReturnLabel, uploadReturnPath } from "@/lib/upload-return-rules";

export const metadata = { title: "Upload" };

export default async function UploadPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const user = await requireCapability("upload");
  if (user instanceof Response) return null;
  const [sp, facilities, regions, flags, r2] = await Promise.all([
    searchParams,
    listFacilities(),
    listRegions(),
    getFeatureFlags(),
    r2OriginalsActive(),
  ]);
  const { error } = sp;
  const coreOn = coreAssetsEnabled(flags);
  // Back to the page Upload was opened from (batch 10-28, item 1), only if this person may open it.
  const from = sp[UPLOAD_FROM_PARAM];
  const returnTo = uploadReturnPath(typeof from === "string" ? from : null, { ...user, collections: reachesCollections(user) });

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader back={{ href: returnTo, label: uploadReturnLabel(returnTo) }} title="Upload" subtitle="Add files to the Library. Approvers review them before they go live." />
      {coreOn ? (
        <div className="alert mb-5 flex flex-wrap items-center gap-x-2 gap-y-1 border-border bg-subtle text-ink-muted">
          <Layers className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
          <span>
            Uploading logos or wordmarks?{" "}
            <Link href="/branding/new" className="link">
              Upload branding asset
            </Link>{" "}
            instead — one kit, labeled variants, download builder.
          </span>
        </div>
      ) : null}

      <UploadForm
        me={{ id: user.id, email: user.email, displayName: user.displayName ?? null }}
        facilities={facilities}
        regions={regions}
        error={typeof error === "string" ? error : undefined}
        dropboxAppKey={dropboxImportEnabled(flags) ? process.env.NEXT_PUBLIC_DROPBOX_APP_KEY : undefined}
        expiryEnabled={assetExpiryEnabled(flags)}
        maxBytes={maxOriginalBytes(r2)}
        returnTo={returnTo}
        reviewHref={can(user, "review_queue") ? "/review" : null}
      />
    </div>
  );
}
