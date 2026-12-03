import { headers } from "next/headers";
import { connection } from "next/server";
import { notFound, redirect } from "next/navigation";
import { ShareAccessBlock } from "@/app/components/ShareAccessBlock";
import { ShareGallery, type ShareGalleryAsset } from "@/app/components/ShareGallery";
import { PublicMessage, PublicShell } from "@/app/components/ui/PublicShell";
import { getCollection } from "@/lib/collections";
import { presetsForMime } from "@/lib/download-presets";
import { builtinBySlug, pixelLine } from "@/lib/download-sizes";
import { listActiveDownloadPresets } from "@/lib/download-presets-db";
import { filterLibraryShareAssets, isLibraryShareOpen } from "@/lib/library-share";
import { accessGrantAssetId, getLibraryShareByToken, libraryAccessLink, listLibraryShareAssets } from "@/lib/library-shares";
import { enforceAssetExpiry } from "@/lib/asset-expiry";
import { enforceReleaseRestrictions } from "@/lib/photo-releases";
import { recordShareOpen } from "@/lib/share-opens";
import { getFeatureFlag } from "@/lib/feature-flags";
import { readAppSession } from "@/lib/auth";
import { hasRole } from "@/lib/auth-rules";
import { protectedPreviewUrl } from "@/lib/cloudinary";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { assetNeedsProtectedPreview } from "@/lib/guest-preview";
import { clientAddress, hashShareIp, resolveShareAccess } from "@/lib/share-access";
import { shareLoginPath } from "@/lib/share-access-rules";
import { shareAssetDelivery, SHARE_PREVIEW_PRESET } from "@/lib/share-delivery";
import { SHARE_VIEW_ONLY_NOTE, shareLinkDownloads } from "@/lib/view-only-rules";

export const metadata = { title: "Shared files", robots: { index: false, follow: false } };

const PREVIEW = SHARE_PREVIEW_PRESET;

export default async function LibrarySharePage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  await connection();
  if (!(await getFeatureFlag("share_links_enabled"))) {
    return <PublicMessage>This link is unavailable.</PublicMessage>;
  }
  const { token } = await params;
  const link = await getLibraryShareByToken(token);
  if (!link || !isLibraryShareOpen(link)) notFound();

  const headerList = await headers();
  const decision = await resolveShareAccess({
    kind: "library",
    link: libraryAccessLink(link),
    cookieHeader: headerList.get("cookie"),
  });
  if (decision === "need_login") redirect(shareLoginPath("library", link.token));
  if (decision !== "allow") {
    return <ShareAccessBlock decision={decision} token={link.token} endpoint="/api/s/access" title="Shared collection" />;
  }

  const session = await readAppSession();
  await Promise.all([
    enforceAssetExpiry({ collectionId: link.collection_id }),
    enforceReleaseRestrictions({ collectionId: link.collection_id }),
    recordShareOpen({
      kind: "library",
      linkId: link.id,
      token: link.token,
      actorEmail: session?.active ? session.email : null,
      accessMode: link.viewer_access,
      ipHash: hashShareIp(clientAddress(headerList)),
    }),
  ]);
  const [library, rows, presets, grantAssetId] = await Promise.all([
    getCollection(link.collection_id),
    listLibraryShareAssets(link.collection_id),
    listActiveDownloadPresets(),
    accessGrantAssetId(link.collection_id, link.token),
  ]);
  if (!library) notFound();

  // A signed-in guest gets exactly what a signed-out visitor gets: the link's own full or
  // watermarked setting decides the picture and the downloads (the link is the key).
  const seesCleanRestricted = Boolean(session?.active && hasRole(session.role, "approver"));
  const watermark = {
    enabled: link.watermark_enabled,
    text: link.watermark_text,
    position: link.watermark_position,
    style: link.watermark_style,
  };
  const cloudNameFallback = process.env.CLOUDINARY_CLOUD_NAME || "";
  const shared = filterLibraryShareAssets(rows, grantAssetId);
  const media = await mediaDelivery({ assetIds: mediaIdsOf(shared) });
  // Watermarked links are view only (Oct 29, 2026, item 1): no download of any size, and the
  // download route refuses them too. "Full picture + downloads" links keep every size.
  const downloadsOn = shareLinkDownloads(link.access_mode);
  const assets: ShareGalleryAsset[] = shared.map((asset) => {
    // A file the image engine cannot make sizes of (videos, Photoshop, HEIC, ...) offers Original only.
    const choices = media.originalOnly(asset) ? presets.filter((preset) => preset.format === "original") : presetsForMime(presets, asset.mime_type);
    const downloads = !downloadsOn
      ? []
      : choices.length > 0
        ? choices.map((preset) => {
            const builtin = builtinBySlug(preset.slug);
            const pixels = pixelLine(preset);
            const use = preset.use_line || builtin?.use || null;
            return {
              name: preset.name,
              href: `/api/share/${encodeURIComponent(link.token)}/download?asset=${asset.id}&preset=${encodeURIComponent(preset.slug)}`,
              group: preset.menu_group ?? builtin?.group ?? null,
              detail: [pixels, use].filter(Boolean).join(" · ") || null,
            };
          })
        : [
            {
              name: "Download",
              href: `/api/share/${encodeURIComponent(link.token)}/download?asset=${asset.id}&preset=original`,
            },
          ];
    // A Full link hands out the clean file, so its one restricted file (an access-request link) is
    // shown clean too: a watermarked picture never comes with a download.
    const protect = !downloadsOn && !seesCleanRestricted && assetNeedsProtectedPreview(asset);
    const preview = protect
      ? protectedPreviewUrl(asset.cloudinary_url, asset.mime_type, { assetId: asset.id })
      : shareAssetDelivery({
          publicId: asset.cloudinary_public_id,
          cloudinaryUrl: asset.cloudinary_url,
          mime: asset.mime_type,
          filename: asset.filename,
          preset: PREVIEW,
          cloudNameFallback,
          accessMode: link.access_mode,
          watermark,
          attachment: false,
        });
    // This page already decided clean, watermarked, or marked; the link only carries that picture.
    const shown = preview ?? "";
    const previewUrl = media.url(shown, { assetId: asset.id, mime: asset.mime_type }, { audience: { kind: "link" }, lifetime: "view" });
    return {
      id: asset.id,
      filename: asset.filename,
      previewUrl: previewUrl || null,
      downloads,
    };
  });

  const note = downloadsOn ? null : SHARE_VIEW_ONLY_NOTE;

  return (
    <PublicShell>
      <ShareGallery
        title={library.name}
        description={library.description}
        note={note}
        assets={assets}
        eyebrow={library.file_link_asset_id ? "Shared file" : undefined}
      />
    </PublicShell>
  );
}
