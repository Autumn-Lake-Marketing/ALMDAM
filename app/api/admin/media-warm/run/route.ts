import { after, NextResponse } from "next/server";
import { isUuid } from "@/lib/assets";
import { checkCronAuthorization } from "@/lib/cron-auth";
import { selfOrigin } from "@/lib/dropbox-r2-jobs";
import { relayTokenMatches, runWarmSlice, startWarmLane } from "@/lib/media-warm-batch";
import { LANE_MAX_HOPS } from "@/lib/lane-handoff-rules";
import { WARM_LANE_CLAIM_MS, WARM_LANE_HANDOFF_BY_MS, WARM_LANE_HARD_STOP_MS } from "@/lib/media-warm-rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// One lane warms files for about 200 seconds, then starts its next invocation.
export const maxDuration = 300;

/**
 * One lane of the engine warm-up (lib/media-warm-batch.ts). No session: the caller is this app
 * (Settings or the AI tool's start/continue, or the lane's previous run), authenticated with
 * `Authorization: Bearer $CRON_SECRET` like the cron routes, or the database relay's token
 * (`X-Almdam-Relay`). Answers 202 at once and works after the response; when its time is up with
 * items left, it starts its next run (`hop` + 1, back to 0 after `LANE_MAX_HOPS`). Only R2 `derived/` objects and progress rows are
 * written; originals are only read.
 */
export async function POST(request: Request) {
  const startedAt = Date.now();
  const relay = request.headers.get("x-almdam-relay");
  if (relay != null) {
    if (!(await relayTokenMatches(relay.trim()))) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  } else {
    const auth = checkCronAuthorization(request.headers.get("authorization"), process.env.CRON_SECRET);
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });
  }
  let runId = "";
  let hop = 0;
  try {
    const body = (await request.json()) as { run_id?: unknown; hop?: unknown };
    runId = typeof body.run_id === "string" ? body.run_id : "";
    hop = typeof body.hop === "number" && Number.isInteger(body.hop) && body.hop >= 0 ? body.hop : 0;
  } catch {
    runId = "";
  }
  if (!isUuid(runId)) return NextResponse.json({ error: "Invalid run." }, { status: 400 });

  const origin = selfOrigin(request);
  after(async () => {
    try {
      const result = await runWarmSlice(
        runId,
        { stopClaimingAt: startedAt + WARM_LANE_CLAIM_MS, hardStopAt: startedAt + WARM_LANE_HARD_STOP_MS },
        { lane: true },
      );
      if (result.more) {
        // A lane hands off only while its run has items left, so the hop count is just a label for
        // the logs: it wraps to 0 after the cap instead of ending a long run.
        const nextHop = hop + 1 > LANE_MAX_HOPS ? 0 : hop + 1;
        const next = await startWarmLane(origin, runId, nextHop, startedAt + WARM_LANE_HANDOFF_BY_MS);
        // Settings, or the AI tool's continue or status, restarts a lane whose chain ended.
        if (!next.ok) console.error("[media-warm] could not start the next lane run", runId, `run ${nextHop}`, next.words);
      }
    } catch (error) {
      console.error("[media-warm] lane failed", runId, error instanceof Error ? error.name : "error");
    }
  });
  return NextResponse.json({ accepted: true }, { status: 202 });
}
