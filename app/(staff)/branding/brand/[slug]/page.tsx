import { connection } from "next/server";
import { notFound } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { hasRole } from "@/lib/auth-rules";
import { assetNeedsProtectedPreview } from "@/lib/guest-preview";
import { presentForClient } from "@/lib/media-server";
import { mediaDelivery, mediaIdsOf, type MediaDelivery } from "@/lib/media-delivery";
import { fetchMedia } from "@/lib/media-fetch";
import { CoreBrandStudio } from "@/app/components/CoreBrandStudio";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { Layers } from "lucide-react";
import { isSvgMime, logoSharedSizes, type LogoSharedSize } from "@/lib/core-download";
import { listActiveDownloadPresets } from "@/lib/download-presets-db";
import { getCoreBrand } from "@/lib/core-kits";
import { groupBrandLayouts, layoutFromSlug } from "@/lib/core-layout";
import { isMissingRelation } from "@/lib/pg-errors";
import { coreKitDisplayName, coreSectionId } from "@/lib/core-sections";
import { safeLibraryReturnHref } from "@/lib/library-query";
import { pictureRole } from "@/lib/access-grant-rules";

async function loadMasterSvgText(media: MediaDelivery, master: { id: string; cloudinary_url: string; mime_type: string }): Promise<string | null> {
  try {
    const res = await fetchMedia(media, master.cloudinary_url, { assetId: master.id, mime: master.mime_type });
    if (!res.ok) return null;
    const text = await res.text();
    return text.includes("<svg") ? text : null;
  } catch {
    return null;
  }
}

export const metadata = { title: "Brand" };

export default async function CoreBrandPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const user = await requireRole("viewer");
  if (user instanceof Response) return null;
  const { slug } = await params;
  const sp = await searchParams;
  // Viewers and contributors see approved files only; approvers also see pending and restricted ones.
  const storedKits = await getCoreBrand(slug, { includeUnapproved: hasRole(user.role, "approver") });
  if (!storedKits) notFound();
  const media = await mediaDelivery({ assetIds: storedKits.flatMap((kit) => mediaIdsOf(kit.variants)) });
  const kits = storedKits.map((kit) => ({
    ...kit,
    variants: kit.variants.map((variant) => presentForClient(pictureRole(user), variant, media)),
  }));

  const groups = groupBrandLayouts(kits);
  const initialLayout = layoutFromSlug(
    typeof sp.layout === "string" ? sp.layout : null,
    groups.map((group) => group.layout),
  );
  const masters = await Promise.all(
    storedKits.map(async (kit) => {
      const master = kit.master_svg_asset_id
        ? kit.variants.find((variant) => variant.id === kit.master_svg_asset_id)
        : null;
      const hideMaster =
        Boolean(master) && assetNeedsProtectedPreview(master!) && !hasRole(user.role, "approver");
      const text =
        !hideMaster && kit.tintable && master && isSvgMime(master.mime_type, master.filename)
          ? await loadMasterSvgText(media, master)
          : null;
      return [kit.id, text] as const;
    }),
  );
  const masterSvg = Object.fromEntries(masters);
  const corporate = slug === "corporate";
  const title = corporate ? "Corporate" : coreKitDisplayName(kits[0]?.name ?? "Brand");
  let sharedSizes: LogoSharedSize[] = [];
  try {
    sharedSizes = logoSharedSizes(await listActiveDownloadPresets());
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  const from = typeof sp.from === "string" ? sp.from : null;
  const section = corporate ? "corporate" : coreSectionId(kits[0]?.name ?? "");
  const back = from
    ? { href: safeLibraryReturnHref(from), label: "Library" }
    : section === "facility"
      ? { href: "/branding?section=facility", label: "Facilities" }
      : { href: "/branding", label: "Branding" };

  return (
    <div>
      <PageHeader
        back={back}
        title={title}
        subtitle="Every layout and color for this brand. Pick a layout, then add the files you need."
      />
      {kits.length === 0 ? (
        <EmptyState icon={Layers} title="No logos yet" description="Corporate logos will show up here after they are imported." />
      ) : (
        <CoreBrandStudio
          title={title}
          kits={kits.map((kit) => ({
            ...kit,
            cover_asset_id: null,
            masterSvgText: masterSvg[kit.id] ?? null,
          }))}
          layouts={groups}
          initialLayout={initialLayout}
          canEdit={hasRole(user.role, "contributor")}
          sharedSizes={sharedSizes}
        />
      )}
    </div>
  );
}
