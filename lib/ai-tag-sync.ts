import "server-only";

import type { PoolClient } from "pg";
import { db } from "./db";
import { isUuid } from "./assets";
import { isMissingRelation } from "./pg-errors";
import { aiTagKey, aiTagsFromKeywords, planAiTagSync } from "./ai-tag-sync-rules";

/**
 * AI tags from the image reading (rules in lib/ai-tag-sync-rules.ts). The reading's keywords
 * replace the file's AI tags, except tags a person removed from it. Idempotent.
 */

async function removedKeys(client: Pick<PoolClient, "query">, assetId: string): Promise<Set<string>> {
  await client.query("savepoint ai_tag_removals");
  try {
    const { rows } = await client.query<{ name_key: string }>(
      `select name_key from asset_library.asset_ai_tag_removals where asset_id = $1::uuid`,
      [assetId],
    );
    await client.query("release savepoint ai_tag_removals");
    return new Set(rows.map((row) => row.name_key));
  } catch (error) {
    await client.query("rollback to savepoint ai_tag_removals");
    // Before 20261026120000_review_page_fixes.sql removals are not remembered.
    if (isMissingRelation(error)) return new Set();
    throw error;
  }
}

/** Replaces one file's AI tags with its reading's keywords. Returns the AI tags it now has. */
export async function syncAiTagsFromKeywords(assetId: string, keywords: readonly unknown[]): Promise<string[]> {
  if (!isUuid(assetId)) return [];
  const client = await db().connect();
  try {
    await client.query("begin");
    // One sync per file at a time (two readings finishing together, or the backfill).
    await client.query(`select pg_advisory_xact_lock(hashtext('ai-tag-sync:' || $1))`, [assetId]);
    const removed = await removedKeys(client, assetId);
    const next = aiTagsFromKeywords(keywords, removed);
    const { rows } = await client.query<{ id: string; name: string }>(
      `select t.id::text as id, t.name
         from asset_library.asset_ai_tags aat
         join asset_library.ai_tags t on t.id = aat.ai_tag_id
        where aat.asset_id = $1::uuid`,
      [assetId],
    );
    const plan = planAiTagSync(
      rows.map((row) => row.name),
      next,
    );
    const removeKeys = new Set(plan.remove.map(aiTagKey));
    const removeIds = rows.filter((row) => removeKeys.has(aiTagKey(row.name))).map((row) => row.id);
    if (removeIds.length > 0) {
      await client.query(`delete from asset_library.asset_ai_tags where asset_id = $1::uuid and ai_tag_id = any($2::uuid[])`, [
        assetId,
        removeIds,
      ]);
    }
    for (const name of plan.add) {
      await client.query(
        `insert into asset_library.ai_tags (name) values ($1)
         on conflict ((lower(name))) do nothing`,
        [name],
      );
      await client.query(
        `insert into asset_library.asset_ai_tags (asset_id, ai_tag_id, confidence)
         select $1::uuid, t.id, null from asset_library.ai_tags t where lower(t.name) = lower($2)
         on conflict do nothing`,
        [assetId, name],
      );
    }
    await client.query("commit");
    return next;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** A person removed an AI tag from a file: the next reading leaves it off. */
export async function rememberAiTagRemoval(assetId: string, name: string, email: string | null): Promise<void> {
  const key = aiTagKey(name);
  if (!isUuid(assetId) || !key) return;
  try {
    await db().query(
      `insert into asset_library.asset_ai_tag_removals (asset_id, name_key, removed_by_email)
       values ($1::uuid, $2, $3)
       on conflict do nothing`,
      [assetId, key.slice(0, 200), email],
    );
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
}

export type AiTagBackfillResult = {
  /** Files with a finished reading, keywords, and no AI tags. */
  candidates: number;
  /** Files given AI tags in this run (0 on a dry run). */
  tagged: number;
  /** AI tags written in this run. */
  tags: number;
  /** Asset ids looked at, for the report. */
  assetIds: string[];
};

/**
 * Backfill (`npm run backfill:ai-tags-from-reading`): files whose reading finished with keywords but
 * that have no AI tags get the keywords as AI tags. Files that already have AI tags are left alone.
 * A dry run only counts. Never runs on its own.
 */
export async function backfillAiTagsFromReadings(options: { apply: boolean; limit: number }): Promise<AiTagBackfillResult> {
  const limit = Math.max(1, Math.min(Math.floor(options.limit) || 500, 5000));
  const { rows } = await db().query<{ asset_id: string; keywords: string[] }>(
    `select an.asset_id::text as asset_id, an.keywords
       from asset_library.asset_ai_analysis an
       join asset_library.assets a on a.id = an.asset_id
      where an.status = 'done'
        and coalesce(cardinality(an.keywords), 0) > 0
        and not exists (select 1 from asset_library.asset_ai_tags aat where aat.asset_id = an.asset_id)
      order by an.analyzed_at desc nulls last, an.asset_id
      limit $1`,
    [limit],
  );
  const result: AiTagBackfillResult = { candidates: rows.length, tagged: 0, tags: 0, assetIds: rows.map((row) => row.asset_id) };
  if (!options.apply) return result;
  for (const row of rows) {
    const written = await syncAiTagsFromKeywords(row.asset_id, row.keywords ?? []);
    if (written.length > 0) {
      result.tagged += 1;
      result.tags += written.length;
    }
  }
  return result;
}
