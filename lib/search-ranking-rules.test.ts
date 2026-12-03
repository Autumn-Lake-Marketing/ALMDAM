import assert from "node:assert/strict";
import test from "node:test";
import {
  BROWSE_PRIMARY_SQL,
  DEFAULT_RANKING_WEIGHTS,
  KEYWORD_TIER_RELEVANCE,
  RANKING_TUNING,
  compareBrowse,
  facilityAffinity,
  historyScore,
  hybridRelevance,
  keywordRelevance,
  newnessScore,
  parseRankingWeights,
  popularityScore,
  rankScore,
  rankScoreSql,
} from "./search-ranking-rules";

const W = DEFAULT_RANKING_WEIGHTS;
const none = { relevance: 0, popularity: 0, history: 0, facility: 0, newness: 0 };

test("S8 defaults: relevance dominates, then popularity, then newness, then history and facility", () => {
  assert.deepEqual({ ...W }, { relevance: 1, popularity: 0.12, history: 0.05, facility: 0.05, newness: 0.08 });
  assert.ok(W.relevance > W.popularity && W.popularity > W.newness && W.newness > W.history);
  // The smallest gap between keyword tiers is larger than what popularity plus history and
  // facility usually add, so a better match stays ahead of a popular weaker one.
  const gaps = KEYWORD_TIER_RELEVANCE.slice(1).map((value, index) => KEYWORD_TIER_RELEVANCE[index] - value);
  assert.ok(Math.min(...gaps) * W.relevance > W.popularity * 0.8 + W.history * 0.5 + W.facility);
});

test("S8: a better match beats a more popular one; equal matches go to the more popular", () => {
  const exactQuiet = rankScore({ ...none, relevance: keywordRelevance(1), popularity: popularityScore(0) });
  const nameBusy = rankScore({ ...none, relevance: keywordRelevance(3), popularity: popularityScore(200) });
  assert.ok(exactQuiet > nameBusy);
  const quiet = rankScore({ ...none, relevance: keywordRelevance(2), popularity: popularityScore(1) });
  const busy = rankScore({ ...none, relevance: keywordRelevance(2), popularity: popularityScore(12) });
  assert.ok(busy > quiet);
});

test("popularity counts downloads in the last 30 days only", () => {
  assert.equal(RANKING_TUNING.popularityWindowDays, 30);
  const sql = rankScoreSql({ weights: W, relevanceSql: null, emailParam: null, facilities: [], browse: true });
  assert.match(sql.joins, /interval '30 days'/);
  assert.doesNotMatch(sql.joins + sql.score, /90 days|view_count/, "no 90-day window and no lifetime view counter");
});

test("browsing (no words): most popular over 30 days first; newness only breaks ties", () => {
  const score = (days: number) => rankScore({ ...none, newness: newnessScore(days) });
  const rows = [
    { name: "new, never downloaded", recentDownloads: 0, score: score(0), createdAt: 10 },
    { name: "old, 2 recent downloads", recentDownloads: 2, score: score(400), createdAt: 1 },
    { name: "old, 9 recent downloads", recentDownloads: 9, score: score(500), createdAt: 0 },
    { name: "two months, never downloaded", recentDownloads: 0, score: score(60), createdAt: 5 },
    { name: "old, 2 recent downloads, newer", recentDownloads: 2, score: score(100), createdAt: 3 },
  ];
  const order = [...rows].sort((a, b) => compareBrowse(a, b)).map((row) => row.name);
  assert.deepEqual(order, [
    "old, 9 recent downloads",
    "old, 2 recent downloads, newer",
    "old, 2 recent downloads",
    "new, never downloaded",
    "two months, never downloaded",
  ]);
  assert.equal(newnessScore(RANKING_TUNING.newnessHalfLifeDays), 0.5);
  assert.equal(newnessScore(-3), 1, "a clock skew never boosts above new");
  // An admin who turns popularity off gets the plain score (newest first when everything else is off).
  const flat = [...rows].sort((a, b) => compareBrowse(a, b, { ...W, popularity: 0 })).map((row) => row.name);
  assert.equal(flat[0], "new, never downloaded");
});

