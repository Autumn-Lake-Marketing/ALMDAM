import { NextResponse } from "next/server";
import { getFeatureFlag } from "@/lib/feature-flags";
import {
  COLLECTION_GONE_MESSAGE,
  galleryAccessLink,
  getCollectionWithChecks,
  getOpenShareByToken,
  listCollectionFiles,
} from "@/lib/collections";
import { readAppSession } from "@/lib/auth";
import { type AppRole } from "@/lib/auth-rules";
import { presentForClient } from "@/lib/media-server";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { resolveShareAccess, shareAccessDenied } from "@/lib/share-access";
import { screenWindowFrom } from "@/lib/screen-batches-rules";

export const runtime = "nodejs";

/**
 * One batch of a public gallery's files (a screen at a time; `/c/[token]` sends the first 100).
 * The same checks as the page and its ZIP, on every batch: the switch, the link, and who may open
 * it. Only approved, unexpired files (`isGalleryShareAssetEligible`), and no share-link lists.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  if (!(await getFeatureFlag("share_links_enabled"))) {
    return NextResponse.json({ error: "This link is unavailable." }, { status: 403 });
  }
  const { token } = await context.params;
  const link = await getOpenShareByToken(token);
  if (!link) return NextResponse.json({ error: COLLECTION_GONE_MESSAGE }, { status: 410 });
  const denied = shareAccessDenied(
    await resolveShareAccess({
      kind: "gallery",
      link: galleryAccessLink(link),
      cookieHeader: request.headers.get("cookie"),
    }),
  );
  if (denied) return denied;
  if (!(await getCollectionWithChecks(link.collection_id))) {
    return NextResponse.json({ error: COLLECTION_GONE_MESSAGE }, { status: 410 });
  }
  const url = new URL(request.url);
  const window = screenWindowFrom({ offset: url.searchParams.get("offset"), limit: url.searchParams.get("limit") });
  const page = await listCollectionFiles(link.collection_id, { kind: "gallery" }, window);
  // A signed-in guest gets what a signed-out visitor gets (batch 10-27b item 2): the link is the key.
  const session = await readAppSession();
  const viewerRole: AppRole = session?.active && session.role !== "guest" ? session.role : "viewer";
  const media = await mediaDelivery({ assetIds: mediaIdsOf(page.assets) });
  return NextResponse.json(
    {
      assets: page.assets.map((asset) => {
        const shown = presentForClient(viewerRole, asset, media);
        return { id: shown.id, filename: shown.filename, media: { grid: shown.media.grid } };
      }),
      total: page.total,
      offset: page.offset,
      hasMore: page.hasMore,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
