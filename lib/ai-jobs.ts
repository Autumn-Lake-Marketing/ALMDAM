import "server-only";

import { randomUUID } from "node:crypto";
import { runAsAiApp } from "./audit";
import { CORE_IMPORT_CHUNK, importCoreChunk } from "./core-dropbox-import";
import { planCoreImport, summarizeImportPlan, type PlannedFile } from "./core-import";
import { db } from "./db";
import { dropboxRelPath } from "./dropbox";
import { dropboxEnvAccessToken, listDropboxFolder } from "./dropbox-server";
import {
  CORE_IMPORT_BUDGET_MS,
  CORE_IMPORT_LEASE_S,
  EMPTY_CORE_IMPORT_PROGRESS,
  mergeCoreImportResults,
  readCoreImportProgress,
  type CoreImportProgress,
} from "./mcp-admin-rules";
import { isUuid } from "./assets";
import { coreAssetsEnabled, dropboxImportEnabled, getFeatureFlags } from "./feature-flags";

/**
 * Background jobs an AI app starts (asset_library.ai_jobs). Today: importing Core logos from a
 * Dropbox folder, the same work as Settings → Core import (`importCoreChunk`, idempotent by kit
 * name and SHA-256), in rounds of {@link CORE_IMPORT_CHUNK} files.
 *
 * The tool call that starts a job answers at once and runs it in `after()` for up to
 * {@link CORE_IMPORT_BUDGET_MS}. A lease keeps one runner per job; each status check restarts a
 * job whose lease ran out, so the AI app's polling keeps a big import moving. AI calls carry no
 * browser Dropbox session, so jobs use the server token (DROPBOX_ACCESS_TOKEN).
 */

export const DROPBOX_SERVER_TOKEN_MISSING =
  "Importing Core kits from Dropbox needs ALMDAM's server Dropbox connection (DROPBOX_ACCESS_TOKEN), which is not set up. Use the Core import in ALMDAM instead.";
/** Same cap as the Core import preview. */
export const CORE_IMPORT_PATH_CAP = 4000;

export type CoreImportPlan = {
  root: string;
  files: PlannedFile[];
  kitCount: number;
  kitNames: string[];
  skipped: number;
  truncated: boolean;
};

/** Lists the folder (with subfolders) and plans kits the way the Core import page does. */
export async function planCoreImportFromDropbox(root: string): Promise<CoreImportPlan> {
  const token = dropboxEnvAccessToken();
  if (!token) throw new Error(DROPBOX_SERVER_TOKEN_MISSING);
  const listed = await listDropboxFolder(token, root, true);
  const relPaths = listed.entries
    .filter((entry) => entry.tag === "file")
    .map((entry) => dropboxRelPath(root, entry.path))
    .filter((path): path is string => typeof path === "string" && path.length > 0 && !path.includes(".."))
    .slice(0, CORE_IMPORT_PATH_CAP);
  const plan = planCoreImport(relPaths);
  const summary = summarizeImportPlan(plan);
  return {
    root,
    files: plan.kits.flatMap((kit) => kit.files),
    kitCount: summary.kitCount,
    kitNames: summary.kits.map((kit) => kit.name),
    skipped: summary.skipped.length,
    truncated: listed.truncated || relPaths.length >= CORE_IMPORT_PATH_CAP,
  };
}

export type AiJobRow = {
  id: string;
  connection_id: string;
  user_id: string;
  user_email: string;
  kind: string;
  status: "queued" | "running" | "done" | "failed" | "cancelled";
  input: unknown;
  progress: unknown;
  next_index: number;
  total: number;
  lease_until: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
};

const JOB_COLUMNS = `id::text as id, connection_id::text as connection_id, user_id::text as user_id, user_email,
       kind, status, input, progress, next_index, total, lease_until::text as lease_until, error,
       created_at::text as created_at, updated_at::text as updated_at, finished_at::text as finished_at`;

type CoreImportInput = { root: string; files: PlannedFile[]; upload_batch_id: string };

function readInput(raw: unknown): CoreImportInput | null {
  if (!raw || typeof raw !== "object") return null;
  const row = raw as Record<string, unknown>;
  if (typeof row.root !== "string" || typeof row.upload_batch_id !== "string" || !Array.isArray(row.files)) return null;
  return { root: row.root, upload_batch_id: row.upload_batch_id, files: row.files as PlannedFile[] };
}

export async function createCoreImportJob(input: {
  connectionId: string;
  userId: string;
  email: string;
  plan: CoreImportPlan;
}): Promise<AiJobRow> {
  const jobInput: CoreImportInput = { root: input.plan.root, files: input.plan.files, upload_batch_id: randomUUID() };
  const { rows } = await db().query<AiJobRow>(
    `insert into asset_library.ai_jobs (connection_id, user_id, user_email, kind, status, input, progress, total)
     values ($1::uuid, $2::uuid, $3, 'core_import', 'queued', $4::jsonb, $5::jsonb, $6)
     returning ${JOB_COLUMNS}`,
    [input.connectionId, input.userId, input.email, JSON.stringify(jobInput), JSON.stringify(EMPTY_CORE_IMPORT_PROGRESS), input.plan.files.length],
  );
  return rows[0];
}

