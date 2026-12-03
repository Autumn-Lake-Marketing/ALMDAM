import { after, NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { presentForPerson } from "@/lib/media-server";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { enforceAssetExpiry } from "@/lib/asset-expiry";
import { incrementAssetView, isUuid } from "@/lib/assets";
import { getFeatureFlags, similarAssetsEnabled } from "@/lib/feature-flags";
import { enforceReleaseRestrictions } from "@/lib/photo-releases";
import { listSimilarAssets } from "@/lib/similar-assets";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  const flags = await getFeatureFlags();
  if (!similarAssetsEnabled(flags)) {
    return NextResponse.json({ error: "More like this is turned off." }, { status: 403 });
  }
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  await Promise.all([enforceAssetExpiry({ assetIds: [id] }), enforceReleaseRestrictions({ assetIds: [id] })]);
  // Not found and no access answer alike, so the reply does not say whether the file exists.
  const similar = await listSimilarAssets(id, auth);
  if (!similar) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // The file page's load asks for this once; `view=1` also counts that view (Nov 12 speed list,
  // item 16), so the page makes no separate view request. Only after the open check passed.
  if (new URL(request.url).searchParams.get("view") === "1") after(() => incrementAssetView(id));
  const media = await mediaDelivery({ assetIds: mediaIdsOf(similar) });
  const assets = similar.map((asset) => presentForPerson(auth, asset, media));
  return NextResponse.json(
    { assets },
    { headers: { "Cache-Control": "no-store" } },
  );
}
