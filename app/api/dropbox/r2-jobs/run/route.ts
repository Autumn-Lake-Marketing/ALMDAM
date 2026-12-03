import { after, NextResponse } from "next/server";
import { checkCronAuthorization } from "@/lib/cron-auth";
import { isUuid } from "@/lib/assets";
import { runDropboxWork, selfOrigin, triggerJobRun, triggerLaneRun } from "@/lib/dropbox-r2-jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// One run works for about 220 seconds, then hands off to the next run.
export const maxDuration = 300;

/**
 * Runs Dropbox imports for one time slice. No session: the caller is this app (the import
 * request, the previous run, the progress poll, or the daily cron), authenticated with
 * `Authorization: Bearer $CRON_SECRET` like the cron routes. Answers 202 at once and does the
 * work after the response, so the caller never waits for the copy.
 *
 * `{ job_id }` runs that job first (a retry, or a big copy's next slice); `{ lane: true }` starts
 * with the oldest waiting file. Either way the run then takes the next waiting files one at a
 * time (lib/dropbox-r2-jobs.ts `runDropboxWork`). When the slice ends with work left, it starts
 * the next run the same way (self-chaining).
 */
export async function POST(request: Request) {
  const auth = checkCronAuthorization(request.headers.get("authorization"), process.env.CRON_SECRET);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  let jobId = "";
  let lane = false;
  try {
    const body = (await request.json()) as { job_id?: unknown; lane?: unknown };
    jobId = typeof body.job_id === "string" ? body.job_id : "";
    lane = body.lane === true;
  } catch {
    jobId = "";
  }
  if (!lane && !isUuid(jobId)) return NextResponse.json({ error: "Invalid job." }, { status: 400 });

  const origin = selfOrigin(request);
  after(async () => {
    try {
      const result = await runDropboxWork({ jobId: isUuid(jobId) ? jobId : null });
      const handedOff = result.continueJob
        ? await triggerJobRun(origin, result.continueJob)
        : result.more
          ? await triggerLaneRun(origin)
          : true;
      // The progress poll and the daily cron pick up work whose chain broke.
      if (!handedOff) console.error("[dropbox-import] could not start the next run");
    } catch (error) {
      console.error("[dropbox-import] run failed", error instanceof Error ? error.name : "error");
    }
  });
  return NextResponse.json({ ok: true }, { status: 202 });
}