export async function getAiJob(id: string): Promise<AiJobRow | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<AiJobRow>(`select ${JOB_COLUMNS} from asset_library.ai_jobs where id = $1::uuid`, [id]);
  return rows[0] ?? null;
}

export async function listRecentAiJobs(limit = 10): Promise<AiJobRow[]> {
  const { rows } = await db().query<AiJobRow>(
    `select ${JOB_COLUMNS} from asset_library.ai_jobs order by created_at desc limit $1`,
    [Math.min(50, Math.max(1, limit))],
  );
  return rows;
}

/** Takes the lease when nobody holds it. Null when another runner has it or the job is over. */
async function claimJob(id: string): Promise<AiJobRow | null> {
  const { rows } = await db().query<AiJobRow>(
    `update asset_library.ai_jobs
        set status = 'running', lease_until = now() + ($2::int * interval '1 second'), updated_at = now()
      where id = $1::uuid
        and status in ('queued', 'running')
        and (lease_until is null or lease_until <= now())
      returning ${JOB_COLUMNS}`,
    [id, CORE_IMPORT_LEASE_S],
  );
  return rows[0] ?? null;
}

async function saveRound(id: string, nextIndex: number, progress: CoreImportProgress, done: boolean): Promise<void> {
  await db().query(
    `update asset_library.ai_jobs
        set next_index = $2, progress = $3::jsonb, updated_at = now(), error = null,
            lease_until = case when $4 then null else now() + ($5::int * interval '1 second') end,
            status = case when $4 then 'done' else status end,
            finished_at = case when $4 then now() else finished_at end
      where id = $1::uuid`,
    [id, nextIndex, JSON.stringify(progress), done, CORE_IMPORT_LEASE_S],
  );
}

async function failJob(id: string, message: string): Promise<void> {
  await db().query(
    `update asset_library.ai_jobs
        set status = 'failed', error = $2, lease_until = null, updated_at = now(), finished_at = now()
      where id = $1::uuid`,
    [id, message.slice(0, 300)],
  );
}

/** Lets the next status check pick the job up again. `problem` is shown until a round succeeds. */
async function releaseJob(id: string, problem: string | null = null): Promise<void> {
  await db().query(
    `update asset_library.ai_jobs
        set lease_until = null, updated_at = now(), error = coalesce($2, error)
      where id = $1::uuid and status = 'running'`,
    [id, problem ? problem.slice(0, 300) : null],
  );
}

/**
 * Works through a Core import job until it is done or the time budget runs out. Activity rows the
 * import writes carry the AI badge of the connection that started it.
 */
export async function runCoreImportJob(id: string, budgetMs = CORE_IMPORT_BUDGET_MS): Promise<void> {
  const job = await claimJob(id);
  if (!job) return;
  await runAsAiApp({ email: job.user_email, connectionId: job.connection_id }, async () => {
    const started = Date.now();
    const input = readInput(job.input);
    if (!input) {
      await failJob(id, "This import job is damaged. Start the import again.");
      return;
    }
    const token = dropboxEnvAccessToken();
    if (!token) {
      await failJob(id, DROPBOX_SERVER_TOKEN_MISSING);
      return;
    }
    // Same switches as the Core import page, checked again on every run.
    const flags = await getFeatureFlags();
    if (!coreAssetsEnabled(flags) || !dropboxImportEnabled(flags)) {
      await failJob(id, "Core kits or Dropbox import were turned off, so the import stopped. Start it again once both are on.");
      return;
    }
    let index = job.next_index;
    let progress = readCoreImportProgress(job.progress);
    try {
      while (index < input.files.length) {
        if (Date.now() - started >= budgetMs) {
          await releaseJob(id);
          return;
        }
        const chunk = input.files.slice(index, index + CORE_IMPORT_CHUNK);
        const results = await importCoreChunk({
          token,
          root: input.root,
          files: chunk,
          uploadBatchId: input.upload_batch_id,
          dryRun: false,
          actor: { id: job.user_id, email: job.user_email },
        });
        progress = mergeCoreImportResults(progress, results);
        index += chunk.length;
        await saveRound(id, index, progress, index >= input.files.length);
      }
      if (input.files.length === 0) await saveRound(id, 0, progress, true);
    } catch (error) {
      const code = (error as { code?: string }).code;
      const message =
        code === "dropbox_auth"
          ? "ALMDAM's server Dropbox connection was refused. Ask an admin to renew DROPBOX_ACCESS_TOKEN."
          : error instanceof Error && error.message
            ? error.message
            : "The import stopped. Check the status again to resume.";
      console.error("[ai-jobs] core import stopped", error instanceof Error ? error.name : "error");
      if (code === "dropbox_auth" || message.includes("Cloudinary is not configured")) await failJob(id, message);
      else await releaseJob(id, `The last round stopped (${message.slice(0, 200)}). Checking the status tries again from the same files.`);
    }
  });
}
