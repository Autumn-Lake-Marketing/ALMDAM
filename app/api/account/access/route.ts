import { NextResponse } from "next/server";
import { accessStamp, requireRole } from "@/lib/auth";

export const runtime = "nodejs";

/**
 * The signed-in person's current access stamp (role, active, capabilities), for AccessWatcher.
 * Signed out is 401 and deactivated is 403, so the tab refreshes into the sign-in page.
 */
export async function GET() {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  return NextResponse.json(
    { stamp: accessStamp(auth), role: auth.role, capabilities: auth.capabilities },
    { headers: { "Cache-Control": "no-store, private" } },
  );
}
