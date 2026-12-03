import { NextResponse } from "next/server";
import { runAiBackfill } from "@/lib/ai-backfill";
import { checkCronAuthorization } from "@/lib/cron-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Daily Vercel Cron (vercel.json, 06:30 UTC). One backfill batch. Logs counts only. */
export async function GET(request: Request) {
  const auth = checkCronAuthorization(request.headers.get("authorization"), process.env.CRON_SECRET);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const result = await runAiBackfill({ trigger: "cron", kind: "backfill" });
  console.info(
    `[ai] cron: analyzed ${result.analyzed}; embedded ${result.embedded}; skipped ${result.skipped}; failed ${result.failed}; code ${result.errorCode ?? "none"}`,
  );
  return NextResponse.json(
    {
      ok: result.ok,
      busy: result.busy === true,
      analyzed: result.analyzed,
      embedded: result.embedded,
      skipped: result.skipped,
      failed: result.failed,
      error_code: result.errorCode,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
