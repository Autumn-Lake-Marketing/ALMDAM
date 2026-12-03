import "server-only";

import { buildAssetListFilter, type AssetListFilter } from "./assets";
import { db } from "./db";
import { embedSearchQuery, readGatewayStatus } from "./ai-gateway";
import { classifyGatewayError } from "./ai-gateway-errors";
import { getFeatureFlags, ocrPhiEnabled, smartSearchEnabled } from "./feature-flags";
import {
  fuseRankings,
  normalizeSearchQuery,
  readQueryCache,
  shouldUseSmartSearch,
  SMART_MIN_SIMILARITY,
  vectorOnlyIds,
  writeQueryCache,
  type QueryCacheEntry,
  type VectorHit,
} from "./hybrid-rank";
import { isMissingRelation } from "./pg-errors";
import { SIMILAR_CANDIDATE_SQL } from "./similar-assets-rules";
import { getAiSettings } from "./ai-settings-store";
import { allWordsNameTagSql, anyFieldSql, creatorMatchSql, creatorTypeSql, pushWords, type WordParam } from "./search-match-sql";
import { searchWords, wantsWordMatch } from "./search-words";

const QUERY_CACHE = new Map<string, QueryCacheEntry>();
const QUERY_CACHE_TTL_MS = 10 * 60 * 1000;
const QUERY_CACHE_MAX = 500;

export type LibrarySearchPlan =
  | { mode: "keyword" }
  | { mode: "hybrid"; matchIds: string[]; smartIds: string[] };

function rankSql(qParam: number, words: readonly WordParam[], wordMatch: boolean, ocr: boolean): string {
  const q = `$${qParam}`;
  const lowered = `lower(${q})`;
  const creatorType = creatorTypeSql(words);
  const allNameTag = allWordsNameTagSql(words);
  // Every word found somewhere on its own ("Joe flyer"), as the keyword search does.
  const eachWord = wordMatch && words.length > 0
    ? words.map((word) => `(${anyFieldSql(word.sql)}${word.type ? ` or ${word.type}` : ""})`).join(" and ")
    : "false";
  const exactFile = `(lower(a.filename) = lower(${q}) or lower(regexp_replace(a.filename, '\\.[^.]+$', '')) = lower(${q}))`;
  const exactTag = `exists (
    select 1 from asset_library.asset_descriptive_tags adt
    join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
    where adt.asset_id = a.id and lower(t.name) = lower(${q})
  ) or exists (
    select 1 from asset_library.asset_ai_tags aat
    join asset_library.ai_tags t on t.id = aat.ai_tag_id
    where aat.asset_id = a.id and lower(t.name) = lower(${q})
  )`;
  const tagContains = `exists (
    select 1 from asset_library.asset_descriptive_tags adt
    join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
    where adt.asset_id = a.id and position(lower(${q}) in lower(t.name)) > 0
  ) or exists (
    select 1 from asset_library.asset_ai_tags aat
    join asset_library.ai_tags t on t.id = aat.ai_tag_id
    where aat.asset_id = a.id and position(lower(${q}) in lower(t.name)) > 0
  )`;
  const fileContains = `position(lower(${q}) in lower(a.filename)) > 0${allNameTag ? ` or ${allNameTag}` : ""} or ${creatorMatchSql(lowered)}`;
  const tsv = ocr
    ? `exists (
        select 1 from asset_library.asset_ai_analysis an
         where an.asset_id = a.id
           and an.visible_text_tsv @@ websearch_to_tsquery('english', ${q})
      )`
    : "false";
  const described = `exists (
    select 1 from asset_library.asset_ai_analysis an
     where an.asset_id = a.id
       and (
         position(lower(${q}) in lower(coalesce(an.description, ''))) > 0
         or exists (select 1 from unnest(an.keywords) kw where position(lower(${q}) in lower(kw)) > 0)
       )
  )`;
  const legacy = `exists (
    select 1 from asset_library.asset_facilities af
    join asset_library.facilities f on f.id = af.facility_id
    where af.asset_id = a.id and position(lower(${q}) in lower(f.name)) > 0
  ) or exists (
    select 1 from asset_library.core_kit_variants v
    join asset_library.core_kits k on k.id = v.kit_id
    where v.asset_id = a.id
      and (
        position(lower(${q}) in lower(k.name)) > 0
        or position(lower(${q}) in lower(coalesce(k.description, ''))) > 0
      )
  )`;
  return `case
    when ${exactFile} or ${exactTag}${creatorType ? ` or ${creatorType}` : ""} then 1
    when ${tagContains} then 2
    when ${fileContains} then 3
    when ${tsv} then 4
    when ${described} then 5
    when ${legacy} then 6
    when ${eachWord} then 6
    else null
  end`;
}

