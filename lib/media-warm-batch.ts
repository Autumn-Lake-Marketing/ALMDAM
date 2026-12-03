import "server-only";
import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { db } from "./db";
import { ENGINE_VERSION } from "./image-ops";
import { startLaneWith, type HandoffPorts, type LaneStart } from "./lane-handoff";
import { relayTokenMatches } from "./relay-token";
import { isMissingRelation, pgErrorCode } from "./pg-errors";
import {
  WARM_ITEM_ATTEMPTS,
  WARM_LANES_DEFAULT,
  WARM_LANES_MAX,
  WARM_LEASE_MS,
  WARM_RECIPE_AUDIT_ACTIONS,
  WARM_RETRY_REASONS,
  laneIsSurplus,
  warmEta,
  warmStartPlan,
  type WarmScope,
  type WarmStatus,
} from "./media-warm-rules";
import { warmFile, warmKit, type WarmOutcome } from "./media-warm-run";

/**
 * The engine warm-up as a resumable batch (migration 20261118120000_media_warm_runs.sql): a run
 * lists every live file and Branding kit (the first run for an ENGINE_VERSION, or a full re-warm),
 * or only those that changed since the last finished run (the default, Nov 22, 2026); lanes claim one item at a time (`for update skip
 * locked`, a lease), make its sizes, and save counts. Any call (Settings, the AI tool, or a
 * lane's next run) continues it; a second start while one runs returns that run. Few lanes and one
 * file at a time per lane, so a lane stays well inside a Hobby function's 2 GB.
 */

export const WARM_MIGRATION = "20261118120000_media_warm_runs.sql";

export class WarmNotReady extends Error {
  constructor() {
    super(`The warm-up needs the migration ${WARM_MIGRATION}, which is not applied yet.`);
  }
}

type RunRow = { id: string; status: "running" | "done" | "stopped"; engine_version: number; lanes: number; items_total: number; started_at: string; finished_at: string | null };

function notReady(error: unknown): boolean {
  return isMissingRelation(error) || pgErrorCode(error) === "42883";
}

async function currentRun(runId?: string | null): Promise<RunRow | null> {
  const { rows } = await db().query<RunRow>(
    runId
      ? `select id::text as id, status, engine_version, lanes, items_total, started_at::text as started_at, finished_at::text as finished_at
           from asset_library.media_warm_runs where id = $1::uuid`
      : `select id::text as id, status, engine_version, lanes, items_total, started_at::text as started_at, finished_at::text as finished_at
           from asset_library.media_warm_runs order by (status = 'running') desc, started_at desc limit 1`,
    runId ? [runId] : [],
  );
  return rows[0] ?? null;
}

/** The per-run lock claims, Stop, and a new run (stopping an older one) take, so no item is claimed once Stop has committed. */
const RUN_LOCK_SQL = `select pg_advisory_xact_lock(hashtext('media_warm:' || $1::text))`;

type Queryable = { query: PoolClient["query"] };

/** Runs one optional read inside a savepoint: a table an older database lacks reads as nothing. */
async function optional<T>(client: Queryable, name: string, read: () => Promise<T>, missing: T): Promise<T> {
  await client.query(`savepoint ${name}`);
  try {
    const value = await read();
    await client.query(`release savepoint ${name}`);
    return value;
  } catch (error) {
    await client.query(`rollback to savepoint ${name}`);
    if (!isMissingRelation(error)) throw error;
    return missing;
  }
}

/**
 * Files whose sizes may be new since `since`: uploaded, edited (a new version, rename, status,
 * expiry: anything that moves `assets.updated_at`), a version added, AI tags added, removed, or
 * read again (they can make a file read as a logo, which changes its crop sizes), in a Branding kit
 * made or edited (its logo sizes), in a collection that got a share link, given an embed, or left
 * unfinished by the last finished run (`WARM_RETRY_REASONS`).
 */
