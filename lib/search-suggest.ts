import "server-only";

import { buildAssetListFilter } from "./assets";
import type { AppRole } from "./auth-rules";
import type { Access, Capability } from "./access-grant-rules";
import { searchCollections } from "./collections";
import { collectionScopeSql } from "./collection-access";
import { reachesCollections, type CollectionGrant } from "./collection-access-rules";
import { searchCoreAssets } from "./core-assets";
import { coreSectionId, coreKitDisplayName } from "./core-sections";
import { db } from "./db";
import { coreAssetsEnabled, getFeatureFlags } from "./feature-flags";
import { brandingVisible } from "./library";
import { isMissingRelation } from "./pg-errors";
import { personFacilityAffinity } from "./search-ranking";
import { CREATOR_DISPLAY_SQL } from "./creator-sql";
import { isSystemCreatorName } from "./creator-merge-rules";
import {
  balanceRecents,
  cleanRecents,
  fileNameSuggestion,
  normalizeSuggestText,
  parseSuggestQuery,
  rankSuggestions,
  RECENT_LIMIT,
  searchTokens,
  SHARED_QUERY_MIN_PEOPLE,
  SUGGEST_HISTORY_DAYS,
  SUGGESTION_LIMIT,
  TYPING_BURST_MS,
  tidySuggestText,
  type SuggestCandidate,
  type SuggestionKind,
  type VocabKind,
} from "./search-suggest-rules";

/**
 * Search suggestions (S3) for one person. The rules, sources, and privacy limits are described
 * in lib/search-suggest-rules.ts. Shared lists (vocabulary per access level, everyone's settled
 * searches, tags per facility) are cached in memory per server instance for a few minutes.
 */

export type SuggestViewer = {
  role: AppRole;
  capabilities: readonly Capability[];
  collectionGrants?: readonly CollectionGrant[];
  id: string;
  email: string;
};

const CACHE_MS = 5 * 60 * 1000;
/** Other people's words checked against this person's access per request, at most. */
const CHECK_MAX = 6;

type VocabWord = { text: string; files: number; kind: VocabKind };

type Cached<T> = { at: number; value: T };
const vocabCache = new Map<string, Cached<VocabWord[]>>();
let sharedCache: Cached<{ text: string; people: number }[]> | null = null;
const facilityTagCache = new Map<string, Cached<Map<string, number>>>();

function fresh<T>(entry: Cached<T> | null | undefined): T | null {
  return entry && Date.now() - entry.at < CACHE_MS ? entry.value : null;
}

/** Forget cached lists (tests, and after a big import). */
export function clearSuggestCache(): void {
  vocabCache.clear();
  sharedCache = null;
  facilityTagCache.clear();
}

