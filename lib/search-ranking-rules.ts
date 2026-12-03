/**
 * Library result order (S8). Pure: no database or network. There are no sort controls; the
 * Library, its API, and the AI app's search_library all order files by one score:
 *
 *   score = relevance × w.relevance      (only with words: how well the file matches them)
 *         + popularity × w.popularity    (downloads in the last 30 days, everyone)
 *         + history × w.history          (this person's own downloads of the file)
 *         + facility × w.facility        (the file is at this person's facility: their profile
 *                                          facility first, else the ones they work with most)
 *         + newness × w.newness          (a boost for new uploads that halves every 14 days)
 *
 * Every signal is scaled to 0..1 first, so a weight reads as "at most this much". Relevance
 * dominates when there are words (the gap between match tiers is larger than the other signals
 * usually add up to).
 *
 * Browsing with no words (the Library's default order, Oct 26, 2026): most popular over the last
 * 30 days first, by the number of downloads in that window (BROWSE_PRIMARY_SQL). Only files with the
 * same number of recent downloads are ordered by the rest of the score, so newness (and the
 * person's facility and own downloads) is a light tiebreak, then the newest upload. Views are not a
 * signal: assets.view_count is a lifetime counter with no dates, so it cannot say what was popular
 * in the last 30 days.
 *
 * Defaults are DEFAULT_RANKING_WEIGHTS and RANKING_TUNING below. An admin can override the
 * weights without a deploy with the `search_ranking_weights` row in `asset_library.app_settings`
 * (a JSON string such as `"{\"popularity\":0.2}"`; missing keys keep their default, each value is
 * clamped to 0..10). lib/search-ranking.ts reads it; `rankScoreSql` turns it into SQL.
 */

import { allWordsNameTagSql, creatorMatchSql, creatorTypeSql, pushWords } from "./search-match-sql";
import { searchWords } from "./search-words";

export type RankingWeights = {
  /** How well the file matches the words. Only counts when there are words. */
  relevance: number;
  /** Downloads in the last 30 days, across everyone. */
  popularity: number;
  /** This person's own downloads of the file. */
  history: number;
  /** The file is at a facility this person works with most (filters, downloads, uploads). */
  facility: number;
  /** Newly uploaded files, fading with age. */
  newness: number;
};

export const DEFAULT_RANKING_WEIGHTS: Readonly<RankingWeights> = Object.freeze({
  relevance: 1,
  popularity: 0.12,
  history: 0.05,
  facility: 0.05,
  newness: 0.08,
});

export const RANKING_TUNING = Object.freeze({
  /** Days of downloads that count toward popularity (and the browse order). */
  popularityWindowDays: 30,
  /** Popularity is half-way to its full weight at this many downloads in the window. */
  popularityHalf: 5,
  /** History is half-way to its full weight at this many of the person's own downloads. */
  historyHalf: 2,
  /** The newness boost halves every this many days after upload. */
  newnessHalfLifeDays: 14,
  /** Smart (hybrid) search: result p (1-based) scores 1 / (1 + (p - 1) / hybridDecay). */
  hybridDecay: 8,
});

/**
 * Keyword search match tiers, best first:
 *   1 (1.0)  the exact file name or tag, or Creator plus type: the search names a Creator and what
 *            the file is ("flyer Joe made": a Creator is Joe and the name or a tag says flyer; or a
 *            type word such as "photo"), decisions of Oct 25, 2026, item 5,
 *   2 (0.75) a tag contains the words,
 *   3 (0.5)  the file name contains the words, every word is in the name or tags, or a Creator's
 *            name contains the words,
 *   4 (0.25) anything else the keyword search matches (facility name, AI tag, Branding kit name,
 *            or the words spread over several of those).
 * So a Creator-plus-type match ranks above any file that matches on its name or tags alone, short
 * of the exact name or tag.
 */
export const KEYWORD_TIER_RELEVANCE: readonly number[] = Object.freeze([1, 0.75, 0.5, 0.25]);

export const RANKING_WEIGHT_MAX = 10;
export const RANKING_SETTING_KEY = "search_ranking_weights";

const WEIGHT_KEYS = Object.keys(DEFAULT_RANKING_WEIGHTS) as (keyof RankingWeights)[];

