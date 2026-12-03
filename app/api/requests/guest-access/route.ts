import { NextResponse } from "next/server";
import { ACCESS_REQUESTS_OFF, REQUESTS_OFF } from "@/lib/asset-request-rules";
import { requireRole } from "@/lib/auth";
import { accessRequestsEnabled, assetRequestsEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { GUEST_ACCESS_GUESTS_ONLY, parseGuestAccessBody } from "@/lib/guest-access-request-rules";
import { createGuestAccessRequest } from "@/lib/guest-access-requests";
import { enforceAssetExpiry } from "@/lib/asset-expiry";
import { enforceReleaseRestrictions } from "@/lib/photo-releases";

export const runtime = "nodejs";

/**
 * A Guest asks to see files clean, or clean with downloads (batch 10-28, item 3): one file from its
 * page, or up to 50 selected in the Library. Answers `{ ok, failed, request_id }` in the bulk bar's
 * shape: `ok` lists the files asked for, `failed` the ones skipped and why. Guests only; Requests and
 * access requests must be on.
 */
export async function POST(request: Request) {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  if (auth.role !== "guest") return NextResponse.json({ error: GUEST_ACCESS_GUESTS_ONLY }, { status: 403 });
  const flags = await getFeatureFlags();
  if (!assetRequestsEnabled(flags)) return NextResponse.json({ error: REQUESTS_OFF }, { status: 403 });
  if (!accessRequestsEnabled(flags)) return NextResponse.json({ error: ACCESS_REQUESTS_OFF }, { status: 403 });
  const body = await request.json().catch(() => null);
  const parsed = parseGuestAccessBody(body);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  // Restricted and expired status is current before anything is asked for.
  await Promise.all([
    enforceAssetExpiry({ assetIds: parsed.input.assetIds }),
    enforceReleaseRestrictions({ assetIds: parsed.input.assetIds }),
  ]);
  const result = await createGuestAccessRequest(auth, parsed.input);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({
    ok: result.requested,
    failed: result.skipped,
    request_id: result.requestId,
    href: result.requestId ? `/requests/mine/${result.requestId}` : null,
  });
}
