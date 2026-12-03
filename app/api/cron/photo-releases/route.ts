import { NextResponse } from "next/server";
import { notifyReleaseExpiry } from "@/lib/asset-expiry";
import { checkCronAuthorization } from "@/lib/cron-auth";
import { countExpiringReleases, enforceReleaseRestrictions } from "@/lib/photo-releases";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Daily Vercel Cron (vercel.json). Restricts every asset linked to an expired or revoked
 * release. Logs counts only, never names or form details.
 */
export async function GET(request: Request) {
  const auth = checkCronAuthorization(request.headers.get("authorization"), process.env.CRON_SECRET);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const [{ restricted }, expiringSoon, notices] = await Promise.all([
    enforceReleaseRestrictions(),
    countExpiringReleases(),
    notifyReleaseExpiry(),
  ]);
  const expired = restricted.filter((r) => r.reason === "release_expired").length;
  const revoked = restricted.length - expired;
  console.info(
    `[photo-releases] cron: restricted ${restricted.length} (expired ${expired}, revoked ${revoked}); ${expiringSoon} release(s) expire within 30 days; notices expiring ${notices.expiring} expired ${notices.expired}`,
  );
  return NextResponse.json(
    { ok: true, restricted: restricted.length, expired, revoked, expiring_soon: expiringSoon },
    { headers: { "Cache-Control": "no-store" } },
  );
}
