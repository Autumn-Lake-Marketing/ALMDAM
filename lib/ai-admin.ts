import "server-only";

import { CORE_VARIANT_SQL } from "./ai-tag-source";
import { db } from "./db";
import { isMissingRelation } from "./pg-errors";

export type AiCoverage = {
  mainTotal: number;
  mainAnalyzed: number;
  mainPhiOpen: number;
  mainEmbedded: number;
  mainWaiting: number;
  mainErrors: number;
  coreTotal: number;
  coreSkipped: number;
  coreAnalyzed: number;
  coreEmbedded: number;
};

export type AiRunRow = {
  id: string;
  kind: string;
  trigger: string;
  started_at: string;
  finished_at: string | null;
  analyzed: number;
  embedded: number;
  skipped: number;
  failed: number;
  error_code: string | null;
};

const OPEN_SQL = `an.phi_severity = 'review'
  and not exists (
    select 1 from asset_library.asset_phi_reviews r
     where r.asset_id = an.asset_id
       and r.source_fingerprint = an.source_fingerprint
  )`;

type CoverageRow = {
  main_total: number;
  main_analyzed: number;
  main_phi_open: number;
  main_embedded: number;
  main_waiting: number;
  main_errors: number;
  core_total: number;
  core_skipped: number;
  core_analyzed: number;
  core_embedded: number;
};

export async function loadAiAdminSnapshot(): Promise<{ ready: boolean; coverage: AiCoverage | null; runs: AiRunRow[] }> {
  try {
    const coverage = await db().query<CoverageRow>(
      `select
         count(*) filter (where not ${CORE_VARIANT_SQL})::int as main_total,
         count(*) filter (where not ${CORE_VARIANT_SQL} and an.status = 'done')::int as main_analyzed,
         count(*) filter (where not ${CORE_VARIANT_SQL} and ${OPEN_SQL})::int as main_phi_open,
         count(*) filter (where not ${CORE_VARIANT_SQL} and e.asset_id is not null)::int as main_embedded,
         count(*) filter (
           where not ${CORE_VARIANT_SQL}
             and (an.asset_id is null or an.status = 'queued' or an.skip_reason = 'daily_cap')
         )::int as main_waiting,
         count(*) filter (where not ${CORE_VARIANT_SQL} and an.status = 'error')::int as main_errors,
         count(*) filter (where ${CORE_VARIANT_SQL})::int as core_total,
         count(*) filter (where ${CORE_VARIANT_SQL} and an.skip_reason = 'core_variant')::int as core_skipped,
         count(*) filter (where ${CORE_VARIANT_SQL} and an.status = 'done')::int as core_analyzed,
         count(*) filter (where ${CORE_VARIANT_SQL} and e.asset_id is not null)::int as core_embedded
       from asset_library.assets a
       left join asset_library.asset_ai_analysis an on an.asset_id = a.id
       left join asset_library.asset_embeddings e on e.asset_id = a.id
      where a.status <> 'rejected'`,
    );
    const runs = await db().query<AiRunRow>(
      `select id::text as id, kind, trigger, started_at::text as started_at, finished_at::text as finished_at,
              analyzed, embedded, skipped, failed, error_code
         from asset_library.ai_runs
        order by started_at desc
        limit 10`,
    );
    const row = coverage.rows[0];
    return {
      ready: true,
      coverage: row
        ? {
            mainTotal: row.main_total,
            mainAnalyzed: row.main_analyzed,
            mainPhiOpen: row.main_phi_open,
            mainEmbedded: row.main_embedded,
            mainWaiting: row.main_waiting,
            mainErrors: row.main_errors,
            coreTotal: row.core_total,
            coreSkipped: row.core_skipped,
            coreAnalyzed: row.core_analyzed,
            coreEmbedded: row.core_embedded,
          }
        : null,
      runs: runs.rows,
    };
  } catch (error) {
    if (isMissingRelation(error)) return { ready: false, coverage: null, runs: [] };
    throw error;
  }
}
