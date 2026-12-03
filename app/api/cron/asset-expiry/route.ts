import { NextResponse } from "next/server";
import { enforceAssetExpiry, notifyReleaseExpiry, warnExpiringAssets } from "@/lib/asset-expiry";
import { checkCronAuthorization } from "@/lib/cron-auth";
import { notifyDueAssetRequests } from "@/lib/asset-requests";
import { assetRequestsEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { rollupShareOpens } from "@/lib/share-opens";
import { pruneShareAccessLogs } from "@/lib/share-open-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Daily Vercel Cron (vercel.json, 06:15 UTC). Expires due assets, sends 14-day
 * warnings and release notices, and closes the previous day's share-link
 * open counter. Share opens stay in the activity log; they do not ring the bell.
 * Logs counts only.
 */
export async function GET(request: Request) {
  const auth = checkCronAuthorization(request.headers.get("authorization"), process.env.CRON_SECRET);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const flags = await getFeatureFlags();
  const [{ expired }, warnings, releases, rollup, pruned, due] = await Promise.all([
    enforceAssetExpiry(),
    warnExpiringAssets(),
    notifyReleaseExpiry(),
    rollupShareOpens(),
    pruneShareAccessLogs(),
    assetRequestsEnabled(flags) ? notifyDueAssetRequests() : Promise.resolve({ tomorrow: 0, overdue: 0 }),
  ]);
  console.info(
    `[asset-expiry] cron: expired ${expired.length}; warnings ${warnings.warned}; releases expiring ${releases.expiring} expired ${releases.expired}; share rollups ${rollup.sent}; pruned opens ${pruned.opens} attempts ${pruned.attempts}; requests due tomorrow ${due.tomorrow} overdue ${due.overdue}`,
  );
  return NextResponse.json(
    {
      ok: true,
      expired: expired.length,
      warnings: warnings.warned,
      releases_expiring: releases.expiring,
      releases_expired: releases.expired,
      share_rollups: rollup.sent,
      pruned_opens: pruned.opens,
      pruned_attempts: pruned.attempts,
      requests_due_tomorrow: due.tomorrow,
      requests_overdue: due.overdue,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
