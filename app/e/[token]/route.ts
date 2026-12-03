import { after, NextResponse } from "next/server";
import { enforceAssetExpiry } from "@/lib/asset-expiry";
import { buildDownloadUrl, parseCloudinaryDelivery, titleFromFilename } from "@/lib/download-presets";
import { getActivePresetBySlug } from "@/lib/download-presets-db";
import { embedWindowCount } from "@/lib/embed-rate";
import { EMBED_PLACEHOLDER_PNG } from "@/lib/embed-placeholder";
import {
  embedBlockedHeaders,
  embedDecision,
  embedPresetAllowed,
  embedRendersPdfPage,
  embedServeHeaders,
  parseEmbedToken,
  refererHost,
  shouldRecordEmbedHit,
} from "@/lib/embed-rules";
import {
  assetHasBlockedRelease,
  getEmbedByToken,
  isMissingRelation,
  loadEmbedAsset,
  recordEmbedHit,
  type EmbedLinkRecord,
} from "@/lib/embeds";
import { embedLinksEnabled, getFeatureFlags, photoReleasesEnabled } from "@/lib/feature-flags";
import { enforceReleaseRestrictions } from "@/lib/photo-releases";
import { utcToday } from "@/lib/photo-release-rules";
import { mediaDelivery } from "@/lib/media-delivery";
import { fetchMedia } from "@/lib/media-fetch";

export const runtime = "nodejs";

/**
 * Public embed proxy. Every request re-checks the asset. Bytes are streamed
 * from Cloudinary; the response never redirects and never contains that URL.
 *
 * A successful response is cached for 5 minutes (`max-age=300`), so a revoke,
 * restrict, expiry, or the off switch takes effect on the next uncached
 * request. Blocked responses are `Cache-Control: no-store`. A `?v=` query
 * misses the cache immediately. The body of a block is a small grey PNG that
 * reads "Image unavailable" (410, or 404 while embed links are off).
 */

function placeholder(status: 404 | 410): NextResponse {
  return new NextResponse(EMBED_PLACEHOLDER_PNG, { status, headers: embedBlockedHeaders() });
}

function scheduleHit(input: {
  link: EmbedLinkRecord;
  referer: string | null;
  served: boolean;
  blockReason: string | null;
  origin: string;
  count: number;
}) {
  if (!shouldRecordEmbedHit({ countInWindow: input.count, served: input.served })) return;
  const payload = {
    linkId: input.link.id,
    assetId: input.link.asset_id,
    createdByEmail: input.link.created_by_email,
    refererHost: input.referer,
    served: input.served,
    blockReason: input.blockReason,
    origin: input.origin,
    record: true,
  };
  after(() => {
    void recordEmbedHit(payload).catch(() => {
      console.error("[embed] hit log failed");
    });
  });
}

export async function GET(request: Request, context: { params: Promise<{ token: string }> }) {
  const { token: raw } = await context.params;
  const flags = await getFeatureFlags();
  const flagState = {
    embed_links_enabled: embedLinksEnabled(flags),
    photo_releases_enabled: photoReleasesEnabled(flags),
  };
  const parsed = parseEmbedToken(raw);
  if (!parsed) {
    const decision = embedDecision(null, null, flagState);
    return placeholder(decision.serve ? 410 : decision.httpStatus);
  }

  let link: EmbedLinkRecord | null = null;
  try {
    link = await getEmbedByToken(parsed.token);
  } catch (error) {
    if (isMissingRelation(error)) return placeholder(404);
    throw error;
  }

  const origin = new URL(request.url).origin;
  const referer = refererHost(request.headers.get("referer"));
  const count = embedWindowCount(parsed.token);

  if (!flagState.embed_links_enabled) {
    if (link) scheduleHit({ link, referer, served: false, blockReason: "disabled", origin, count });
    return placeholder(404);
  }

  if (!link || link.revoked_at) {
    const decision = embedDecision(null, link, flagState);
    if (link && !decision.serve) {
      scheduleHit({ link, referer, served: false, blockReason: decision.reason, origin, count });
    }
    return placeholder(410);
  }

  await Promise.all([
    enforceAssetExpiry({ assetIds: [link.asset_id] }),
    enforceReleaseRestrictions({ assetIds: [link.asset_id] }),
  ]);

  const asset = await loadEmbedAsset(link.asset_id);
  const blocked =
    asset && flagState.photo_releases_enabled ? await assetHasBlockedRelease(link.asset_id, utcToday()) : false;
  const decision = embedDecision(asset ? { ...asset, blocked_release: blocked } : null, link, flagState);
  if (!decision.serve || !asset) {
    scheduleHit({
      link,
      referer,
      served: false,
      blockReason: decision.serve ? "missing" : decision.reason,
      origin,
      count,
    });
    return placeholder(decision.serve ? 410 : decision.httpStatus);
  }

  const preset = await getActivePresetBySlug(link.preset_slug);
  if (!preset || !embedPresetAllowed(asset.mime_type, preset).ok) {
    scheduleHit({ link, referer, served: false, blockReason: "unrenderable", origin, count });
    return placeholder(410);
  }

  const parsedDelivery = parseCloudinaryDelivery(asset.cloudinary_url);
  const cloudName = parsedDelivery?.cloudName || process.env.CLOUDINARY_CLOUD_NAME || "";
  const resourceType = parsedDelivery?.resourceType || (asset.mime_type.startsWith("video/") ? "video" : "image");
  const deliveryUrl = buildDownloadUrl({
    publicId: asset.cloudinary_public_id,
    resourceType,
    mime: asset.mime_type,
    title: titleFromFilename(asset.filename),
    filename: asset.filename,
    tags: [...asset.tags, ...asset.ai_tag_names],
    preset,
    cloudName,
    sourceExtension: parsedDelivery?.extension ?? null,
    attachment: false,
    // A PDF with a sized preset is its first page at that size (embeds only).
    pdfFirstPage: embedRendersPdfPage(asset.mime_type, preset.format),
  });
  if (!deliveryUrl) {
    scheduleHit({ link, referer, served: false, blockReason: "unrenderable", origin, count });
    return placeholder(410);
  }

  let upstream: Response;
  try {
    // Cloudinary, or the image engine for a file in R2 (made once, then read from R2).
    const media = await mediaDelivery({ assetIds: [asset.id] });
    upstream = await fetchMedia(media, deliveryUrl, { assetId: asset.id, mime: asset.mime_type }, {
      cache: "no-store",
      redirect: "follow",
      signal: AbortSignal.timeout(20_000),
    });
  } catch {
    scheduleHit({ link, referer, served: false, blockReason: "upstream", origin, count });
    return placeholder(410);
  }

  if (!upstream.ok || !upstream.body) {
    scheduleHit({ link, referer, served: false, blockReason: "upstream", origin, count });
    return placeholder(410);
  }

  scheduleHit({ link, referer, served: true, blockReason: null, origin, count });
  const headers = embedServeHeaders(upstream.headers.get("content-type"));
  const response = new NextResponse(upstream.body, { status: 200, headers });
  response.headers.delete("Location");
  return response;
}
