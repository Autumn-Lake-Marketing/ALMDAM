import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { getAssetForDownload, isUuid } from "@/lib/assets";
import { mediaDelivery } from "@/lib/media-delivery";
import type { DownloadPresetSpec } from "@/lib/download-presets";
import { isWatermarkPosition, sanitizeWatermarkText } from "@/lib/library-share";
import { shareAssetDelivery } from "@/lib/share-delivery";
import { isWatermarkStyle } from "@/lib/watermark-mark";
import { can } from "@/lib/access-grant-rules";
import { hasRole } from "@/lib/auth-rules";

export const runtime = "nodejs";

const PREVIEW_PRESET: DownloadPresetSpec = {
  name: "Watermark preview",
  slug: "preview",
  format: "jpg",
  max_width: 480,
  max_height: null,
  quality: 70,
  crop_aspect: null,
};

/**
 * Watermark preview in the request fulfil dialog. Built with the same share delivery chain
 * the visitor will get, signed on the server, then a redirect. For people who make share links:
 * See Requests or View Collections (Approvers and Admins by default, or an access grant).
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  if (!can(auth, "requests") && !can(auth, "collections")) {
    return NextResponse.json({ error: "You do not have access to that." }, { status: 403 });
  }
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const params = new URL(request.url).searchParams;
  const styleParam = params.get("style") ?? "corner";
  const positionParam = params.get("position") ?? "se";
  if (!isWatermarkStyle(styleParam) || !isWatermarkPosition(positionParam)) {
    return NextResponse.json({ error: "Unknown watermark option." }, { status: 400 });
  }
  const asset = await getAssetForDownload(id);
  if (!asset) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // Only files this person can open: waiting for review needs the Review queue, archived an Approver.
  if (
    ((asset.status === "pending" || asset.status === "rejected") && !can(auth, "review_queue")) ||
    (asset.status === "archived" && !hasRole(auth.role, "approver"))
  ) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const url = shareAssetDelivery({
    publicId: asset.cloudinary_public_id,
    cloudinaryUrl: asset.cloudinary_url,
    mime: asset.mime_type,
    filename: asset.filename,
    preset: PREVIEW_PRESET,
    cloudNameFallback: process.env.CLOUDINARY_CLOUD_NAME ?? "",
    accessMode: "watermarked",
    watermark: {
      enabled: true,
      text: sanitizeWatermarkText(params.get("text") ?? ""),
      position: positionParam,
      style: styleParam,
    },
    attachment: false,
  });
  if (!url) return NextResponse.json({ error: "No preview for this file." }, { status: 400 });
  const media = await mediaDelivery({ rows: [asset] });
  const target = media.url(url, { assetId: asset.id, mime: asset.mime_type }, { audience: { kind: "link" }, lifetime: "view" });
  if (!target) return NextResponse.json({ error: "No preview for this file." }, { status: 400 });
  const response = NextResponse.redirect(new URL(target, request.url), 302);
  response.headers.set("Cache-Control", "private, max-age=300");
  return response;
}
