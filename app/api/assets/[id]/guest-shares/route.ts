import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { isUuid } from "@/lib/assets";
import { listFileGuestShares, searchGuestsForFile, setFileGuestShare } from "@/lib/guest-shares";
import { isGuestShareLevel, mayShareWithGuests } from "@/lib/guest-share-rules";
import { parseAccessExpiry } from "@/lib/access-expiry-rules";

export const runtime = "nodejs";

/**
 * Share one file with a Guest (the file page's Share dialog, batch 10-28 item 5; first added in batch 10-27b
 * item 3). Approvers and Admins only (lib/guest-share-rules.ts, mayShareWithGuests).
 *
 * GET: the Guests this file is shared with (`{ ready, shares }`), or with `?q=` the active Guests
 * matching a name or email that it is not shared with yet (`{ people }`).
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  if (!mayShareWithGuests(auth.role)) return NextResponse.json({ error: "You do not have access to that." }, { status: 403 });
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const url = new URL(request.url);
  const q = url.searchParams.get("q");
  const headers = { "Cache-Control": "no-store, private" };
  // `everyone=1`: the Share dialog's Add people lists every account (it says who already has access).
  if (q != null) return NextResponse.json({ people: await searchGuestsForFile(q, id, 8, { everyone: url.searchParams.get("everyone") === "1" }) }, { headers });
  return NextResponse.json(await listFileGuestShares(id), { headers });
}

/**
 * One change: `{ user_id, level: "viewer" | "full" | "none", expires? }` (none stops sharing).
 * `expires` (Oct 29, 2026, item 5) is how long it lasts: "never", "1d", "1w", "1m", or the last day
 * as YYYY-MM-DD; left out, the current end date stays (a new share never ends). Logged in Activity
 * (guest_share.file); the Guest gets a bell notice the first time. Applies on the Guest's next request.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  if (!mayShareWithGuests(auth.role)) return NextResponse.json({ error: "You do not have access to that." }, { status: 403 });
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  let body: Record<string, unknown>;
  try {
    const parsed = (await request.json()) as unknown;
    body = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const level = body.level === "none" ? "none" : isGuestShareLevel(body.level) ? body.level : null;
  if (!level || typeof body.user_id !== "string") {
    return NextResponse.json({ error: "Choose a guest and Viewer or Full access." }, { status: 400 });
  }
  const expiry = parseAccessExpiry(body.expires);
  if (!expiry.ok) return NextResponse.json({ error: expiry.error }, { status: 400 });
  const result = await setFileGuestShare({
    assetId: id,
    userId: body.user_id,
    level,
    actor: { id: auth.id, email: auth.email },
    ...(expiry.unchanged ? {} : { expires: { expiresAt: expiry.expiresAt } }),
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ ok: true, changed: result.changed, message: result.changed ? result.words : "No change" });
}
