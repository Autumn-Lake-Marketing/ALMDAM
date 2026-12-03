import { after, NextResponse } from "next/server";
import { isUuid } from "@/lib/assets";
import { isOriginalOnlyMime } from "@/lib/download-presets";
import { getActivePresetBySlug, logDownloadEvent } from "@/lib/download-presets-db";
import { isLibraryShareAssetEligible, isLibraryShareOpen, shareDownloadActor } from "@/lib/library-share";
import { accessGrantAssetId, getLibraryShareAsset, getLibraryShareByToken, libraryAccessLink } from "@/lib/library-shares";
import { enforceAssetExpiry } from "@/lib/asset-expiry";
import { enforceReleaseRestrictions } from "@/lib/photo-releases";
import { getFeatureFlag } from "@/lib/feature-flags";
import { resolveShareAccess, shareAccessDenied } from "@/lib/share-access";
import { shareAssetDelivery } from "@/lib/share-delivery";
import { mediaDelivery } from "@/lib/media-delivery";
import { originalDownloadUrl, originalRefFromRow } from "@/lib/originals";
import { SHARE_VIEW_ONLY_ERROR, shareLinkDownloads } from "@/lib/view-only-rules";

export const runtime = "nodejs";

/**
 * Public library download. The token is the capability. Restricted files are 404
 * unless this link is the access-request grant for that file. Watermarked links are view only
 * (Oct 29, 2026, item 1): every download on them is refused with 403, so only "Full picture +
 * downloads" links get here. A signed-in guest is treated like a signed-out visitor: the
 * link's own setting decides (Oct 27, 2026, batch 10-27b item 2).
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  if (!(await getFeatureFlag("share_links_enabled"))) {
    return NextResponse.json({ error: "This link is unavailable." }, { status: 403 });
  }
  const { token } = await context.params;
  const link = await getLibraryShareByToken(token);
  if (!link || !isLibraryShareOpen(link)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }
  const denied = shareAccessDenied(
    await resolveShareAccess({
      kind: "library",
      link: libraryAccessLink(link),
      cookieHeader: request.headers.get("cookie"),
    }),
  );
  if (denied) return denied;
  if (!shareLinkDownloads(link.access_mode)) {
    return NextResponse.json({ error: SHARE_VIEW_ONLY_ERROR }, { status: 403 });
  }

  const params = new URL(request.url).searchParams;
  const assetId = params.get("asset")?.trim() ?? "";
  if (!isUuid(assetId)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const requested = params.get("preset")?.trim().toLowerCase() || "original";
  const presetPromise = getActivePresetBySlug(requested);
  await Promise.all([
    enforceAssetExpiry({ assetIds: [assetId] }),
    enforceReleaseRestrictions({ assetIds: [assetId] }),
  ]);
  const [asset, presetFirst, grantAssetId] = await Promise.all([
    getLibraryShareAsset(link.collection_id, assetId),
    presetPromise,
    accessGrantAssetId(link.collection_id, link.token),
  ]);
  if (!asset || !isLibraryShareAssetEligible(asset, grantAssetId)) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const preset = presetFirst;
  if (!preset) return NextResponse.json({ error: "Unknown download size." }, { status: 404 });

  if (isOriginalOnlyMime(asset.mime_type) && preset.format !== "original") {
    return NextResponse.json(
      { error: "SVG and PDF files can only be downloaded as Original." },
      { status: 400 },
    );
  }

  // Files over the Cloudinary limit: a full link's Original is the stored copy (R2 or, for older
  // rows, Supabase). A file kept only in storage has no other sizes.
  const media = await mediaDelivery({ rows: [asset] });
  const storageOnly = media.originalOnly(asset);
  if (storageOnly && preset.format !== "original") {
    return NextResponse.json({ error: "This file can only be downloaded as Original." }, { status: 400 });
  }
  const storedOriginal = originalRefFromRow(asset);
  if (storedOriginal && preset.format === "original") {
    let signed: string;
    try {
      signed = await originalDownloadUrl(storedOriginal, asset.filename);
    } catch {
      return NextResponse.json({ error: "Could not open the original. Try again." }, { status: 503 });
    }
    const originalAssetId = asset.id;
    const originalPresetId = preset.id;
    const originalActor = shareDownloadActor(link.token);
    after(() => {
      void logDownloadEvent({ assetId: originalAssetId, presetId: originalPresetId, userEmail: originalActor }).catch(
        () => undefined,
      );
    });
    const response = NextResponse.redirect(signed, 302);
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("Referrer-Policy", "no-referrer");
    return response;
  }

  const url = shareAssetDelivery({
    publicId: asset.cloudinary_public_id,
    cloudinaryUrl: asset.cloudinary_url,
    mime: asset.mime_type,
    filename: asset.filename,
    preset,
    cloudNameFallback: process.env.CLOUDINARY_CLOUD_NAME || "",
    accessMode: link.access_mode,
    watermark: {
      enabled: link.watermark_enabled,
      text: link.watermark_text,
      position: link.watermark_position,
      style: link.watermark_style,
    },
  });
  if (!url) {
    return NextResponse.json({ error: "Could not build a download for this file." }, { status: 400 });
  }

  // The image engine makes this size; "" when it cannot (a type it does not draw).
  const target = media.url(url, { assetId: asset.id, mime: asset.mime_type }, { audience: { kind: "link" } });
  if (!target) return NextResponse.json({ error: "This file can only be downloaded as Original." }, { status: 400 });

  const loggedAssetId = asset.id;
  const presetId = preset.id;
  const userEmail = shareDownloadActor(link.token);
  after(() => {
    void logDownloadEvent({ assetId: loggedAssetId, presetId, userEmail }).catch(() => undefined);
  });

  const response = NextResponse.redirect(new URL(target, request.url), 302);
  response.headers.set("Cache-Control", "no-store");
  return response;
}
