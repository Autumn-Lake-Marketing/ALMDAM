import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { actOnReviewRequest } from "@/lib/review-requests";
import { isRequestAction } from "@/lib/review-request-rules";

export const runtime = "nodejs";

/**
 * One action on a review request (decisions of Oct 25, 2026, item 9). Body: { action, ... }.
 *
 *   approve   the person asked: { phi_checked? }       same gates as Review
 *   reject    the person asked: { reason }             sends the file back with that reason
 *   comment   the person asked, the asker, or any Approver/Admin with the Review queue: { text }
 *   done      the asker or any Approver/Admin with the Review queue
 *   withdraw  the asker or any Approver/Admin with the Review queue
 *
 * Every check is on the server (lib/review-requests.ts, lib/review-request-rules.ts): the request
 * must be open, and someone with no part in it gets 404.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("viewer");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  if (!isRequestAction(record.action)) {
    return NextResponse.json({ error: "action must be approve, reject, comment, done, or withdraw" }, { status: 400 });
  }
  const result = await actOnReviewRequest({
    requestId: id,
    action: record.action,
    actor: auth,
    text: record.action === "reject" ? record.reason : record.text,
    phiChecked: record.phi_checked === true,
  });
  if (!result.ok) {
    return NextResponse.json(
      result.blockers ? { error: result.error, blockers: result.blockers } : { error: result.error },
      { status: result.status },
    );
  }
  return NextResponse.json({ ok: true, request: result.request });
}
