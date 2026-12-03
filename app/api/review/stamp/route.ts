import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { reviewStamp } from "@/lib/review-stamp";

export const runtime = "nodejs";

/**
 * The Review queue's current fingerprint (lib/review-stamp.ts) for a Review page that holds unsaved
 * edits: it compares this with the one it was rendered with and offers a refresh. Review queue only.
 */
export async function GET() {
  const auth = await requireCapability("review_queue");
  if (auth instanceof NextResponse) return auth;
  return NextResponse.json(await reviewStamp(), { headers: { "Cache-Control": "no-store" } });
}
