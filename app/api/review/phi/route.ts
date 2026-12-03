import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { getFeatureFlags, ocrPhiEnabled } from "@/lib/feature-flags";
import { listOpenPhiQueuePage } from "@/lib/phi-reviews";
import { screenWindowFrom } from "@/lib/screen-batches-rules";

export const runtime = "nodejs";

/**
 * The next screen of Review's PHI tab (`offset`, `limit`; `consumed` says how many queue rows it
 * read). Review queue; 403 while text-in-image reading is off, like the tab.
 */
export async function GET(request: Request) {
  const user = await requireCapability("review_queue");
  if (user instanceof NextResponse) return user;
  if (!ocrPhiEnabled(await getFeatureFlags())) {
    return NextResponse.json({ error: "Text in image is turned off." }, { status: 403 });
  }
  const url = new URL(request.url);
  const window = screenWindowFrom({ offset: url.searchParams.get("offset"), limit: url.searchParams.get("limit") });
  const page = await listOpenPhiQueuePage(window);
  return NextResponse.json(
    {
      rows: page.rows.map((row) => ({ id: row.id, filename: row.filename, status: row.status, categories: row.categories, reasons: row.reasons })),
      consumed: page.consumed,
      hasMore: page.hasMore,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