async function changedFileIds(client: Queryable, since: string, baseRunId: string): Promise<string[]> {
  const ids = new Set<string>();
  const add = (rows: { id: string }[]) => rows.forEach((row) => ids.add(row.id));
  add(
    (
      await client.query<{ id: string }>(
        `select a.id::text as id from asset_library.assets a where a.created_at > $1::timestamptz or a.updated_at > $1::timestamptz
         union
         select v.asset_id::text from asset_library.asset_versions v where v.created_at > $1::timestamptz`,
        [since],
      )
    ).rows,
  );
  add(
    await optional(
      client,
      "warm_ai_tags",
      async () => (await client.query<{ id: string }>(`select distinct asset_id::text as id from asset_library.asset_ai_tags where created_at > $1::timestamptz`, [since])).rows,
      [],
    ),
  );
  add(
    await optional(
      client,
      "warm_ai_reading",
      async () => (await client.query<{ id: string }>(`select asset_id::text as id from asset_library.asset_ai_analysis where updated_at > $1::timestamptz`, [since])).rows,
      [],
    ),
  );
  add(
    await optional(
      client,
      "warm_ai_tag_removals",
      async () =>
        (await client.query<{ id: string }>(`select distinct asset_id::text as id from asset_library.asset_ai_tag_removals where removed_at > $1::timestamptz`, [since])).rows,
      [],
    ),
  );
  add(
    await optional(
      client,
      "warm_kit_files",
      async () =>
        (
          await client.query<{ id: string }>(
            `select kv.asset_id::text as id from asset_library.core_kit_variants kv
               join asset_library.core_kits k on k.id = kv.kit_id
              where k.created_at > $1::timestamptz or k.updated_at > $1::timestamptz`,
            [since],
          )
        ).rows,
      [],
    ),
  );
  add(
    await optional(
      client,
      "warm_shares",
      async () =>
        (
          await client.query<{ id: string }>(
            `select distinct ca.asset_id::text as id
               from asset_library.library_share_links l
               join asset_library.collection_assets ca on ca.collection_id = l.collection_id
              where l.created_at > $1::timestamptz and l.active = true`,
            [since],
          )
        ).rows,
      [],
    ),
  );
  add(
    await optional(
      client,
      "warm_embeds",
      async () =>
        (
          await client.query<{ id: string }>(
            `select distinct asset_id::text as id from asset_library.embed_links where created_at > $1::timestamptz and revoked_at is null`,
            [since],
          )
        ).rows,
      [],
    ),
  );
  add(
    (
      await client.query<{ id: string }>(
        `select item_id::text as id from asset_library.media_warm_items
          where run_id = $1::uuid and kind = 'file' and (status = 'failed' or reason = any($2::text[]))`,
        [baseRunId, [...WARM_RETRY_REASONS]],
      )
    ).rows,
  );
  return [...ids];
}

/**
 * Whether a download size was added or edited since `since` (every file's download sizes may then
 * be new). New sizes carry `created_at`; edits and switching one off or on are read from Activity
 * (`WARM_RECIPE_AUDIT_ACTIONS`).
 */
async function downloadSizesChanged(client: Queryable, since: string): Promise<boolean> {
  const created = await optional(
    client,
    "warm_presets",
    async () =>
      (await client.query<{ ok: boolean }>(`select exists (select 1 from asset_library.download_presets where created_at > $1::timestamptz) as ok`, [since])).rows[0]
        ?.ok === true,
    false,
  );
  if (created) return true;
  return optional(
    client,
    "warm_preset_audit",
    async () =>
      (
        await client.query<{ ok: boolean }>(
          `select exists (select 1 from asset_library.audit_log where occurred_at > $1::timestamptz and action = any($2::text[])) as ok`,
          [since, [...WARM_RECIPE_AUDIT_ACTIONS]],
        )
      ).rows[0]?.ok === true,
    false,
  );
}

/**
 * Branding kits whose downloads may be new since `since`: the kit was made or edited (name,
 * colours on or off, master file, cover, or its file list saved with the kit), one of its
 * files was uploaded, edited (approved, restricted, a new version, expiry), or got a version, or
 * the last finished run did not finish it.
 */
