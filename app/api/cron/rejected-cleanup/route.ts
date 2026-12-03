import { NextResponse } from "next/server";
import { checkCronAuthorization } from "@/lib/cron-auth";
import { runRejectedFileCleanup } from "@/lib/rejected-purge-db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Daily Vercel Cron (vercel.json, 07:00 UTC). When auto-delete is on, removes stored
 * copies of files that have been rejected for at least 30 days and are not marked keep.
 * The library row stays. Logs counts only. There is no email sender for a 7-day warning,
 * so that notice is not sent.
 */
export async function GET(request: Request) {
  const auth = checkCronAuthorization(request.headers.get("authorization"), process.env.CRON_SECRET);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const report = await runRejectedFileCleanup();
  console.info(
    `[rejected-cleanup] cron: enabled ${report.enabled}; purged ${report.purged}; failed ${report.failed}; skipped ${report.skipped}; remaining ${report.remaining}`,
  );
  return NextResponse.json(
    { ok: true, ...report },
    { headers: { "Cache-Control": "no-store" } },
  );
}
