import Link from "next/link";
import { connection } from "next/server";
import { notFound } from "next/navigation";
import { Layers } from "lucide-react";
import { requireRole } from "@/lib/auth";
import { hasRole } from "@/lib/auth-rules";
import { getCoreAsset } from "@/lib/core-assets";
import { coreAssetBrandHref, coreAssetTitle, deliveryForFile, previewTileMatte } from "@/lib/core-layout";
import { coreKitDisplayName } from "@/lib/core-sections";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { presentForClient } from "@/lib/media-server";
import { AssetImage } from "@/app/components/AssetPreview";
import { TrimmedLogo } from "@/app/components/TrimmedLogo";
import { mayHaveClearMargins } from "@/lib/alpha-trim";
import { formatBytes, plainType } from "@/app/components/AssetPageParts";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { pictureRole } from "@/lib/access-grant-rules";

export const metadata = { title: "Branding asset" };

const STATUS_WORDS: Record<string, string> = {
  pending: "Pending",
  restricted: "Restricted",
  rejected: "Needs changes",
  archived: "Archived",
};

/**
 * One Branding core asset (a logo layout inside a kit) and every version of it: the colours and
 * formats. Downloads still go through the brand page's builder. Same visibility as the brand page:
 * Viewers and Contributors see approved, unexpired versions; Approvers and Admins see all.
 */
export default async function CoreAssetPage({ params }: { params: Promise<{ id: string }> }) {
  await connection();
  const user = await requireRole("viewer");
  if (user instanceof Response) return null;
  const { id } = await params;
  const core = await getCoreAsset(id, { includeUnapproved: hasRole(user.role, "approver") });
  if (!core) notFound();
  const media = await mediaDelivery({ assetIds: mediaIdsOf(core.versions) });
  const versions = core.versions.map((version) => presentForClient(pictureRole(user), version, media));
  const title = coreAssetTitle(core);
  const brandHref = coreAssetBrandHref(core);

  return (
    <div>
      <PageHeader
        back={{ href: brandHref, label: coreKitDisplayName(core.kit_name) }}
        title={title}
        subtitle={`${versions.length} ${versions.length === 1 ? "version" : "versions"} of this logo. Pick colours and sizes on the brand page.`}
        actions={
          <Link href={brandHref} className="btn btn-primary">
            Download from the brand page
          </Link>
        }
      />
      {versions.length === 0 ? (
        <EmptyState icon={Layers} title="No versions to show" description="Files for this logo are not approved yet." />
      ) : (
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4" aria-label="Versions">
          {versions.map((version) => {
            const delivery = deliveryForFile(version.mime_type, version.filename, version.has_alpha);
            const tile = previewTileMatte(version.filename, version.label);
            return (
              <li key={version.id}>
                <Link
                  href={`/assets/${version.id}`}
                  className="card group block h-full overflow-hidden transition-[box-shadow,border-color] hover:border-border-strong hover:shadow-raised"
                >
                  <span className={`block border-b border-border p-3 ${tile === "black" ? "bg-black" : "bg-white"}`}>
                    {version.media.core && mayHaveClearMargins(version.mime_type, version.filename) ? (
                      <TrimmedLogo src={version.media.core} alt={version.label} className="aspect-[4/3] w-full" />
                    ) : version.media.core ? (
                      <AssetImage src={version.media.core} alt={version.label} objectFit="contain" matte={tile} className="aspect-[4/3] w-full" />
                    ) : (
                      <span className="flex aspect-[4/3] w-full items-center justify-center text-sm text-ink-muted">
                        {plainType(version.mime_type)}
                      </span>
                    )}
                  </span>
                  <span className="block space-y-0.5 px-3.5 py-3">
                    <span className="block truncate text-sm font-semibold text-ink">{version.label}</span>
                    <span className="block text-xs text-ink-muted">
                      {plainType(version.mime_type)} · {formatBytes(version.file_size_bytes)} · {delivery.label}
                    </span>
                    {STATUS_WORDS[version.status] ? <span className="badge mt-1">{STATUS_WORDS[version.status]}</span> : null}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
