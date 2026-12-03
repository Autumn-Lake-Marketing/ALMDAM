import { after, NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { hasRole } from "@/lib/auth-rules";
import { listDropboxR2Jobs, selfOrigin, startDropboxLanes } from "@/lib/dropbox-r2-jobs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Progress of the signed-in person's Dropbox imports, every size (admins see all). Polled by the
 * upload page. When a file of theirs stopped moving, runs are started again here (a few lanes,
 * never one per file), so a broken chain does not wait for the daily cron.
 */
export async function GET(request: Request) {
  const auth = await requireCapability("upload");
  if (auth instanceof NextResponse) return auth;
  const jobs = await listDropboxR2Jobs({ email: auth.email, isAdmin: hasRole(auth.role, "admin") });
  if (jobs.some((job) => job.stalled)) {
    const origin = selfOrigin(request);
    after(async () => {
      await startDropboxLanes(origin, { topUp: true });
    });
  }
  return NextResponse.json(
    {
      jobs: jobs.map((job) => ({
        id: job.id,
        kind: job.kind,
        batch_id: job.batch_id,
        filename: job.filename,
        size_bytes: job.size_bytes,
        bytes_done: job.bytes_done,
        percent: job.percent,
        status: job.status,
        error: job.error,
        asset_id: job.asset_id,
        created_at: job.created_at,
      })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