/**
 * Reads the admin override: a JSON object (or a JSON string of one). Unknown keys are ignored,
 * missing or bad values keep the default, and each value is clamped to 0..RANKING_WEIGHT_MAX.
 */
export function parseRankingWeights(raw: unknown): RankingWeights {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return { ...DEFAULT_RANKING_WEIGHTS };
    }
    // A jsonb string holding a JSON object arrives double-encoded.
    if (typeof value === "string") return parseRankingWeights(value);
  }
  const out: RankingWeights = { ...DEFAULT_RANKING_WEIGHTS };
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  const row = value as Record<string, unknown>;
  for (const key of WEIGHT_KEYS) {
    const n = typeof row[key] === "number" ? (row[key] as number) : Number.NaN;
    if (Number.isFinite(n)) out[key] = Math.min(RANKING_WEIGHT_MAX, Math.max(0, n));
  }
  return out;
}

/** 0..1, half-way at RANKING_TUNING.popularityHalf downloads in the last 30 days. */
export function popularityScore(recentDownloads: number): number {
  const p = Math.max(0, recentDownloads);
  return p / (p + RANKING_TUNING.popularityHalf);
}

/** One file as the browse order sees it (no words). */
export type BrowseRow = { recentDownloads: number; score: number; createdAt: number };

/**
 * The browse order (no words), as the SQL sorts it: more downloads in the last 30 days first; then
 * the rest of the score (newness, facility, own downloads); then the newest upload. With the
 * popularity weight set to 0 (an admin override) the downloads key is skipped too.
 */
export function compareBrowse(a: BrowseRow, b: BrowseRow, weights: RankingWeights = DEFAULT_RANKING_WEIGHTS): number {
  if (weights.popularity > 0 && a.recentDownloads !== b.recentDownloads) return b.recentDownloads - a.recentDownloads;
  if (a.score !== b.score) return b.score - a.score;
  return b.createdAt - a.createdAt;
}

/** 0..1, half-way at RANKING_TUNING.historyHalf. */
export function historyScore(ownDownloads: number): number {
  const h = Math.max(0, ownDownloads);
  return h / (h + RANKING_TUNING.historyHalf);
}

/** 1 for a file uploaded now, 0.5 after one half-life, and so on. */
export function newnessScore(ageDays: number): number {
  return Math.pow(0.5, Math.max(0, ageDays) / RANKING_TUNING.newnessHalfLifeDays);
}

/** Smart search position (1-based) to 0..1. */
export function hybridRelevance(position: number): number {
  return 1 / (1 + (Math.max(1, position) - 1) / RANKING_TUNING.hybridDecay);
}

export function keywordRelevance(tier: number): number {
  const index = Math.min(KEYWORD_TIER_RELEVANCE.length, Math.max(1, Math.round(tier))) - 1;
  return KEYWORD_TIER_RELEVANCE[index];
}

export type RankSignals = {
  relevance: number;
  popularity: number;
  history: number;
  facility: number;
  newness: number;
};

export function rankScore(signals: RankSignals, weights: RankingWeights = DEFAULT_RANKING_WEIGHTS): number {
  return WEIGHT_KEYS.reduce((sum, key) => sum + weights[key] * signals[key], 0);
}

export type FacilityUse = {
  facilityId: string;
  /** Library searches this person ran with that facility filtered. */
  filters: number;
  downloads: number;
  uploads: number;
};

/** A filter says more about where someone works than one download. */
export const FACILITY_USE_WEIGHTS = Object.freeze({ filters: 3, downloads: 1, uploads: 1 });
/** At most this many facilities get an affinity boost. */
export const FACILITY_AFFINITY_TOP = 3;

export type FacilityAffinity = { facilityId: string; weight: number };

/**
 * The facilities this person works with most, strongest first, each scaled so the top one is 1.
 * Empty for someone new (no filters, downloads, or uploads yet). See withProfileFacility for the
 * profile facility an admin can set.
 */
export function facilityAffinity(uses: readonly FacilityUse[]): FacilityAffinity[] {
  const scores = new Map<string, number>();
  for (const use of uses) {
    if (!use.facilityId || use.facilityId === "null") continue;
    const score =
      FACILITY_USE_WEIGHTS.filters * Math.max(0, use.filters) +
      FACILITY_USE_WEIGHTS.downloads * Math.max(0, use.downloads) +
      FACILITY_USE_WEIGHTS.uploads * Math.max(0, use.uploads);
    if (score > 0) scores.set(use.facilityId, (scores.get(use.facilityId) ?? 0) + score);
  }
  const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, FACILITY_AFFINITY_TOP);
  const top = ranked[0]?.[1] ?? 0;
  if (top <= 0) return [];
  return ranked.map(([facilityId, score]) => ({ facilityId, weight: Math.round((score / top) * 1000) / 1000 }));
}

