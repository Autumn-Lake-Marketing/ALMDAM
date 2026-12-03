import "server-only";

import { analyzeAsset, markAnalysisQueued } from "./ai-analysis";
import {
  AI_ANALYSIS_CONCURRENCY,
  AI_BACKFILL_BUDGET_MS,
  budgetExpired,
  orderBackfillCandidates,
  planBackfillBatch,
  remainingDailyAnalyses,
  type BackfillCandidate,
  type BackfillNeed,
} from "./ai-backfill-rules";
import { CORE_VARIANT_SQL } from "./ai-tag-source";
import { analysisFingerprint, ANALYSIS_PROMPT_VERSION } from "./ai-analysis-rules";
import { db } from "./db";
import { embedAssetIds } from "./embeddings";
import { getFeatureFlags, ocrPhiEnabled, similarAssetsEnabled, smartSearchEnabled } from "./feature-flags";
import { notifyApprovedPhi } from "./ai-followup";
import { readGatewayStatus } from "./ai-gateway";
import { getAiSettings } from "./ai-settings-store";
import { isMissingRelation } from "./pg-errors";

const LOCK_A = 867530901;
const LOCK_B = 14;

export type AiBackfillResult = {
  ok: boolean;
  busy?: boolean;
  analyzed: number;
  embedded: number;
  skipped: number;
  failed: number;
  errorCode: string | null;
  remainingAnalyses: number | null;
};

async function dailyDone(): Promise<number> {
  const { rows } = await db().query<{ n: number }>(
    `select count(*)::int as n
       from asset_library.asset_ai_analysis
      where status = 'done'
        and analyzed_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')`,
  );
  return rows[0]?.n ?? 0;
}

async function analysisCandidates(input: {
  model: string;
  skipCore: boolean;
  limit: number;
}): Promise<BackfillCandidate[]> {
  const { rows } = await db().query<{ id: string; created_at: string; need: BackfillNeed }>(
    `select a.id::text as id, a.created_at::text as created_at,
            case
              when an.status = 'queued' then 'queued'
              when an.asset_id is null then 'never'
              else 'stale'
            end as need
       from asset_library.assets a
       left join asset_library.asset_ai_analysis an on an.asset_id = a.id
      where a.status <> 'rejected'
        and ($1::boolean = false or not ${CORE_VARIANT_SQL})
        and (
          an.asset_id is null
          or an.status in ('queued', 'error')
          or an.skip_reason in ('daily_cap', 'flag_off', 'core_variant')
          or (
            an.status = 'done'
            and an.source_fingerprint is distinct from (
              coalesce(a.current_version_id::text, '') || '|' || coalesce(a.content_sha256, '') || '|' || $2 || '|' || $3
            )
          )
        )
      order by case
                 when an.status = 'queued' then 0
                 when an.asset_id is null then 1
                 else 2
               end,
               a.created_at desc
      limit $4`,
    [input.skipCore, input.model, ANALYSIS_PROMPT_VERSION, input.limit],
  );
  return rows.map((row) => ({ id: row.id, need: row.need, createdAt: row.created_at }));
}

async function embeddingCandidates(input: { model: string; skipCore: boolean; limit: number }): Promise<BackfillCandidate[]> {
  const { rows } = await db().query<{ id: string; created_at: string; need: BackfillNeed }>(
    `select a.id::text as id, a.created_at::text as created_at,
            case when e.asset_id is null then 'never' else 'stale' end as need
       from asset_library.assets a
       left join asset_library.asset_embeddings e on e.asset_id = a.id
       left join asset_library.asset_ai_analysis an on an.asset_id = a.id
      where a.status <> 'rejected'
        and ($1::boolean = false or not ${CORE_VARIANT_SQL})
        and (
          e.asset_id is null
          or e.model is distinct from $2
          or (an.updated_at is not null and e.embedded_at < an.updated_at)
        )
      order by a.created_at desc
      limit $3`,
    [input.skipCore, input.model, input.limit],
  );
  return rows.map((row) => ({ id: row.id, need: row.need, createdAt: row.created_at }));
}

async function mapPool(ids: string[], worker: (id: string) => Promise<void>, deadline: number): Promise<void> {
  let index = 0;
  async function run() {
    while (index < ids.length) {
      if (budgetExpired(deadline - AI_BACKFILL_BUDGET_MS, Date.now())) return;
      const id = ids[index];
      index += 1;
      await worker(id);
    }
  }
  const width = Math.min(AI_ANALYSIS_CONCURRENCY, ids.length);
  await Promise.all(Array.from({ length: width }, () => run()));
}

