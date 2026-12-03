import { NextResponse } from "next/server";
import { REQUESTS_OFF } from "@/lib/asset-request-rules";
import { requireCapability } from "@/lib/auth";
import { assetRequestsEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { parseGuestDecisionBody } from "@/lib/guest-access-request-rules";
import { decideGuestAccess } from "@/lib/guest-access-requests";

export const runtime = "nodejs";

/**
 * Approve or deny files of a guest's access request (batch 10-28, item 3): `{ decisions: [{ asset_id,
 * decision }] }` for some files, or `{ all: "approve" | "deny" }` for every file still waiting, with
 * an optional `reason` the guest sees, and `expires` (how long approved access lasts: "never" by
 * default, "1d", "1w", "1m", or the last day as YYYY-MM-DD). Everyone who works the Requests queue
 * (See Requests).
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireCapability("requests");
  if (auth instanceof NextResponse) return auth;
  const flags = await getFeatureFlags();
  if (!assetRequestsEnabled(flags)) return NextResponse.json({ error: REQUESTS_OFF }, { status: 403 });
  const { id } = await params;
  const body = await request.json().catch(() => null);
  const parsed = parseGuestDecisionBody(body);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const result = await decideGuestAccess(id, parsed.input, auth, parsed.reason, parsed.expiresAt);
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json(result);
}
