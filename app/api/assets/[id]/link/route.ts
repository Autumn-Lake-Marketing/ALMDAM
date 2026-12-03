import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { isUuid } from "@/lib/assets";
import { getFeatureFlags, shareLinksEnabled } from "@/lib/feature-flags";
import { mayShareWithGuests } from "@/lib/guest-share-rules";
import { isFileLinkMode } from "@/lib/file-share-rules";
import { parseAccessExpiry } from "@/lib/access-expiry-rules";
import { getFileLink, setFileLink } from "@/lib/file-links";
import { enforceAssetExpiry } from "@/lib/asset-expiry";
import { enforceReleaseRestrictions } from "@/lib/photo-releases";

export const runtime = "nodejs";

const HEADERS = { "Cache-Control": "no-store, private" };

/**
 * The file's "Anyone with the link" setting in its Share dialog (batch 10-28, item 5): Approvers and
 * Admins (the people who make share links). GET answers `{ ready, mode, token, expiresAt, links_on }`;
 * POST `{ mode: "off" | "watermarked" | "full", expires? }` changes it and answers the same. `expires`
 * (Oct 29, 2026, item 5) is when the link stops working: "never", "1d", "1w", "1m", or a last day;
 * on a live link of the same delivery it changes the end in place.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  if (!mayShareWithGuests(auth.role)) return NextResponse.json({ error: "You do not have access to that." }, { status: 403 });
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const [state, flags] = await Promise.all([getFileLink(id), getFeatureFlags()]);
  return NextResponse.json({ ...state, links_on: shareLinksEnabled(flags) }, { headers: HEADERS });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  if (!mayShareWithGuests(auth.role)) return NextResponse.json({ error: "You do not have access to that." }, { status: 403 });
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const body = (await request.json().catch(() => null)) as { mode?: unknown } | null;
  if (!body || !isFileLinkMode(body.mode)) {
    return NextResponse.json({ error: "Choose Off, Watermarked, or Full picture + downloads." }, { status: 400 });
  }
  const expiry = parseAccessExpiry((body as { expires?: unknown }).expires);
  if (!expiry.ok) return NextResponse.json({ error: expiry.error }, { status: 400 });
  // Restricted and expired status is current before a link is made.
  await Promise.all([enforceAssetExpiry({ assetIds: [id] }), enforceReleaseRestrictions({ assetIds: [id] })]);
  const flags = await getFeatureFlags();
  const result = await setFileLink({
    assetId: id,
    mode: body.mode,
    actor: { id: auth.id, email: auth.email },
    linksOn: shareLinksEnabled(flags),
    ...(expiry.unchanged ? {} : { expires: { expiresAt: expiry.expiresAt } }),
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ ...result.state, changed: result.changed, links_on: shareLinksEnabled(flags) }, { headers: HEADERS });
}
