import { NextResponse } from "next/server";
import { requireCapability, requireRole } from "@/lib/auth";
import { presentForPerson } from "@/lib/media-server";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { CONTENT_FILTERS, listAssets, type AssetStatus, type ContentFilter } from "@/lib/assets";
import { enforceAssetExpiry } from "@/lib/asset-expiry";
import { enforceReleaseRestrictions } from "@/lib/photo-releases";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const url = new URL(request.url);
  // `status=any` lists files waiting for review too: the Review queue (Approvers by default, or a grant).
  const auth = url.searchParams.get("status") === "any" ? await requireCapability("review_queue") : await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  const q = url.searchParams.get("q")?.trim() || undefined;
  const typeRaw = url.searchParams.get("type");
  const type = CONTENT_FILTERS.find((t) => t === typeRaw) as ContentFilter | undefined;
  const statusParam = url.searchParams.get("status");
  const status: AssetStatus[] =
    statusParam === "any"
      ? ["pending", "approved", "restricted", "rejected"]
      : statusParam === "restricted"
        ? ["approved", "restricted"]
        : ["approved"];
  const exclude = url.searchParams.getAll("exclude").filter(Boolean);
  await Promise.all([enforceAssetExpiry(), enforceReleaseRestrictions()]);
  const assets = await listAssets({
    q,
    type,
    status,
    excludeAssetIds: exclude,
    limit: 48,
    sort: "updated",
  });
  const media = await mediaDelivery({ assetIds: mediaIdsOf(assets) });
  return NextResponse.json({
    assets: assets.map((a) => {
      const shown = presentForPerson(auth, a, media);
      return {
        id: shown.id,
        filename: shown.filename,
        cloudinary_url: shown.cloudinary_url,
        media: shown.media,
        mime_type: shown.mime_type,
      };
    }),
  });
}
