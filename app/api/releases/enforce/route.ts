import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { enforceAssetExpiry } from "@/lib/asset-expiry";
import { enforceReleaseRestrictions } from "@/lib/photo-releases";

export const runtime = "nodejs";

/** Admin "Run check now" on Releases expiring soon: same sweep as the daily cron. */
export async function POST() {
  const auth = await requireRole("admin");
  if (auth instanceof NextResponse) return auth;
  const [{ restricted }] = await Promise.all([enforceReleaseRestrictions(), enforceAssetExpiry()]);
  return NextResponse.json({ ok: true, restricted: restricted.length });
}