test("browse SQL sorts by recent downloads first; searches with words do not", () => {
  const browse = rankScoreSql({ weights: W, relevanceSql: null, emailParam: null, facilities: [], browse: true });
  assert.equal(browse.primary, BROWSE_PRIMARY_SQL);
  const words = rankScoreSql({ weights: W, relevanceSql: "1", emailParam: null, facilities: [] });
  assert.equal(words.primary, null);
  const popularityOff = rankScoreSql({ weights: { ...W, popularity: 0 }, relevanceSql: null, emailParam: null, facilities: [], browse: true });
  assert.equal(popularityOff.primary, null, "the admin override that turns popularity off also turns the browse key off");
});

test("S8: signals are 0..1 and saturate", () => {
  assert.equal(popularityScore(0), 0);
  assert.equal(popularityScore(RANKING_TUNING.popularityHalf), 0.5);
  assert.ok(popularityScore(1e9) < 1);
  assert.equal(historyScore(RANKING_TUNING.historyHalf), 0.5);
  assert.equal(hybridRelevance(1), 1);
  assert.ok(hybridRelevance(2) < 1 && hybridRelevance(2) > hybridRelevance(10));
  assert.equal(keywordRelevance(99), KEYWORD_TIER_RELEVANCE[KEYWORD_TIER_RELEVANCE.length - 1]);
});

test("S8: the admin override is clamped and partial", () => {
  assert.deepEqual(parseRankingWeights(null), { ...W });
  assert.deepEqual(parseRankingWeights("not json"), { ...W });
  assert.deepEqual(parseRankingWeights('{"popularity":0.3,"bogus":5}'), { ...W, popularity: 0.3 });
  assert.deepEqual(parseRankingWeights(JSON.stringify('{"newness":-1,"relevance":99}')), { ...W, newness: 0, relevance: 10 });
  assert.deepEqual(parseRankingWeights({ history: "0.4" }), { ...W });
});

test("facility affinity: filters count most, top facility is 1, at most three, new people get none", () => {
  assert.deepEqual(facilityAffinity([]), []);
  const out = facilityAffinity([
    { facilityId: "a", filters: 2, downloads: 0, uploads: 0 },
    { facilityId: "b", filters: 0, downloads: 3, uploads: 0 },
    { facilityId: "c", filters: 0, downloads: 1, uploads: 1 },
    { facilityId: "d", filters: 0, downloads: 1, uploads: 0 },
    { facilityId: "null", filters: 9, downloads: 9, uploads: 9 },
  ]);
  assert.deepEqual(out, [
    { facilityId: "a", weight: 1 },
    { facilityId: "b", weight: 0.5 },
    { facilityId: "c", weight: 0.333 },
  ]);
});

test("S8 SQL: only the signals that apply, downloads counted once, numbers written in", () => {
  const browse = rankScoreSql({ weights: W, relevanceSql: null, emailParam: null, facilities: [] });
  assert.doesNotMatch(browse.score, /relevance|\$\d/);
  assert.equal(browse.joins.match(/download_events/g)?.length, 1);
  assert.match(browse.joins, /0 as own/);
  assert.match(browse.score, /power\(0\.5/);
  const personal = rankScoreSql({
    weights: W,
    relevanceSql: "1",
    emailParam: 4,
    facilities: [
      { param: 6, weight: 0.5 },
      { param: 5, weight: 1 },
    ],
  });
  assert.match(personal.joins, /lower\(de\.user_email\) = \$4/);
  assert.match(personal.score, /facility_id = \$5::uuid\) then 1 when exists[\s\S]*facility_id = \$6::uuid\) then 0\.5 else 0 end/, "strongest facility tested first");
  assert.equal(personal.joins.match(/download_events/g)?.length, 1, "one download count for popularity and history");
  assert.match(personal.score, /^1 \* \(1\)/);
  const off = rankScoreSql({ weights: { relevance: 0, popularity: 0, history: 0, facility: 0, newness: 0 }, relevanceSql: "1", emailParam: 1, facilities: [] });
  assert.equal(off.score, "0::float8", "never a bare 0, which ORDER BY would read as a column position");
  assert.equal(off.joins, "");
});
