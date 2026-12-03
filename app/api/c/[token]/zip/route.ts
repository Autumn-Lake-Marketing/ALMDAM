import { NextResponse } from "next/server";
import { getFeatureFlag } from "@/lib/feature-flags";
import {
  COLLECTION_GONE_MESSAGE,
  galleryAccessLink,
  getOpenShareByToken,
  zipCollection,
} from "@/lib/collections";
import { resolveShareAccess, shareAccessDenied } from "@/lib/share-access";

export const runtime = "nodejs";
// Streams files of up to 200 MB each; originals bigger than that are listed, not zipped.
export const maxDuration = 300;

export async function GET(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  // A signed-in guest is treated like a signed-out visitor: the link's own setting decides.
  if (!(await getFeatureFlag("share_links_enabled"))) {
    return NextResponse.json({ error: "This link is unavailable." }, { status: 403 });
  }
  const { token } = await context.params;
  const link = await getOpenShareByToken(token);
  if (!link) return NextResponse.json({ error: COLLECTION_GONE_MESSAGE }, { status: 410 });
  if (!link.allow_download) {
    return NextResponse.json({ error: "Downloads are not enabled for this link." }, { status: 403 });
  }
  const denied = shareAccessDenied(
    await resolveShareAccess({
      kind: "gallery",
      link: galleryAccessLink(link),
      cookieHeader: request.headers.get("cookie"),
    }),
  );
  if (denied) return denied;
  const zip = await zipCollection(link.collection_id, { audience: "public" });
  if (!zip) return NextResponse.json({ error: COLLECTION_GONE_MESSAGE }, { status: 410 });
  return new NextResponse(zip.stream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${zip.filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
