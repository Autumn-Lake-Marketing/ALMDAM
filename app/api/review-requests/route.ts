import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { createReviewRequest } from "@/lib/review-requests";

export const runtime = "nodejs";

/**
 * Ask one person to review one file (decisions of Oct 25, 2026, item 9). Approvers and Admins with
 * the Review queue only (the Review queue is Approver-and-Admin only, so the capability check is
 * also the role check; lib/review-requests.ts checks again). Body: { asset_id, reviewer_user_id,
 * message? }. The person gets a bell notice with a Review button that opens just this file.
 */
export async function POST(request: Request) {
  const auth = await requireCapability("review_queue", { role: "approver" });
  if (auth instanceof NextResponse) return auth;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const result = await createReviewRequest({
    assetId: typeof record.asset_id === "string" ? record.asset_id : "",
    reviewerUserId: typeof record.reviewer_user_id === "string" ? record.reviewer_user_id : "",
    message: record.message,
    actor: auth,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ ok: true, request: result.request }, { status: 201 });
}