async function changedKitIds(client: Queryable, since: string, baseRunId: string): Promise<string[]> {
  const { rows } = await client.query<{ id: string }>(
    `select k.id::text as id from asset_library.core_kits k
      where k.created_at > $1::timestamptz or k.updated_at > $1::timestamptz
         or exists (
              select 1 from asset_library.core_kit_variants kv
                join asset_library.assets a on a.id = kv.asset_id
                left join asset_library.asset_versions v on v.id = a.current_version_id
               where kv.kit_id = k.id
                 and (a.created_at > $1::timestamptz or a.updated_at > $1::timestamptz or v.created_at > $1::timestamptz))
     union
     select i.item_id::text from asset_library.media_warm_items i
      where i.run_id = $2::uuid and i.kind = 'kit' and (i.status = 'failed' or i.reason = any($3::text[]))`,
    [since, baseRunId, [...WARM_RETRY_REASONS]],
  );
  return rows.map((row) => row.id);
}

export type WarmStartResult = {
  run: RunRow;
  created: boolean;
  /** What a new run lists (absent when an existing run was returned). */
  scope?: WarmScope;
  /** A changes run: the start of the change window (the last finished run's start, less the overlap). */
  since?: string | null;
  /** A changes run listed every file because a download size was added or edited. */
  download_sizes_changed?: boolean;
};

/**
 * Starts a run. By default it lists only what changed since the last finished run for this
 * ENGINE_VERSION (`warmStartPlan`); with no finished run for this ENGINE_VERSION, or `full`, it
 * lists every live file (not deleted; newest first, the ones people open most) and every Branding
 * kit. A run already going for this ENGINE_VERSION is returned instead (whatever was asked). A
 * changes run with nothing to list is saved as done at once. Only an admin's start (Settings or the
 * AI tool) calls this: no cron, deploy, or version check starts a run.
 */
export async function startWarmRun(input: { lanes?: number; startedBy: string; full?: boolean }): Promise<WarmStartResult> {
  const lanes = Math.min(WARM_LANES_MAX, Math.max(1, Math.floor(input.lanes ?? WARM_LANES_DEFAULT)));
  const client = await db().connect();
  try {
    await client.query("begin");
    await client.query(`select pg_advisory_xact_lock(hashtext('media_warm_start'))`);
    const { rows: running } = await client.query<RunRow>(
      `select id::text as id, status, engine_version, lanes, items_total, started_at::text as started_at, finished_at::text as finished_at
         from asset_library.media_warm_runs where status = 'running' order by started_at desc`,
    );
    if (running[0] && running[0].engine_version === ENGINE_VERSION) {
      await client.query("commit");
      return { run: running[0], created: false };
    }
    const { rows: done } = await client.query<{ id: string; started_at: string }>(
      `select id::text as id, started_at::text as started_at from asset_library.media_warm_runs
        where status = 'done' and engine_version = $1 order by started_at desc limit 1`,
      [ENGINE_VERSION],
    );
    const plan = warmStartPlan({ full: input.full === true, lastDoneStartedAt: done[0]?.started_at ?? null });
    // A run for an older ENGINE_VERSION is finished: its sizes are under the old keys. Its lanes
    // claim under its run lock, so take that first (no claim lands after it is stopped).
    for (const old of running) await client.query(RUN_LOCK_SQL, [old.id]);
    await client.query(`update asset_library.media_warm_runs set status = 'stopped', finished_at = now(), updated_at = now() where status = 'running'`);
    const { rows } = await client.query<RunRow>(
      `insert into asset_library.media_warm_runs (engine_version, lanes, started_by_email)
       values ($1, $2, $3)
       returning id::text as id, status, engine_version, lanes, items_total, started_at::text as started_at, finished_at::text as finished_at`,
      [ENGINE_VERSION, lanes, input.startedBy],
    );
    const run = rows[0];
    // null: every live file / every kit. A list: only those.
    let fileIds: string[] | null = null;
    let kitIds: string[] | null = null;
    let sizesChanged = false;
    if (plan.scope === "changes" && plan.since && done[0]) {
      sizesChanged = await downloadSizesChanged(client, plan.since);
      fileIds = sizesChanged ? null : await changedFileIds(client, plan.since, done[0].id);
      kitIds = await optional(client, "warm_kit_changes", () => changedKitIds(client, plan.since!, done[0].id), []);
    }
    const { rowCount: files } = await client.query(
      `insert into asset_library.media_warm_items (run_id, kind, item_id, seq)
       select $1::uuid, 'file', a.id, row_number() over (order by a.created_at desc, a.id)
         from asset_library.assets a
        where (to_jsonb(a)->>'purged_at') is null
          and ($2::uuid[] is null or a.id = any($2::uuid[]))`,
      [run.id, fileIds],
    );
    const kits = await optional(
      client,
      "kits",
      async () =>
        (
          await client.query(
            `insert into asset_library.media_warm_items (run_id, kind, item_id, seq)
             select $1::uuid, 'kit', k.id, $2::int + row_number() over (order by k.name, k.id)
               from asset_library.core_kits k
              where ($3::uuid[] is null or k.id = any($3::uuid[]))`,
            [run.id, files ?? 0, kitIds],
          )
        ).rowCount ?? 0,
      0,
    );
    const total = (files ?? 0) + kits;
    // Nothing changed: the run is done now (and is the next run's starting point).
    await client.query(
      `update asset_library.media_warm_runs
          set items_total = $2,
              status = case when $2 = 0 then 'done' else status end,
              finished_at = case when $2 = 0 then now() else finished_at end
        where id = $1::uuid`,
      [run.id, total],
    );
    await client.query("commit");
    return {
      run: { ...run, items_total: total, ...(total === 0 ? { status: "done" as const } : {}) },
      created: true,
      scope: plan.scope,
      since: plan.since,
      ...(plan.scope === "changes" ? { download_sizes_changed: sizesChanged } : {}),
    };
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (notReady(error)) throw new WarmNotReady();
    throw error;
  } finally {
    client.release();
  }
}

