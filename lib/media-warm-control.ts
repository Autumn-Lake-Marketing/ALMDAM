import "server-only";
import {
  ensureWarmLanes,
  runWarmSlice,
  startWarmRun,
  stopWarmRun,
  WarmNotReady,
  warmStatus,
} from "./media-warm-batch";
import { WARM_CALL_CLAIM_MS, WARM_CALL_HARD_STOP_MS, type WarmScope, type WarmStatus } from "./media-warm-rules";

/**
 * The one entry point Settings (POST /api/admin/media-warm) and the AI tool warm_engine_sizes
 * share. `start` makes (or returns) the run and starts its background lanes: by default it lists
 * only files and kits that changed since the last finished run for this ENGINE_VERSION (`full:
 * true`, or no finished run for this version, lists everything); `continue` restarts
 * lanes that stopped and warms a little inline; `status` reports; `stop` stops. Each call answers
 * in under a minute.
 */

export const WARM_ACTIONS = ["start", "continue", "status", "stop"] as const;
export type WarmAction = (typeof WARM_ACTIONS)[number];

export type WarmControlAnswer =
  | {
      ok: true;
      action: WarmAction;
      created?: boolean;
      /** start: what the new run lists (`full` or `changes`); absent when a running run was returned. */
      scope?: WarmScope;
      /** start, changes: the start of the change window. */
      since?: string | null;
      /** start, changes: every file was listed because a download size was added or edited. */
      download_sizes_changed?: boolean;
      lanes_started?: number;
      warmed_now?: number;
      status: WarmStatus | null;
      next: string;
    }
  | { ok: false; status: number; error: string };

function nextWords(status: WarmStatus | null, start?: { created: boolean; scope?: WarmScope; full: boolean }): string {
  if (!status) return 'No warm-up has run yet. Call with action "start".';
  if (start && !start.created && start.full && status.status === "running") {
    return 'A run is already going, so no full re-warm was started. Call with action "stop", then "start" with full: true.';
  }
  if (start?.created && start.scope === "changes" && status.status === "done" && status.files.total + status.kits.total === 0) {
    return "Nothing changed since the last finished warm-up, so there was nothing to make.";
  }
  if (status.status === "done") return "Done: every size is in R2.";
  if (status.status === "stopped") return 'Stopped. Call with action "start" to start a new run (sizes already made are skipped).';
  return 'Running in the background. Call with action "status" every few minutes; "continue" restarts lanes that stopped.';
}

export async function warmControl(input: {
  action: WarmAction;
  runId?: string | null;
  lanes?: number;
  /** start: list every live file and kit, not only what changed (admins only, like every action here). */
  full?: boolean;
  actorEmail: string;
  origin: string | null;
  startedAt?: number;
}): Promise<WarmControlAnswer> {
  const startedAt = input.startedAt ?? Date.now();
  try {
    if (input.action === "start") {
      const full = input.full === true;
      const started = await startWarmRun({ lanes: input.lanes, startedBy: input.actorEmail, full });
      const lanesStarted = await ensureWarmLanes(input.origin, started.run.id, startedAt + 20_000);
      const status = await warmStatus(started.run.id);
      return {
        ok: true,
        action: "start",
        created: started.created,
        ...(started.scope ? { scope: started.scope, since: started.since ?? null } : {}),
        ...(started.download_sizes_changed !== undefined ? { download_sizes_changed: started.download_sizes_changed } : {}),
        lanes_started: lanesStarted,
        status,
        next: nextWords(status, { created: started.created, scope: started.scope, full }),
      };
    }
    if (input.action === "stop") {
      await stopWarmRun(input.runId);
      const status = await warmStatus(input.runId);
      return { ok: true, action: "stop", status, next: nextWords(status) };
    }
    const before = await warmStatus(input.runId);
    if (!before) return { ok: true, action: input.action, status: null, next: nextWords(null) };
    let lanesStarted = 0;
    let warmed = 0;
    // `status` only reads. `continue` warms a little itself (it counts as one of the run's lanes,
    // so it waits its turn when they are all busy), then starts the lanes the run is missing.
    if (before.status === "running" && input.action === "continue") {
      const slice = await runWarmSlice(before.run_id, { stopClaimingAt: startedAt + WARM_CALL_CLAIM_MS, hardStopAt: startedAt + WARM_CALL_HARD_STOP_MS });
      warmed = slice.items;
      lanesStarted = await ensureWarmLanes(input.origin, before.run_id, startedAt + 45_000);
    }
    const status = await warmStatus(before.run_id);
    return { ok: true, action: input.action, lanes_started: lanesStarted, ...(input.action === "continue" ? { warmed_now: warmed } : {}), status, next: nextWords(status) };
  } catch (error) {
    if (error instanceof WarmNotReady) return { ok: false, status: 409, error: error.message };
    throw error;
  }
}
