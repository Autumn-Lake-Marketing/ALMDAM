import { NextResponse } from "next/server";
import { checkCronAuthorization } from "@/lib/cron-auth";
import { selfOrigin, stalledJobIds, startDropboxLanes } from "@/lib/dropbox-r2-jobs";
import { sweepStaleAiUploads } from "@/lib/ai-uploads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Safety net for Dropbox imports whose run chain broke (a run crashed or a hand-off failed).
 * Daily (vercel.json); the upload page's progress poll restarts the signed-in person's own
 * stalled imports much sooner. Starts a few lane runs, never one per waiting file. Also removes AI uploads left unfinished for 48 hours (aborts the R2
 * multipart upload and deletes staged bytes no file uses). Logs counts only.
 */
export async function GET(request: Request) {
  const auth = checkCronAuthorization(request.headers.get("authorization"), process.env.CRON_SECRET);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  const ids = await stalledJobIds(20);
  const origin = selfOrigin(request);
  const started = ids.length > 0 ? await startDropboxLanes(origin, { topUp: true }) : 0;
  console.info(`[dropbox-r2] cron: stalled ${ids.length}; restarted ${started}`);
  let aiUploads = { expired: 0, finished: 0 };
  try {
    aiUploads = await sweepStaleAiUploads(50);
    console.info(`[ai-uploads] cron: expired ${aiUploads.expired}; marked finished ${aiUploads.finished}`);
  } catch (error) {
    console.error("[ai-uploads] cron sweep failed", error instanceof Error ? error.name : "error");
  }
  return NextResponse.json({ ok: true, stalled: ids.length, restarted: started, ai_uploads: aiUploads });
}
