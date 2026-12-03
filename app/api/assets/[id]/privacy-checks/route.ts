import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { can, hasReviewRequest } from "@/lib/access-grant-rules";
import { isUuid } from "@/lib/assets";
import { parsePrivacyCheck } from "@/lib/photo-release-rules";
import {
  listPrivacyState,
  privacyGateForAsset,
  recordPrivacyCheck,
  ReleaseError,
} from "@/lib/photo-releases";

export const runtime = "nodejs";

/**
 * One privacy checklist answer. The Review queue (Approvers and Admins), or the person asked to
 * review this very file while their request is open (lib/review-request-rules.ts).
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("viewer");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  if (!can(auth, "review_queue") && !hasReviewRequest(auth, id)) {
    return NextResponse.json({ error: "You do not have access to that." }, { status: 403 });
  }
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parsePrivacyCheck(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  try {
    await recordPrivacyCheck(id, parsed, auth.email);
  } catch (err) {
    if (err instanceof ReleaseError) {
      return NextResponse.json({ error: err.message }, { status: err.status });
    }
    throw err;
  }
  const [state, gate] = await Promise.all([listPrivacyState([id]), privacyGateForAsset(id)]);
  return NextResponse.json({ ok: true, state: state[id] ?? {}, gate });
}
