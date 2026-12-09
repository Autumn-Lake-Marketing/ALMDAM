import { connection } from "next/server";
import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { hasRole } from "@/lib/auth-rules";
import { listFacilities } from "@/lib/assets";
import { getRelease, listReleaseAssets } from "@/lib/photo-releases";
import { presentForClient } from "@/lib/media-server";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { utcToday } from "@/lib/photo-release-rules";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { ReleaseDetailClient } from "@/app/components/releases/ReleaseDetailClient";
import { subjectSummary } from "@/app/components/releases/ReleaseStatusPill";
import { pictureRole } from "@/lib/access-grant-rules";

export const metadata = { title: "Photo release" };

export default async function ReleasePage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const user = await requireRole("approver");
  if (user instanceof Response) return null;
  const { id } = await params;
  const sp = await searchParams;
  const [release, assets, facilities] = await Promise.all([getRelease(id), listReleaseAssets(id), listFacilities()]);
  if (!release) notFound();
  const media = await mediaDelivery({ assetIds: mediaIdsOf(assets) });

  return (
    <>
      <PageHeader
        back={{ href: "/releases", label: "Photo releases" }}
        title={`Photo release · ${subjectSummary(release.subjects)}`}
        subtitle="Form file access is limited to approvers and admins."
      />
      <ReleaseDetailClient
        release={release}
        assets={assets.map((asset) => presentForClient(pictureRole(user), asset, media))}
        facilities={facilities}
        today={utcToday()}
        isAdmin={hasRole(user.role, "admin")}
        uploadFailed={sp.upload === "failed"}
      />
    </>
  );
}