/**
 * A facility on the person's profile (set by an admin, decisions of Oct 25, 2026) comes first,
 * weighted 1: it is where they say they work. The facilities they work with most still count, after
 * it, at most PROFILE_OTHERS_WEIGHT each, so the profile facility always leads. With no profile
 * facility the most-used facilities decide, as before. At most FACILITY_AFFINITY_TOP in all.
 *
 * The weight this feeds is the existing facility weight: DEFAULT_RANKING_WEIGHTS.facility (0.05) in
 * the Library order, and DEFAULT_SUGGESTION_WEIGHTS.facility (0.08) in search suggestions.
 */
export const PROFILE_OTHERS_WEIGHT = 0.5;

export function withProfileFacility(profileFacilityId: string | null | undefined, used: readonly FacilityAffinity[]): FacilityAffinity[] {
  const profile = profileFacilityId?.trim().toLowerCase() || null;
  if (!profile) return [...used];
  const others = used
    .filter((entry) => entry.facilityId.toLowerCase() !== profile)
    .map((entry) => ({ facilityId: entry.facilityId, weight: Math.round(entry.weight * PROFILE_OTHERS_WEIGHT * 1000) / 1000 }));
  return [{ facilityId: profile, weight: 1 }, ...others].slice(0, FACILITY_AFFINITY_TOP);
}

/** A number safe to write into SQL text (weights and tuning come from code or a clamped setting). */
function lit(value: number): string {
  if (!Number.isFinite(value)) throw new Error("Ranking values must be finite numbers.");
  return String(Math.round(value * 1e6) / 1e6);
}

export type RankSqlInput = {
  weights: RankingWeights;
  /**
   * Browsing with no words: most popular over the last 30 days first (`primary`), the score only
   * breaks ties. False for any search with words (keyword or smart).
   */
  browse?: boolean;
  /**
   * SQL for this row's 0..1 relevance, or null when browsing (no words). Built by
   * keywordRelevanceSql / hybridRelevanceSql with the caller's own parameter numbers.
   */
  relevanceSql: string | null;
  /** Parameter holding this person's email (lowercase), or null for no personal history. */
  emailParam: number | null;
  /** Affinity facilities, strongest first: the parameter holding each id (uuid) and its 0..1 weight. */
  facilities: readonly { param: number; weight: number }[];
  /**
   * Parameter holding the moment the order is worked out for (timestamptz), or null for now().
   * Infinite scroll sends the first batch's moment with every later batch, so newness and the
   * download windows do not move between batches (lib/library-batches-rules.ts).
   */
  asOfParam?: number | null;
};

/** The browse order's first key: downloads in the last 30 days (from the rank_dl join). */
export const BROWSE_PRIMARY_SQL = "rank_dl.recent";

/**
 * One score per row (alias `a` for assets), as `joins` to add after `from asset_library.assets a`
 * and a `score` expression for ORDER BY. Mirrors rankScore and the *Score functions above. The
 * download log is read once for every file (one grouped join), not once per file or per signal.
 * When browsing, `primary` is the key to sort by before the score (compareBrowse).
 */
