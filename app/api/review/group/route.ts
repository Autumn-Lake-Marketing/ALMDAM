import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { ASSET_SOURCES, type AssetSource } from "@/lib/assets";
import { loadReviewGroupBatch, loadReviewSettings } from "@/lib/review-intake";
import { reviewRowsFor } from "@/lib/review-group-rows";
import { reviewGroupKeyFromParam } from "@/lib/review-groups";
import { screenWindowFrom } from "@/lib/screen-batches-rules";

export const runtime = "nodejs";

/**
 * The next batch of one Review upload or person (`mode` upload | person, `key`, optional `source`,
 * `offset`, `limit`): the same rows `/review/[batch]` and `/review/person/[key]` draw. Review queue.
 */
export async function GET(request: Request) {
  const user = await requireCapability("review_queue");
  if (user instanceof NextResponse) return user;
  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") === "person" ? "person" : "upload";
  const key = reviewGroupKeyFromParam(url.searchParams.get("key") ?? "");
  if (!key) return NextResponse.json({ error: "Which upload?" }, { status: 400 });
  const source = ASSET_SOURCES.find((item) => item === url.searchParams.get("source")) as AssetSource | undefined;
  const window = screenWindowFrom({ offset: url.searchParams.get("offset"), limit: url.searchParams.get("limit") });
  const [settings, batch] = await Promise.all([loadReviewSettings(), loadReviewGroupBatch({ source, mode, key }, window)]);
  const headers = { "Cache-Control": "private, no-store" };
  if (!batch) return NextResponse.json({ assets: [], total: 0, offset: window.offset, hasMore: false }, { headers });
  const rows = await reviewRowsFor(batch.assets, user, settings);
  return NextResponse.json({ ...rows, total: batch.total, offset: batch.offset, hasMore: batch.hasMore }, { headers });
}
