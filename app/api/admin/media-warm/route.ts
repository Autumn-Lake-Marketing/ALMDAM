import { NextResponse } from "next/server";
import { isUuid } from "@/lib/assets";
import { requireRole } from "@/lib/auth";
import { selfOrigin } from "@/lib/dropbox-r2-jobs";
import { WARM_ACTIONS, warmControl, type WarmAction } from "@/lib/media-warm-control";
import { parseWarmFull } from "@/lib/media-warm-rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Settings → Integrations → "Make every size ahead of time" (admins): `{ action: "start" |
 * "continue" | "status" | "stop", lanes?, run_id?, full? }`. `start` lists only what changed since
 * the last finished run; `full: true` (only a real boolean) lists every live file and kit. The same control the AI tool
 * warm_engine_sizes uses (lib/media-warm-control.ts).
 */
export async function POST(request: Request) {
  const auth = await requireRole("admin");
  if (auth instanceof NextResponse) return auth;
  let body: { action?: unknown; lanes?: unknown; run_id?: unknown; full?: unknown } = {};
  try {
    body = (await request.json()) as typeof body;
  } catch {
    body = {};
  }
  const action = (WARM_ACTIONS as readonly string[]).includes(String(body.action)) ? (body.action as WarmAction) : "status";
  const runId = typeof body.run_id === "string" && isUuid(body.run_id) ? body.run_id : null;
  const lanes = typeof body.lanes === "number" ? body.lanes : undefined;
  const full = parseWarmFull(body.full);
  const answer = await warmControl({ action, runId, lanes, full, actorEmail: auth.email, origin: selfOrigin(request) });
  if (!answer.ok) return NextResponse.json({ error: answer.error }, { status: answer.status });
  return NextResponse.json(answer);
}