export function rankScoreSql(input: RankSqlInput): { joins: string; score: string; primary: string | null } {
  const w = input.weights;
  const t = RANKING_TUNING;
  const parts: string[] = [];
  const joins: string[] = [];
  const popularity = w.popularity > 0;
  const history = w.history > 0 && input.emailParam != null;
  const now = input.asOfParam != null ? `$${input.asOfParam}::timestamptz` : "now()";
  if (input.relevanceSql && w.relevance > 0) parts.push(`${lit(w.relevance)} * (${input.relevanceSql})`);
  if (popularity || history) {
    // Every file's downloads are counted in one pass over the download log (grouped by file and
    // joined in), not one lookup per matching file; files with none get 0. The counts are the
    // same as counting each file on its own, so the order is unchanged.
    const recentWhen = `de.created_at > ${now} - interval '${Math.round(t.popularityWindowDays)} days'`;
    const ownWhen = `lower(de.user_email) = $${input.emailParam}`;
    const counts = [
      popularity ? `count(*) filter (where ${recentWhen}) as recent` : "0 as recent",
      history ? `count(*) filter (where ${ownWhen}) as own` : "0 as own",
    ];
    const kept = [popularity ? recentWhen : null, history ? ownWhen : null].filter(Boolean);
    joins.push(`left join (
        select de.asset_id, ${counts.join(", ")}
          from asset_library.download_events de
         where (${kept.join(" or ")})${input.asOfParam != null ? ` and de.created_at <= ${now}` : ""}
         group by de.asset_id) rank_dl_counts on rank_dl_counts.asset_id = a.id
      cross join lateral (
        select coalesce(rank_dl_counts.recent, 0) as recent, coalesce(rank_dl_counts.own, 0) as own) rank_dl`);
  }
  if (popularity) {
    parts.push(`${lit(w.popularity)} * (rank_dl.recent::float8 / (rank_dl.recent + ${lit(t.popularityHalf)}))`);
  }
  if (history) {
    parts.push(`${lit(w.history)} * (rank_dl.own::float8 / (rank_dl.own + ${lit(t.historyHalf)}))`);
  }
  if (w.facility > 0 && input.facilities.length > 0) {
    // At most FACILITY_AFFINITY_TOP facilities, strongest first, so the first hit is the largest
    // weight. Each test is one primary-key lookup.
    const whens = [...input.facilities]
      .sort((x, y) => y.weight - x.weight)
      .map(
        (f) => `when exists (select 1 from asset_library.asset_facilities af
                    where af.asset_id = a.id and af.facility_id = $${f.param}::uuid) then ${lit(f.weight)}`,
      );
    parts.push(`${lit(w.facility)} * (case ${whens.join(" ")} else 0 end)`);
  }
  if (w.newness > 0) {
    parts.push(
      `${lit(w.newness)} * power(0.5, greatest(0, extract(epoch from (${now} - a.created_at)) / 86400.0) / ${lit(t.newnessHalfLifeDays)})`,
    );
  }
  // A bare 0 in ORDER BY would name a column position; a typed constant is an expression.
  return {
    joins: joins.join("\n      "),
    score: parts.length > 0 ? parts.join("\n        + ") : "0::float8",
    primary: input.browse && popularity ? BROWSE_PRIMARY_SQL : null,
  };
}

/**
 * Relevance for a keyword search of `q` (the trimmed words), in KEYWORD_TIER_RELEVANCE tiers.
 * Pushes the words onto `params` (lib/search-match-sql.ts builds the parts).
 */
export function keywordRelevanceSql(q: string, params: unknown[]): string {
  params.push(q);
  const t = `lower($${params.length})`;
  // Words are parameters only when a tier below uses them (two or more words).
  const words = searchWords(q).length >= 2 ? pushWords(q, params) : [];
  const [exact, tagContains, nameContains, other] = KEYWORD_TIER_RELEVANCE;
  const creatorType = creatorTypeSql(words);
  const allNameTag = allWordsNameTagSql(words);
  return `case
      when lower(a.filename) = ${t}
        or lower(regexp_replace(a.filename, '\\.[^.]+$', '')) = ${t}
        or exists (
          select 1 from asset_library.asset_descriptive_tags adt
            join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
           where adt.asset_id = a.id and lower(t.name) = ${t})${creatorType ? `
        or ${creatorType}` : ""}
        then ${lit(exact)}
      when exists (
          select 1 from asset_library.asset_descriptive_tags adt
            join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
           where adt.asset_id = a.id and position(${t} in lower(t.name)) > 0)
        then ${lit(tagContains)}
      when position(${t} in lower(a.filename)) > 0${allNameTag ? `
        or ${allNameTag}` : ""}
        or ${creatorMatchSql(t)}
        then ${lit(nameContains)}
      else ${lit(other)}
    end`;
}

/** Relevance for smart search: position in the fused list on parameter `matchParam` (uuid[]). */
export function hybridRelevanceSql(matchParam: number): string {
  return `1.0 / (1 + (coalesce(array_position($${matchParam}::uuid[], a.id), 1) - 1) / ${lit(RANKING_TUNING.hybridDecay)})`;
}
