/**
 * Pure rules for the rest of the speed audit, part A (Nov 12, 2026). Database and route checks:
 * lib/speed-rest-a-routes.test.ts.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { containsSql } from "./search-match-sql";
import { libraryBatchQuery, nextBatchWindow, parseKnownTotal } from "./library-batches-rules";
import { activityRangeLabel, activityTotal } from "./activity-labels";
import { analyticsSectionsFor, ANALYTICS_SECTIONS } from "./analytics-rules";
import { warmUrlsFor, WARM_TRANSFORMS } from "./media-warm-rules";

const source = (path: string) => readFileSync(path, "utf8");

test("2: a contains test is a LIKE with the words' own %, _, and backslashes escaped", () => {
  assert.equal(
    containsSql("lower(a.filename)", "lower($1)"),
    "lower(a.filename) like ('%' || replace(replace(replace(lower($1), '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%')",
  );
  // Matching (not ranking) is the only place it is used: the ranking tiers keep their own SQL.
  assert.doesNotMatch(source("lib/search-match-sql.ts"), /position\(\$\{/);
  const migration = source("supabase/migrations/20261113120000_search_trigram_indexes.sql");
  assert.match(migration, /create extension if not exists pg_trgm with schema extensions/);
  for (const index of ["assets_filename_trgm_idx", "descriptive_tags_name_trgm_idx", "ai_tags_name_trgm_idx", "facilities_name_trgm_idx"]) {
    assert.match(migration, new RegExp(`create index if not exists ${index}`));
  }
  assert.doesNotMatch(migration, /\b(update|delete|drop|alter)\b/i);
});

test("3: later batches send the first total back; the first batch never does", () => {
  const window = nextBatchWindow(100, "2026-11-12T10:00:00.000Z", 209);
  assert.deepEqual(window, { offset: 80, limit: 120, asOf: "2026-11-12T10:00:00.000Z", knownTotal: 209 });
  assert.equal(new URLSearchParams(libraryBatchQuery("q=sun", window)).get("total"), "209");
  assert.equal(new URLSearchParams(libraryBatchQuery("q=sun&total=5", { offset: 0, limit: 100, knownTotal: 209 })).get("total"), null);
  assert.equal(parseKnownTotal("209", 80), 209);
  assert.equal(parseKnownTotal("209", 0), null);
  assert.equal(parseKnownTotal("-1", 80), null);
  assert.equal(parseKnownTotal("2e3", 80), null);
  assert.equal(parseKnownTotal(null, 80), null);
  assert.equal(parseKnownTotal("1234567890", 80), null);
  assert.match(source("app/components/LibraryHome.tsx"), /nextBatchWindow\(base, asOfRef\.current, totalRef\.current\)/);
});

test("3: downloads are counted in one grouped join, not one lookup per file", () => {
  const rules = source("lib/search-ranking-rules.ts");
  assert.doesNotMatch(rules, /left join lateral \(\s*select \$\{counts/);
  assert.match(rules, /group by de\.asset_id\) rank_dl_counts/);
});

test("9: the Requests badge is remembered briefly and the bell uses the header's Review count", () => {
  assert.match(source("lib/asset-requests.ts"), /NEW_REQUESTS_TTL_MS = 5_000/);
  assert.match(source("app/api/notifications/route.ts"), /countAssetsAwaitingReview/);
  assert.match(source("app/(staff)/notifications/page.tsx"), /countAssetsAwaitingReview/);
  assert.doesNotMatch(source("lib/asset-expiry.ts"), /countPendingReview/);
});

test("10: Activity's total is exact on the last page and unknown while there is more", () => {
  assert.equal(activityTotal({ offset: 100, shown: 30, hasMore: false }), 130);
  assert.equal(activityTotal({ offset: 0, shown: 50, hasMore: true }), null);
  assert.equal(activityRangeLabel({ offset: 50, shown: 50, total: null }), "Showing 51–100 · more on the next page");
  assert.equal(activityRangeLabel({ offset: 100, shown: 30, total: 130 }), "Showing 101–130 of 130");
  assert.equal(activityRangeLabel({ offset: 0, shown: 0, total: 0 }), "Showing 0–0 of 0");
});

test("10: Analytics builds the headline, the chart, and the open tab only", () => {
  assert.deepEqual([...analyticsSectionsFor("people")].sort(), ["headline", "people", "series"]);
  assert.deepEqual([...analyticsSectionsFor(null)].sort(), [...ANALYTICS_SECTIONS].sort());
  assert.match(source("app/(staff)/analytics/page.tsx"), /loadAnalytics\(query, \{ tab \}\)/);
});

test("13: the grid and file-page sizes are warmed, the same URLs the pages build; videos never", () => {
  const url = "https://res.cloudinary.com/demo/image/upload/r2/abc.jpg";
  const urls = warmUrlsFor({ cloudinaryUrl: url, mime: "image/jpeg" });
  assert.equal(urls.length, WARM_TRANSFORMS.length);
  assert.deepEqual(urls, [
    "https://res.cloudinary.com/demo/image/upload/t_almdam_grid/r2/abc.jpg",
    "https://res.cloudinary.com/demo/image/upload/t_almdam_detail/r2/abc.jpg",
  ]);
  assert.equal(warmUrlsFor({ cloudinaryUrl: url.replace(".jpg", ".pdf"), mime: "application/pdf", filename: "a.pdf" }).length, 2);
  assert.deepEqual(warmUrlsFor({ cloudinaryUrl: url, mime: "video/mp4" }), []);
  assert.deepEqual(warmUrlsFor({ cloudinaryUrl: "", mime: "image/jpeg" }), []);
  assert.match(source("lib/ai-tags.ts"), /warmEngineSizes/);
});