type Claimed = { kind: "file" | "kit"; item_id: string; attempts: number; written: number; existed: number; failed: number };

/**
 * Claims the next item, or says why not: `stopped` (the run is no longer running), `none`
 * (nothing claimable now), or `full` (the run already has its lanes). The run's status and lane
 * count are checked and the item taken in one transaction under a per-run lock (Stop takes it
 * too), so two lanes starting together never exceed the lane count and nothing is claimed after a
 * stop. Items stuck at the attempt cap with an expired lease (a run that was killed) are marked
 * failed here.
 */
async function claim(runId: string, leaseId: string, lanes: number): Promise<Claimed | "none" | "full" | "stopped"> {
  const client = await db().connect();
  try {
    await client.query("begin");
    await client.query(RUN_LOCK_SQL, [runId]);
    const { rows: state } = await client.query<{ status: string }>(`select status from asset_library.media_warm_runs where id = $1::uuid`, [runId]);
    if (state[0]?.status !== "running") {
      await client.query("commit");
      return "stopped";
    }
    await client.query(
      `update asset_library.media_warm_items set status = 'failed', reason = 'gave_up', lease_id = null, lease_until = null, updated_at = now()
        where run_id = $1::uuid and status = 'working' and lease_until < now() and attempts >= $2`,
      [runId, WARM_ITEM_ATTEMPTS],
    );
    const { rows: live } = await client.query<{ n: number }>(
      `select count(distinct lease_id)::int as n from asset_library.media_warm_items
        where run_id = $1::uuid and status = 'working' and lease_until > now() and lease_id <> $2::uuid`,
      [runId, leaseId],
    );
    if (laneIsSurplus({ lanes, liveOtherLanes: live[0]?.n ?? 0 })) {
      await client.query("commit");
      return "full";
    }
    const { rows } = await client.query<Claimed>(
      `update asset_library.media_warm_items i
          set status = 'working', lease_id = $2::uuid, lease_until = now() + ($3::int * interval '1 millisecond'),
              attempts = i.attempts + 1, updated_at = now()
        where (i.run_id, i.kind, i.item_id) = (
                select c.run_id, c.kind, c.item_id from asset_library.media_warm_items c
                 where c.run_id = $1::uuid
                   and (c.status = 'queued' or (c.status = 'working' and c.lease_until < now()))
                 order by c.seq
                 limit 1
                 for update skip locked)
        returning i.kind, i.item_id::text as item_id, i.attempts, i.written, i.existed, i.failed`,
      [runId, leaseId, WARM_LEASE_MS],
    );
    await client.query("commit");
    return rows[0] ?? "none";
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Saves one pass over an item. A pass that finished with every size made is done. A pass that ran
 * out of time, or finished with sizes that failed, goes back to the queue (sizes already made are
 * skipped next time, so only the rest is tried again). The attempt count resets whenever a pass
 * made progress, so only passes that make nothing count toward giving up.
 */
async function save(runId: string, item: Claimed, leaseId: string, outcome: WarmOutcome | null, errorCode: string | null): Promise<void> {
  const progressed = (outcome?.written ?? 0) > 0;
  const complete = outcome?.complete === true;
  const finished = complete && (outcome?.failed ?? 0) === 0;
  const attempts = progressed ? 0 : item.attempts;
  const gaveUp = !finished && !outcome?.reason && attempts >= WARM_ITEM_ATTEMPTS;
  const status = outcome?.reason ? "skipped" : finished ? "done" : gaveUp ? "failed" : "queued";
  // Sizes written in an earlier, unfinished pass are found again as stored: count each once.
  const written = item.written + (outcome?.written ?? 0);
  const existed = complete ? Math.max(0, (outcome?.existed ?? 0) - item.written) : item.existed;
  await db().query(
    `update asset_library.media_warm_items
        set status = $4, lease_id = null, lease_until = null, jobs = greatest(jobs, $5), written = $6, existed = $7,
            failed = $8, reason = $9, attempts = $11, updated_at = now()
      where run_id = $1::uuid and kind = $2 and item_id = $3::uuid and lease_id = $10::uuid`,
    [
      runId,
      item.kind,
      item.item_id,
      status,
      outcome?.jobs ?? 0,
      written,
      existed,
      complete ? (outcome?.failed ?? 0) : item.failed,
      outcome?.reason ?? (gaveUp ? "gave_up" : errorCode),
      leaseId,
      attempts,
    ],
  );
}

async function finishIfDone(runId: string): Promise<boolean> {
  const { rows } = await db().query<{ id: string }>(
    `update asset_library.media_warm_runs r set status = 'done', finished_at = now(), updated_at = now()
      where r.id = $1::uuid and r.status = 'running'
        and not exists (select 1 from asset_library.media_warm_items i where i.run_id = r.id and i.status in ('queued', 'working'))
      returning id::text as id`,
    [runId],
  );
  return Boolean(rows[0]);
}

/** How long a lane with nothing to claim waits before looking again (another lane's lease may end). */
const IDLE_POLL_MS = 10_000;
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Claims items one at a time and warms them until `stopClaimingAt`; an item still running at
 * `hardStopAt` stops between sizes and goes back to the queue. Returns whether items are left.
 */
export async function runWarmSlice(
  runId: string,
  budget: { stopClaimingAt: number; hardStopAt: number },
  options: { lane: boolean } = { lane: false },
): Promise<{ items: number; more: boolean; surplus?: boolean }> {
  const run = await currentRun(runId);
  if (!run || run.status !== "running") return { items: 0, more: false };
  const leaseId = randomUUID();
  let items = 0;
  while (Date.now() < budget.stopClaimingAt) {
    const item = await claim(runId, leaseId, run.lanes);
    // The run already has its lanes (counted under a lock, before every claim): this one stops.
    if (item === "full") return { items, more: false, surplus: true };
    if (item === "stopped") return { items, more: false };
    if (item === "none") {
      if (await finishIfDone(runId)) return { items, more: false };
      // Other lanes hold the rest. Wait in this run instead of handing off with nothing to do; an
      // item comes free when a lane that died lets its lease run out.
      if (!options.lane || Date.now() + IDLE_POLL_MS >= budget.stopClaimingAt) break;
      await sleep(IDLE_POLL_MS);
      continue;
    }
    items++;
    let outcome: WarmOutcome | null = null;
    let code: string | null = null;
    try {
      outcome = item.kind === "file" ? await warmFile(item.item_id, budget.hardStopAt) : await warmKit(item.item_id, budget.hardStopAt);
    } catch {
      code = "engine_error";
    }
    await save(runId, item, leaseId, outcome, code);
    // Out of time mid-file: it is back in the queue for the next pass (never re-claimed here).
    if (outcome && !outcome.complete) return { items, more: true };
    const current = await currentRun(runId);
    if (!current || current.status !== "running") return { items, more: false };
  }
  if (await finishIfDone(runId)) return { items, more: false };
  return { items, more: await hasOpenItems(runId) };
}

async function hasOpenItems(runId: string): Promise<boolean> {
  const { rows } = await db().query<{ ok: boolean }>(
    `select exists (select 1 from asset_library.media_warm_items where run_id = $1::uuid and status in ('queued', 'working')) as ok`,
    [runId],
  );
  return rows[0]?.ok === true;
}

export async function stopWarmRun(runId?: string | null): Promise<RunRow | null> {
  try {
    const run = await currentRun(runId);
    if (!run) return null;
    const client = await db().connect();
    try {
      await client.query("begin");
      await client.query(RUN_LOCK_SQL, [run.id]);
      await client.query(
        `update asset_library.media_warm_runs set status = 'stopped', finished_at = now(), updated_at = now() where id = $1::uuid and status = 'running'`,
        [run.id],
      );
      await client.query("commit");
    } catch (error) {
      await client.query("rollback").catch(() => undefined);
      throw error;
    } finally {
      client.release();
    }
    return currentRun(run.id);
  } catch (error) {
    if (notReady(error)) throw new WarmNotReady();
    throw error;
  }
}

/** Progress for Settings and the AI tool: counts only (asset ids and short codes for failures). */
export async function warmStatus(runId?: string | null): Promise<WarmStatus | null> {
  let run: RunRow | null;
  try {
    run = await currentRun(runId);
  } catch (error) {
    if (notReady(error)) throw new WarmNotReady();
    throw error;
  }
  if (!run) return null;
  const { rows } = await db().query<{
    kind: string;
    status: string;
    n: number;
    written: number;
    existed: number;
    failed: number;
    live: number;
  }>(
    `select kind, status, count(*)::int as n, coalesce(sum(written), 0)::int as written, coalesce(sum(existed), 0)::int as existed,
            coalesce(sum(failed), 0)::int as failed, count(*) filter (where status = 'working' and lease_until > now())::int as live
       from asset_library.media_warm_items where run_id = $1::uuid group by kind, status`,
    [run.id],
  );
  const { rows: problems } = await db().query<{ kind: string; item_id: string; reason: string | null; failed: number }>(
    `select kind, item_id::text as item_id, reason, failed from asset_library.media_warm_items
      where run_id = $1::uuid and (status = 'failed' or failed > 0)
      order by seq limit 10`,
    [run.id],
  );
  const { rows: skippedRows } = await db().query<{ reason: string | null; n: number }>(
    `select reason, count(*)::int as n from asset_library.media_warm_items where run_id = $1::uuid and status = 'skipped' group by reason`,
    [run.id],
  );
  const sum = (pick: (row: (typeof rows)[number]) => number, where: (row: (typeof rows)[number]) => boolean = () => true) =>
    rows.filter(where).reduce((total, row) => total + pick(row), 0);
  const finished = sum((r) => r.n, (r) => r.status === "done" || r.status === "failed" || r.status === "skipped");
  const elapsedMs = Date.now() - Date.parse(run.started_at);
  return {
    run_id: run.id,
    status: run.status,
    engine_version: run.engine_version,
    current_engine_version: ENGINE_VERSION,
    lanes: run.lanes,
    lanes_working: sum((r) => r.live),
    started_at: run.started_at,
    finished_at: run.finished_at,
    files: {
      total: sum((r) => r.n, (r) => r.kind === "file"),
      done: sum((r) => r.n, (r) => r.kind === "file" && (r.status === "done" || r.status === "skipped" || r.status === "failed")),
    },
    kits: {
      total: sum((r) => r.n, (r) => r.kind === "kit"),
      done: sum((r) => r.n, (r) => r.kind === "kit" && (r.status === "done" || r.status === "skipped" || r.status === "failed")),
    },
    objects: { written: sum((r) => r.written), already_there: sum((r) => r.existed), failed: sum((r) => r.failed) },
    skipped: Object.fromEntries(skippedRows.map((row) => [row.reason ?? "other", row.n])),
    gave_up: sum((r) => r.n, (r) => r.status === "failed"),
    problems: problems.map((row) => ({ kind: row.kind, id: row.item_id, reason: row.reason, failed_sizes: row.failed })),
    eta_minutes: warmEta({ total: run.items_total, finished, elapsedMs, status: run.status }),
  };
}

// ---------------------------------------------------------------------------
// Lanes: each is one invocation of POST /api/admin/media-warm/run, ending by handing off.
// ---------------------------------------------------------------------------

async function relayLane(origin: string, runId: string, hop: number): Promise<string | null> {
  try {
    const { rows } = await db().query<{ id: string | null }>(`select asset_library.media_warm_relay_lane($1, $2::uuid, $3)::text as id`, [origin, runId, hop]);
    return rows[0]?.id ?? null;
  } catch {
    return null;
  }
}

async function relayStatus(requestId: string): Promise<number | null> {
  try {
    const { rows } = await db().query<{ status: number | null }>(`select asset_library.media_parity_relay_status($1::bigint) as status`, [requestId]);
    return rows[0]?.status ?? null;
  } catch {
    return -1;
  }
}

async function postLane(origin: string, runId: string, hop: number, timeoutMs: number): Promise<number | null> {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return null;
  const headers: Record<string, string> = { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" };
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();
  if (bypass) headers["x-vercel-protection-bypass"] = bypass;
  try {
    const res = await fetch(`${origin}/api/admin/media-warm/run`, {
      method: "POST",
      headers,
      body: JSON.stringify({ run_id: runId, hop }),
      signal: AbortSignal.timeout(Math.max(1_000, timeoutMs)),
      cache: "no-store",
    });
    await res.body?.cancel().catch(() => undefined);
    return res.status;
  } catch {
    return null;
  }
}

const ports: HandoffPorts = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  relay: relayLane,
  relayStatus,
  post: postLane,
};

/** Start one lane run (`hop`: its place in the lane's chain): the database relay first, else directly. */
export function startWarmLane(origin: string | null | undefined, runId: string, hop: number, deadline: number): Promise<LaneStart> {
  return startLaneWith(ports, origin, runId, hop, deadline);
}

/**
 * Start the lanes a running run is missing: at most its lane count, never more than the items a
 * lane could take now (queued, or working with an expired lease), less the lanes holding one.
 * Lanes that are not needed stop at their first claim anyway (`claim` checks under a lock).
 */
export async function ensureWarmLanes(origin: string | null | undefined, runId: string, deadline: number): Promise<number> {
  const run = await currentRun(runId);
  if (!run || run.status !== "running") return 0;
  const { rows } = await db().query<{ claimable: number; live: number }>(
    `select count(*) filter (where status = 'queued' or (status = 'working' and lease_until < now()))::int as claimable,
            count(distinct lease_id) filter (where status = 'working' and lease_until > now())::int as live
       from asset_library.media_warm_items where run_id = $1::uuid`,
    [runId],
  );
  const missing = Math.max(0, Math.min(run.lanes - (rows[0]?.live ?? 0), rows[0]?.claimable ?? 0));
  const started = await Promise.all(Array.from({ length: missing }, () => startWarmLane(origin, runId, 0, deadline)));
  return started.filter((start) => start.ok).length;
}

export { relayTokenMatches };