export async function runAiBackfill(input: {
  trigger: "cron" | "admin" | "bulk";
  email?: string | null;
  kind?: "backfill" | "bulk_rerun" | "test";
  analysisLimit?: number;
}): Promise<AiBackfillResult> {
  const empty: AiBackfillResult = {
    ok: false,
    analyzed: 0,
    embedded: 0,
    skipped: 0,
    failed: 0,
    errorCode: null,
    remainingAnalyses: null,
  };
  const client = await db().connect();
  let locked = false;
  try {
    const { rows } = await client.query<{ locked: boolean }>(
      `select pg_try_advisory_lock($1, $2) as locked`,
      [LOCK_A, LOCK_B],
    );
    locked = rows[0]?.locked === true;
    if (!locked) return { ...empty, busy: true, ok: true };
    const flags = await getFeatureFlags();
    const settings = await getAiSettings();
    const gateway = await readGatewayStatus();
    let runId: string | null = null;
    try {
      const inserted = await db().query<{ id: string }>(
        `insert into asset_library.ai_runs (kind, trigger, triggered_by_email)
         values ($1, $2, $3)
         returning id::text as id`,
        [input.kind ?? "backfill", input.trigger, input.email ?? null],
      );
      runId = inserted.rows[0]?.id ?? null;
    } catch (error) {
      if (isMissingRelation(error)) return empty;
      throw error;
    }
    const counts = { analyzed: 0, embedded: 0, skipped: 0, failed: 0, errorCode: null as string | null };
    const started = Date.now();
    const deadline = started + AI_BACKFILL_BUDGET_MS;
    if (gateway.paused) {
      counts.errorCode = gateway.lastErrorCode;
    } else {
      const wantAnalysis = ocrPhiEnabled(flags);
      const wantEmbed = smartSearchEnabled(flags) || similarAssetsEnabled(flags);
      const doneToday = wantAnalysis ? await dailyDone() : 0;
      const analysis = wantAnalysis
        ? await analysisCandidates({ model: settings.visionModel, skipCore: settings.skipCoreVariants, limit: 80 })
        : [];
      const embeddings = wantEmbed
        ? await embeddingCandidates({ model: settings.embeddingModel, skipCore: settings.skipCoreVariants, limit: 200 })
        : [];
      const plan = planBackfillBatch({
        analysis: orderBackfillCandidates(analysis),
        embeddings: orderBackfillCandidates(embeddings),
        doneToday,
        ...(input.analysisLimit != null ? { analysisCap: input.analysisLimit } : {}),
      });
      const flagged: string[] = [];
      if (wantAnalysis && plan.analyzeIds.length > 0) {
        await mapPool(plan.analyzeIds, async (id) => {
          if (Date.now() >= deadline) return;
          const outcome = await analyzeAsset(id, { force: false });
          if (outcome.status === "done") counts.analyzed += 1;
          else if (outcome.status === "error") {
            counts.failed += 1;
            counts.errorCode = outcome.code ?? counts.errorCode;
          } else counts.skipped += 1;
          if (outcome.newlyApprovedReview) flagged.push(id);
        }, deadline);
      }
      await notifyApprovedPhi(flagged);
      if (wantEmbed && Date.now() < deadline) {
        const embedIds = plan.embedIds.filter(() => Date.now() < deadline);
        const embedded = await embedAssetIds(embedIds);
        counts.embedded += embedded.embedded;
        counts.skipped += embedded.skipped;
        counts.failed += embedded.failed;
        counts.errorCode = counts.errorCode ?? embedded.errorCode;
      }
    }
    if (runId) {
      await db().query(
        `update asset_library.ai_runs
            set finished_at = now(), analyzed = $2, embedded = $3, skipped = $4, failed = $5, error_code = $6
          where id = $1::uuid`,
        [runId, counts.analyzed, counts.embedded, counts.skipped, counts.failed, counts.errorCode],
      );
    }
    const doneToday = ocrPhiEnabled(flags) ? await dailyDone().catch(() => 0) : 0;
    return {
      ok: true,
      analyzed: counts.analyzed,
      embedded: counts.embedded,
      skipped: counts.skipped,
      failed: counts.failed,
      errorCode: counts.errorCode,
      remainingAnalyses: remainingDailyAnalyses(doneToday),
    };
  } catch (error) {
    if (isMissingRelation(error)) return empty;
    throw error;
  } finally {
    if (locked) {
      await client.query(`select pg_advisory_unlock($1, $2)`, [LOCK_A, LOCK_B]).catch(() => undefined);
    }
    client.release();
  }
}

/**
 * Reads these files again now (`analyzeAsset` with `force`, the file page's Re-run AI tags), a few at
 * a time; readings that cannot start within the budget are queued for the nightly batch. Answers
 * each file's reading (null when it threw) and the ids left queued. Library bulk Re-run AI tags.
 */
export async function rereadFilesNow(ids: readonly string[]): Promise<{
  readings: Map<string, { status: string; code?: string } | null>;
  queued: string[];
}> {
  const { BULK_AI_RERUN_BUDGET_MS, BULK_AI_RERUN_CONCURRENCY, runBounded } = await import("./bulk-ai-rerun-rules");
  const unique = [...new Set(ids)];
  const readings = new Map<string, { status: string; code?: string } | null>();
  const flagged: string[] = [];
  const queued = await runBounded(
    unique,
    async (id) => {
      try {
        const outcome = await analyzeAsset(id, { force: true });
        readings.set(id, outcome);
        if (outcome.newlyApprovedReview) flagged.push(id);
      } catch (error) {
        if (!isMissingRelation(error)) console.warn(`[ai] ${id}: other`);
        readings.set(id, null);
      }
    },
    { concurrency: BULK_AI_RERUN_CONCURRENCY, budgetMs: BULK_AI_RERUN_BUDGET_MS },
  );
  if (queued.length > 0) await markAnalysisQueued(queued);
  await notifyApprovedPhi(flagged);
  const read = [...readings.keys()];
  if (read.length > 0) {
    const { scheduleEmbedding } = await import("./embeddings");
    scheduleEmbedding(read);
  }
  return { readings, queued };
}

export { analysisFingerprint };