/** Keyword candidates per filter in a smart search (fused with the vector hits). */
const KEYWORD_CANDIDATES = 300;
/**
 * Filter counts match the words once, for every Library file (`broad`), and keep each count's
 * own top 300 from that list; past this many matches each count runs its own match instead.
 */
const BROAD_KEYWORD_CANDIDATES = 20_000;

async function keywordCandidates(
  filter: AssetListFilter,
  q: string,
  ocr: boolean,
  limit = KEYWORD_CANDIDATES,
): Promise<{ ids: string[]; exactIds: string[] }> {
  const base = buildAssetListFilter({ ...filter, q: undefined, matchIds: undefined });
  const params: unknown[] = [...base.params, q];
  const qParam = params.length;
  const wordMatch = wantsWordMatch(q, searchWords(q));
  // Words are parameters only when the SQL uses them (word-by-word match, or two or more words).
  const words = wordMatch || searchWords(q).length >= 2 ? pushWords(q, params) : [];
  const rank = rankSql(qParam, words, wordMatch, ocr);
  const where = base.where ? `${base.where} and (${rank}) is not null` : `where (${rank}) is not null`;
  const { rows } = await db().query<{ id: string; rank: number }>(
    `select a.id::text as id, (${rank})::int as rank
       from asset_library.assets a
       ${where}
      order by rank asc, a.updated_at desc, a.id desc
      limit ${Math.max(1, Math.floor(limit))}`,
    params,
  );
  return {
    ids: rows.map((row) => row.id),
    exactIds: rows.filter((row) => row.rank === 1).map((row) => row.id),
  };
}

/**
 * The first `KEYWORD_CANDIDATES` of `ordered` (already in keyword order) that `filter` keeps:
 * the same list `keywordCandidates(filter)` returns, without matching the words again.
 */
async function refineCandidates(
  filter: AssetListFilter,
  ordered: { ids: string[]; exactIds: string[] },
): Promise<{ ids: string[]; exactIds: string[] }> {
  if (ordered.ids.length === 0) return { ids: [], exactIds: [] };
  const base = buildAssetListFilter({ ...filter, q: undefined, matchIds: undefined });
  const params: unknown[] = [...base.params, ordered.ids];
  const conditions = base.where ? `${base.where} and` : "where";
  const { rows } = await db().query<{ id: string }>(
    `select a.id::text as id
       from unnest($${params.length}::uuid[]) with ordinality c(id, ord)
       join asset_library.assets a on a.id = c.id
       ${conditions} true
      order by c.ord
      limit ${KEYWORD_CANDIDATES}`,
    params,
  );
  const ids = rows.map((row) => row.id);
  const kept = new Set(ids);
  return { ids, exactIds: ordered.exactIds.filter((id) => kept.has(id)) };
}

/**
 * Every file `filter` (with its words) matches by keyword, once, for the filter counts; null when
 * there are more than `BROAD_KEYWORD_CANDIDATES` (the counts then match the words themselves).
 */
export async function keywordMatchedIds(filter: AssetListFilter): Promise<string[] | null> {
  const built = buildAssetListFilter({ ...filter, matchIds: undefined });
  const { rows } = await db().query<{ id: string }>(
    `select a.id::text as id from asset_library.assets a ${built.where} limit ${BROAD_KEYWORD_CANDIDATES + 1}`,
    built.params,
  );
  return rows.length > BROAD_KEYWORD_CANDIDATES ? null : rows.map((row) => row.id);
}

/** The broad filter's keyword list, or null when it is too long to stand in for each filter's own. */
async function sharedCandidates(
  broad: AssetListFilter,
  text: string,
  ocr: boolean,
): Promise<{ ids: string[]; exactIds: string[] } | null> {
  try {
    const found = await keywordCandidates(broad, text, ocr, BROAD_KEYWORD_CANDIDATES + 1);
    return found.ids.length > BROAD_KEYWORD_CANDIDATES ? null : found;
  } catch (error) {
    if (!isMissingRelation(error)) console.warn(`[ai] search: ${classifyGatewayError(error)}`);
    return null;
  }
}