async function rows<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  try {
    return (await db().query<T>(sql, params)).rows;
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

/** Approved Library files only: never pending, rejected, archived, restricted, or Branding kit files. */
const LIBRARY_FILE = `a.status = 'approved'
  and not exists (select 1 from asset_library.core_kit_variants v where v.asset_id = a.id)`;

type AccessTier = { key: string; branding: boolean; collections: boolean };

function accessTier(viewer: Access & { collectionGrants?: readonly CollectionGrant[] }, coreOn: boolean): AccessTier {
  const branding = brandingVisible(viewer.role, coreOn);
  // Collection names: only collections this person may see (View Collections, or added to one).
  // They are read per person (collectionWords), never from the shared cache.
  const collections = reachesCollections(viewer);
  return { key: branding ? "b" : "-", branding, collections };
}

/**
 * Names of the collections this person may see, with how many files each holds. Read per request
 * (not cached), so a collection limited to its members, or someone taken off one, drops out at once.
 */
async function collectionWords(viewer: SuggestViewer): Promise<VocabWord[]> {
  if (!reachesCollections(viewer)) return [];
  const params: unknown[] = [];
  const scope = collectionScopeSql(viewer, params);
  const list = await rows<{ name: string; n: number }>(
    `select c.name, (select count(*)::int from asset_library.collection_assets ca where ca.collection_id = c.id) as n
       from asset_library.collections c
      where ${scope} and c.request_id is null and c.archived_at is null and (to_jsonb(c)->>'file_link_asset_id') is null`,
    params,
  );
  const out: VocabWord[] = [];
  for (const row of list) {
    const text = tidySuggestText(String(row.name ?? ""));
    if (text) out.push({ text, files: Number(row.n) || 0, kind: "collection" });
  }
  return out;
}

/** Most file names one vocabulary list holds (newest files first). */
const FILE_NAME_MAX = 5000;

/** Words this access level can already see, with how many files (or logos) carry each. Collections are per person. */
async function vocabulary(tier: AccessTier): Promise<VocabWord[]> {
  const cached = fresh(vocabCache.get(tier.key));
  if (cached) return cached;
  const [names, tags, aiTags, facilities, kits, creators] = await Promise.all([
    // File names of approved Library files: everyone who can browse may open these.
    rows<{ filename: string }>(
      `select a.filename
         from asset_library.assets a
        where ${LIBRARY_FILE}
        order by a.created_at desc
        limit ${FILE_NAME_MAX}`,
    ),
    rows<{ name: string; n: number }>(
      `select t.name, count(distinct a.id)::int as n
         from asset_library.descriptive_tags t
         join asset_library.asset_descriptive_tags adt on adt.descriptive_tag_id = t.id
         join asset_library.assets a on a.id = adt.asset_id
        where ${LIBRARY_FILE}
        group by t.name`,
    ),
    rows<{ name: string; n: number }>(
      `select t.name, count(distinct a.id)::int as n
         from asset_library.ai_tags t
         join asset_library.asset_ai_tags aat on aat.ai_tag_id = t.id
         join asset_library.assets a on a.id = aat.asset_id
        where ${LIBRARY_FILE}
        group by t.name`,
    ),
    rows<{ name: string; n: number }>(
      `select f.name, count(distinct a.id)::int as n
         from asset_library.facilities f
         join asset_library.asset_facilities af on af.facility_id = f.id
         join asset_library.assets a on a.id = af.asset_id
        where ${LIBRARY_FILE}
        group by f.name`,
    ),
    tier.branding
      ? rows<{ name: string; n: number }>(
          `select k.name, count(distinct ca.id)::int as n
             from asset_library.core_kits k
             join asset_library.core_assets ca on ca.kit_id = k.id
            where exists (
                    select 1 from asset_library.core_kit_variants v
                      join asset_library.assets a on a.id = v.asset_id
                     where v.core_asset_id = ca.id and a.status = 'approved' and a.expired_at is null)
            group by k.name`,
        )
      : Promise.resolve([]),
    // Creator names as the file page shows them (display name, else the part of an email before
    // the @), on approved Library files only. Empty before the Creator migration.
    rows<{ name: string; n: number }>(
      `select ${CREATOR_DISPLAY_SQL} as name, count(distinct a.id)::int as n
         from asset_library.asset_creators cr
         join asset_library.assets a on a.id = cr.asset_id
        where ${LIBRARY_FILE}
        group by 1`,
    ),
  ]);
  const words: VocabWord[] = [];
  const nameCounts = new Map<string, { text: string; files: number }>();
  for (const row of names) {
    const text = fileNameSuggestion(String(row.filename ?? ""));
    if (!text) continue;
    const key = normalizeSuggestText(text);
    const entry = nameCounts.get(key) ?? { text, files: 0 };
    entry.files += 1;
    nameCounts.set(key, entry);
  }
  for (const entry of nameCounts.values()) words.push({ ...entry, kind: "name" });
  const listed: [readonly { name: string; n: number }[], VocabKind][] = [
    [tags, "tag"],
    [aiTags, "tag"],
    [facilities, "facility"],
    [creators.filter((row) => !isSystemCreatorName(String(row.name ?? "")) && !String(row.name ?? "").includes("@")), "creator"],
  ];
  for (const [list, kind] of listed) {
    for (const row of list) {
      const text = tidySuggestText(String(row.name ?? ""));
      if (text) words.push({ text, files: Number(row.n) || 0, kind });
    }
  }
  let logos = 0;
  for (const row of kits) {
    const name = String(row.name ?? "");
    const text = tidySuggestText(coreSectionId(name) === "corporate" ? "Corporate" : coreKitDisplayName(name));
    const n = Number(row.n) || 0;
    logos += n;
    if (text) words.push({ text, files: n, kind: "branding" });
  }
  if (logos > 0) words.push({ text: "logo", files: logos, kind: "branding" });
  vocabCache.set(tier.key, { at: Date.now(), value: words });
  return words;
}

/**
 * Everyone's settled searches (the typing-burst rule from settledQueries, in SQL), searched by at
 * least SHARED_QUERY_MIN_PEOPLE people, leaving out searches made with Restricted included and
 * searches that found nothing.
 */
async function sharedSearches(): Promise<{ text: string; people: number }[]> {
  const cached = fresh(sharedCache);
  if (cached) return cached;
  const norm = (column: string) => `lower(regexp_replace(btrim(${column}), '\\s+', ' ', 'g'))`;
  const found = await rows<{ q: string; shown: string; people: number }>(
    `with ev as (
       select user_id, ${norm("query")} as q,
              regexp_replace(btrim(query), '\\s+', ' ', 'g') as shown,
              occurred_at, result_count,
              coalesce(filters->>'includeRestricted', 'false') = 'true' as restricted,
              lead(${norm("query")}) over w as next_q,
              lead(occurred_at) over w as next_at
         from asset_library.search_events
        where user_id is not null and btrim(query) <> ''
          and occurred_at > now() - interval '${SUGGEST_HISTORY_DAYS} days'
       window w as (partition by user_id order by occurred_at)
     )
     select q, mode() within group (order by shown) as shown, count(distinct user_id)::int as people
       from ev
      where char_length(q) between 2 and 80
        and not restricted
        and result_count > 0
        and not (next_at is not null and next_at < occurred_at + interval '${TYPING_BURST_MS} milliseconds'
                 and next_q <> q and (starts_with(next_q, q) or starts_with(q, next_q)))
      group by q
     having count(distinct user_id) >= $1
      order by people desc, q
      limit 2000`,
    [SHARED_QUERY_MIN_PEOPLE],
  );
  const value = found.map((row) => ({ text: tidySuggestText(row.shown), people: Number(row.people) || 0 }));
  sharedCache = { at: Date.now(), value };
  return value;
}

/**
 * This person's own recent searches worth showing again (cleanRecents: settled, not junk or
 * gibberish, not half-typed, one entry per search, and the latest run found something), newest
 * first, with how often they settled on each.
 */
async function ownSearches(userId: string): Promise<{ text: string; count: number }[]> {
  const found = await rows<{ query: string; at: number; results: number | null }>(
    `select query, (extract(epoch from occurred_at) * 1000)::float8 as at, result_count as results
       from asset_library.search_events
      where user_id = $1::uuid and btrim(query) <> ''
        and occurred_at > now() - interval '${SUGGEST_HISTORY_DAYS} days'
      order by occurred_at desc
      limit 500`,
    [userId],
  );
  return cleanRecents(
    found.reverse().map((row) => ({ query: row.query, at: Number(row.at), results: row.results == null ? null : Number(row.results) })),
  ).map(({ text, count }) => ({ text, count }));
}

/** Tag (and AI tag) counts on approved Library files at one facility, by lowercase name. */
async function facilityTagCounts(facilityId: string): Promise<Map<string, number>> {
  const cached = fresh(facilityTagCache.get(facilityId));
  if (cached) return cached;
  const found = await rows<{ name: string; n: number }>(
    `select lower(name) as name, sum(n)::int as n from (
       select t.name, count(distinct a.id) as n
         from asset_library.descriptive_tags t
         join asset_library.asset_descriptive_tags adt on adt.descriptive_tag_id = t.id
         join asset_library.assets a on a.id = adt.asset_id
         join asset_library.asset_facilities af on af.asset_id = a.id and af.facility_id = $1::uuid
        where ${LIBRARY_FILE}
        group by t.name
       union all
       select t.name, count(distinct a.id) as n
         from asset_library.ai_tags t
         join asset_library.asset_ai_tags aat on aat.ai_tag_id = t.id
         join asset_library.assets a on a.id = aat.asset_id
         join asset_library.asset_facilities af on af.asset_id = a.id and af.facility_id = $1::uuid
        where ${LIBRARY_FILE}
        group by t.name
     ) x group by lower(name)`,
    [facilityId],
  );
  const map = new Map(found.map((row) => [row.name, Number(row.n) || 0]));
  if (facilityTagCache.size > 200) facilityTagCache.clear();
  facilityTagCache.set(facilityId, { at: Date.now(), value: map });
  return map;
}

/**
 * Whether these words find something this person may open: an approved Library file by name,
 * tag, AI tag, or facility (never by AI description), a Branding logo (Viewers and up), or a
 * collection this person may see.
 */
async function findsSomething(text: string, tier: AccessTier, viewer: SuggestViewer): Promise<boolean> {
  const built = buildAssetListFilter({ status: ["approved"], q: text, excludeCoreKitMembers: true });
  const { rows: hit } = await db().query<{ ok: boolean }>(
    `select exists (select 1 from asset_library.assets a ${built.where}) as ok`,
    built.params,
  );
  if (hit[0]?.ok) return true;
  const tokens = searchTokens(text);
  if (tier.branding && (await searchCoreAssets(tokens, 1)).total > 0) return true;
  if (tier.collections && (await searchCollections(tokens, 1, viewer)).length > 0) return true;
  return false;
}

export type Suggestion = { text: string; kind: SuggestionKind };

export async function suggestSearches(viewer: SuggestViewer, typed: string): Promise<Suggestion[]> {
  const q = parseSuggestQuery(typed);
  if (!q) return [];
  const flags = await getFeatureFlags();
  const tier = accessTier(viewer, coreAssetsEnabled(flags));
  const [sharedVocab, collectionVocab, shared, own, affinity] = await Promise.all([
    vocabulary(tier),
    collectionWords(viewer),
    sharedSearches(),
    ownSearches(viewer.id),
    personFacilityAffinity({ id: viewer.id, email: viewer.email }),
  ]);
  const vocab = [...sharedVocab, ...collectionVocab];

  // Facility affinity: the facility's own name, and tags mostly found at that facility.
  const top = affinity[0];
  const [topTags, facilityNames] = await Promise.all([
    top ? facilityTagCounts(top.facilityId) : Promise.resolve(new Map<string, number>()),
    affinity.length > 0
      ? rows<{ id: string; name: string }>(`select id::text as id, name from asset_library.facilities where id = any($1::uuid[])`, [
          affinity.map((row) => row.facilityId),
        ])
      : Promise.resolve([]),
  ]);
  const facilityWeight = new Map<string, number>();
  for (const row of facilityNames) {
    const weight = affinity.find((entry) => entry.facilityId === row.id)?.weight ?? 0;
    facilityWeight.set(normalizeSuggestText(row.name), weight);
  }
  const vocabFiles = new Map(vocab.map((word) => [normalizeSuggestText(word.text), word.files]));
  const facilityScore = (text: string): number => {
    const key = normalizeSuggestText(text);
    const named = facilityWeight.get(key);
    if (named != null) return named;
    const atTop = topTags.get(key) ?? 0;
    const everywhere = vocabFiles.get(key) ?? 0;
    return top && atTop > 0 && everywhere > 0 ? Math.min(1, atTop / everywhere) * top.weight : 0;
  };

  const candidates: SuggestCandidate[] = [];
  for (const word of vocab) {
    candidates.push({ text: word.text, source: "vocab", kind: word.kind, popularity: word.files, facility: facilityScore(word.text) });
  }
  for (const row of own) candidates.push({ text: row.text, source: "own", own: row.count, facility: facilityScore(row.text) });
  for (const row of shared) candidates.push({ text: row.text, source: "shared", popularity: row.people, facility: facilityScore(row.text) });

  const ranked = rankSuggestions(q, candidates);
  // Other people's words only after checking they find something this person may open.
  const toCheck = ranked.slice(0, SUGGESTION_LIMIT + CHECK_MAX).filter((row) => row.needsCheck).slice(0, CHECK_MAX);
  const checked = new Map(
    await Promise.all(toCheck.map(async (row) => [row.text, await findsSomething(row.text, tier, viewer)] as const)),
  );
  const passing: Suggestion[] = [];
  for (const row of ranked) {
    if (row.needsCheck && checked.get(row.text) !== true) continue;
    passing.push({ text: row.text, kind: row.kind });
    // Enough to balance: three, plus room for two recent searches to give way to real matches.
    if (passing.length >= SUGGESTION_LIMIT * 3) break;
  }
  // At most two of the three are the person's own recent searches while real matches remain.
  return balanceRecents(passing);
}

/**
 * The bar is focused with nothing typed: this person's own recent searches worth repeating, newest
 * first, at most RECENT_LIMIT. Only ever this person's own (never shared), labelled "recent".
 */
export async function recentSearches(viewer: Pick<SuggestViewer, "id">): Promise<Suggestion[]> {
  const own = await ownSearches(viewer.id);
  return own.slice(0, RECENT_LIMIT).map((row) => ({ text: row.text, kind: "recent" as const }));
}