async function hasEmbeddings(): Promise<boolean> {
  const { rows } = await db().query<{ asset_id: string }>(
    `select asset_id::text as asset_id from asset_library.asset_embeddings limit 1`,
  );
  return rows.length > 0;
}

async function vectorHits(vector: number[], model: string): Promise<VectorHit[]> {
  const literal = `[${vector.join(",")}]`;
  const { rows } = await db().query<{ asset_id: string; similarity: number }>(
    `select s.asset_id::text as asset_id, s.similarity
       from asset_library.match_asset_embeddings($1, $2, 200) s
       join asset_library.assets a on a.id = s.asset_id
      where ${SIMILAR_CANDIDATE_SQL}`,
    [literal, model],
  );
  return rows.map((row) => ({ assetId: row.asset_id, similarity: Number(row.similarity) }));
}

/**
 * Hybrid plan, or keyword when smart search is off, paused, short, empty, or any AI call fails.
 * A failure never throws into the library page.
 */
export async function resolveLibrarySearch(filter: AssetListFilter, q: string | undefined): Promise<LibrarySearchPlan> {
  const [plan] = await resolveLibrarySearches([filter], q);
  return plan ?? { mode: "keyword" };
}

/**
 * Facets share one query, model lookup, embedding, and vector read. Keep their keyword filters
 * separate: each facet deliberately ignores a different part of the current selection.
 * This is scoped to one call, including in Route Handlers where React cache does not dedupe reads.
 */
export async function resolveLibrarySearches(
  filters: AssetListFilter[],
  q: string | undefined,
  /**
   * A filter every one of `filters` narrows (the filter counts pass every Library file): the words
   * are matched once for it, and each filter keeps its own top candidates from that list.
   */
  broad?: AssetListFilter,
): Promise<LibrarySearchPlan[]> {
  const keywordPlans = (): LibrarySearchPlan[] => filters.map(() => ({ mode: "keyword" }));
  const text = q?.trim() ?? "";
  // Browsing and short searches cannot use embeddings. Avoid the AI and settings reads in that case.
  if (filters.length === 0 || !shouldUseSmartSearch({ enabled: true, query: text, paused: false, hasEmbeddings: true })) {
    return keywordPlans();
  }
  try {
    const flags = await getFeatureFlags();
    if (!smartSearchEnabled(flags)) return keywordPlans();
    const [settings, gateway, embedded] = await Promise.all([getAiSettings(), readGatewayStatus(), hasEmbeddings()]);
    if (!shouldUseSmartSearch({ enabled: true, query: text, paused: gateway.paused, hasEmbeddings: embedded })) {
      return keywordPlans();
    }
    const cacheKey = `${settings.embeddingModel}\n${normalizeSearchQuery(text)}`;
    const now = Date.now();
    let vector = readQueryCache(QUERY_CACHE, cacheKey, now, QUERY_CACHE_TTL_MS);
    if (!vector) {
      const embeddedQuery = await embedSearchQuery({
        model: settings.embeddingModel,
        requireZdr: settings.requireZdr,
        value: text,
      });
      if (!embeddedQuery.ok) return keywordPlans();
      vector = embeddedQuery.vector;
      writeQueryCache(QUERY_CACHE, cacheKey, vector, now, QUERY_CACHE_MAX);
    }
    const ocr = ocrPhiEnabled(flags);
    const shared = broad && filters.length > 1 ? await sharedCandidates(broad, text, ocr) : null;
    const [keywords, hits] = await Promise.all([
      Promise.all(
        filters.map(async (filter) => {
          try {
            return shared ? await refineCandidates(filter, shared) : await keywordCandidates(filter, text, ocr);
          } catch (error) {
            if (!isMissingRelation(error)) console.warn(`[ai] search: ${classifyGatewayError(error)}`);
            return null;
          }
        }),
      ),
      vectorHits(vector, settings.embeddingModel),
    ]);
    return keywords.map((keyword): LibrarySearchPlan =>
      keyword
        ? {
            mode: "hybrid",
            matchIds: fuseRankings(keyword.ids, hits, {
              minSimilarity: SMART_MIN_SIMILARITY,
              exactIds: keyword.exactIds,
            }),
            smartIds: vectorOnlyIds(keyword.ids, hits, SMART_MIN_SIMILARITY),
          }
        : { mode: "keyword" },
    );
  } catch (error) {
    if (!isMissingRelation(error)) console.warn(`[ai] search: ${classifyGatewayError(error)}`);
    return keywordPlans();
  }
}
