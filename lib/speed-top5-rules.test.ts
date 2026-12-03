/**
 * The speed audit's top five (Nov 12, 2026), pure rules and source checks. Database checks:
 * lib/speed-top5-routes.test.ts.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { librarySearchKey, parseLibraryQuery } from "./library-query";
import { createSafetyRefresher, LIBRARY_SAFETY_INTERVAL_MS, LIBRARY_SAFETY_RETRY_MS } from "./library-safety-checks";
import { openableFileScope, reviewGroupScope, reviewNextOffset, screenWindowFrom, SCREEN_BATCH_SIZE } from "./screen-batches-rules";
import { canOpenFile } from "./mcp-vision-rules";
import { roleDefaults, type Access } from "./access-grant-rules";
import { groupReviewAssets, reviewBatchWhen, reviewFileCountLine, reviewGroupSubtitle, reviewSourceSummary } from "./review-groups";
import { mergeReviewExtras, reviewDecisionLeavesQueue } from "./review-batch-rules";
import { LIBRARY_BATCH_SIZE } from "./library-batches-rules";

const ROOT = path.join(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

// 1. Grid and List --------------------------------------------------------------------------

test("1: Grid and List are the same search, so switching draws the loaded files without a fetch", () => {
  const grid = parseLibraryQuery(new URLSearchParams("q=sunset&facility=a&view=grid"));
  const list = parseLibraryQuery(new URLSearchParams("q=sunset&facility=a&view=list"));
  assert.equal(librarySearchKey(grid), librarySearchKey(list));
  assert.notEqual(librarySearchKey(grid), librarySearchKey({ ...grid, q: "lobby" }), "the words still make a new search");
  const home = read("app/components/LibraryHome.tsx");
  assert.match(home, /const queryKey = librarySearchKey\(query\);\n\s*const requestKey = queryKey;/);
  // The fetch, the dimming (`busy`), and the scroll to the top hang off requestKey / queryKey only.
  assert.match(home, /\}, \[requestKey, queryKey\]\);/);
  assert.match(home, /const key = librarySearchKey\(queryRef\.current\);/, "a batch in flight survives a view switch");
  assert.match(home, /useState\(\(\) => \(start\.from === "fetch" \? "" : librarySearchKey\(start\.grid\.query\)\)\)/);
});

// 2. Library-wide safety checks -------------------------------------------------------------

test("2: the library-wide checks run at most once a minute, shared by callers, and never block a batch", async () => {
  let runs = 0;
  let release: () => void = () => {};
  const refresher = createSafetyRefresher(() => {
    runs += 1;
    return new Promise<void>((resolve) => {
      release = resolve;
    });
  });
  const first = refresher.refresh(1_000);
  const second = refresher.refresh(1_500);
  assert.equal(runs, 1, "a run in flight is shared");
  release();
  await Promise.all([first, second]);
  await refresher.refresh(1_000 + LIBRARY_SAFETY_INTERVAL_MS - 1);
  assert.equal(runs, 1, "not again within the minute");
  const later = refresher.refresh(1_000 + LIBRARY_SAFETY_INTERVAL_MS);
  assert.equal(runs, 2, "due again after a minute");
  release();
  await later;

  let failing = 0;
  const flaky = createSafetyRefresher(async () => {
    failing += 1;
    throw new Error("db down");
  });
  await flaky.refresh(0);
  await flaky.refresh(LIBRARY_SAFETY_RETRY_MS - 1);
  assert.equal(failing, 1);
  await flaky.refresh(LIBRARY_SAFETY_RETRY_MS);
  assert.equal(failing, 2, "a failed run is tried again sooner than a minute");

  const library = read("lib/library.ts");
  assert.doesNotMatch(library, /enforceAssetExpiry|enforceReleaseRestrictions/, "the Library never waits on the library-wide updates");
  assert.match(library, /void refreshLibrarySafetyChecks\(\);\n\s*return resolveLibrarySearch\(/);
  // Per-file checks stay where a file is opened, downloaded, or approved.
  assert.match(read("lib/staff-download.ts"), /enforceAssetExpiry\(\{ assetIds: \[id\] \}\), enforceReleaseRestrictions\(\{ assetIds: \[id\] \}\)/);
});

// 3. Flat select circle ---------------------------------------------------------------------

function cssBlock(css: string, selector: string): string {
  const start = css.indexOf(`${selector} {`);
  assert.ok(start >= 0, selector);
  return css.slice(start, css.indexOf("}", start));
}

test("3: the unselected select circle and the tile ⋯ button have no backdrop blur; the header keeps its glass", () => {
  const css = read("app/globals.css");
  const circle = cssBlock(css, ".tile-select");
  assert.doesNotMatch(circle, /backdrop-filter|blur\(/);
  assert.match(circle, /background: rgb\(255 255 255 \/ 0\.\d+\)/, "a flat translucent disc");
  const hover = css.slice(css.indexOf(".asset-tile:hover .tile-select,"), css.indexOf(".peer:checked + .tile-select {"));
  assert.doesNotMatch(hover, /backdrop-filter|blur\(/);
  assert.doesNotMatch(cssBlock(css, ".tile-menu-button"), /backdrop-filter|blur\(/);
  assert.match(cssBlock(css, ".site-header"), /backdrop-filter/, "the one header bar keeps its glass");
});

// 4. Filter counts --------------------------------------------------------------------------

test("4: filter counts are asked for beside the grid, with no extra wait, from one word match", () => {
  const facets = read("app/components/library/facetCounts.ts");
  assert.doesNotMatch(facets, /setTimeout/, "no 200 ms wait");
  const home = read("app/components/LibraryHome.tsx");
  assert.match(home, /useFacetCounts\(\s*query,\s*\/\/[^\n]*\n\s*!holdFacets && !waitingForFacets,/, "not after the grid is idle");
  const library = read("lib/library.ts");
  assert.match(library, /resolveLibrarySearches\(filters, query\.q \|\| undefined, broad\)/);
  assert.match(library, /keywordMatchedIds\(broad\)/);
  const smart = read("lib/smart-search.ts");
  assert.match(smart, /shared \? await refineCandidates\(filter, shared\) : await keywordCandidates\(filter, text, ocr\)/);
});

// 5. A screen at a time ---------------------------------------------------------------------

test("5: batches are the Library's 100, and a batch request's window is bounded", () => {
  assert.equal(SCREEN_BATCH_SIZE, LIBRARY_BATCH_SIZE);
  assert.equal(SCREEN_BATCH_SIZE, 100);
  assert.deepEqual(screenWindowFrom({}), { offset: 0, limit: 100 });
  assert.deepEqual(screenWindowFrom({ offset: "180", limit: "120" }), { offset: 180, limit: 120 });
  assert.deepEqual(screenWindowFrom({ offset: "-3", limit: "9999" }), { offset: 0, limit: 500 });
  assert.deepEqual(screenWindowFrom({ offset: "x", limit: "0" }), { offset: 0, limit: 100 });
});

test("5: a collection batch is cut by the same rule as opening the file (canOpenFile)", () => {
  const statuses = ["approved", "restricted", "pending", "rejected", "archived"];
  const people: Access[] = [];
  for (const role of ["guest", "viewer", "contributor", "approver", "admin"] as const) {
    const capabilities = roleDefaults(role);
    people.push({ role, capabilities });
    people.push({ role, capabilities: capabilities.filter((cap) => cap !== "review_queue") });
    people.push({ role, capabilities: capabilities.filter((cap) => cap !== "review_queue"), reviewFiles: ["asked"] });
  }
  for (const person of people) {
    const scope = openableFileScope(person);
    for (const status of statuses) {
      for (const id of ["asked", "other"]) {
        const listed = scope.statuses.includes(status) || ((status === "pending" || status === "rejected") && scope.reviewIds.includes(id));
        assert.equal(listed, canOpenFile(status, person, id), `${person.role} ${person.capabilities.join(",")} ${status} ${id}`);
      }
    }
  }
});

test("5: every Review group key reads only its own files (scope), and odd keys fall back to the queue", () => {
  const batchId = "11111111-2222-4333-8444-555555555555";
  const linkId = "66666666-7777-4888-9999-aaaaaaaaaaaa";
  const files = [
    { id: "1", uploaded_by: "Ada Lovelace <Ada@Autumnhc.net>", source: "manual", upload_link_id: null, upload_link_name: null, created_at: "2026-11-01T10:00:00Z", upload_batch_id: batchId },
    { id: "2", uploaded_by: "ada@autumnhc.net", source: "dropbox", upload_link_id: null, upload_link_name: null, created_at: "2026-11-01T10:00:00Z" },
    { id: "3", uploaded_by: null, source: "upload_link", upload_link_id: linkId, upload_link_name: "Fair", created_at: "2026-11-02T10:00:00Z" },
  ];
  const keys = [...groupReviewAssets(files, "upload"), ...groupReviewAssets(files, "person")].map((group) => group.key);
  assert.deepEqual(keys.sort(), [
    `batch:${batchId}`,
    `gap:ada@autumnhc.net|dropbox|:1`,
    `gap:unknown|upload_link|${linkId}:1`,
    `link:${linkId}`,
    "person:ada@autumnhc.net",
  ]);
  assert.deepEqual(reviewGroupScope(`batch:${batchId}`), { kind: "batch", batchId });
  assert.deepEqual(reviewGroupScope(`link:${linkId}`), { kind: "link", linkId });
  assert.deepEqual(reviewGroupScope("person:ada@autumnhc.net"), { kind: "person", uploader: "ada@autumnhc.net" });
  assert.deepEqual(reviewGroupScope("gap:ada@autumnhc.net|dropbox|:1"), { kind: "cluster", uploader: "ada@autumnhc.net", source: "dropbox", linkId: null });
  assert.deepEqual(reviewGroupScope(`gap:unknown|upload_link|${linkId}:12`), { kind: "cluster", uploader: "unknown", source: "upload_link", linkId });
  assert.equal(reviewGroupScope("batch:not-a-uuid"), null);
  assert.equal(reviewGroupScope("something"), null);
});

test("5: the Review subtitle counts the whole upload, the same words as before", () => {
  const assets = [
    { id: "1", status: "pending", source: "dropbox", created_at: "2026-11-01T10:00:00Z", uploaded_by: null, upload_link_id: null, upload_link_name: null },
    { id: "2", status: "rejected", source: "dropbox", created_at: "2026-11-01T12:00:00Z", uploaded_by: null, upload_link_id: null, upload_link_name: null },
    { id: "3", status: "pending", source: "dropbox", created_at: "2026-11-01T11:00:00Z", uploaded_by: null, upload_link_id: null, upload_link_name: null },
  ];
  const before = `${reviewSourceSummary(assets)} · ${reviewFileCountLine(assets)} · ${reviewBatchWhen(assets)}`;
  assert.equal(reviewGroupSubtitle({ sources: ["dropbox"], pending: 2, rejected: 1, latest: "2026-11-01T12:00:00Z" }), before);
});

test("5: Review rows leave at once; approved and restricted files move the next batch up", () => {
  assert.equal(reviewDecisionLeavesQueue("pending", "approve"), true);
  assert.equal(reviewDecisionLeavesQueue("rejected", "restrict"), true);
  assert.equal(reviewDecisionLeavesQueue("pending", "reject"), false, "a sent-back file stays in the queue");
  assert.equal(reviewNextOffset(100, 3), 97);
  assert.equal(reviewNextOffset(2, 5), 0);
  const merged = mergeReviewExtras({ aiNotes: { a: 1 }, memberships: { a: 1 } }, { aiNotes: { b: 2 }, privacyByAsset: { b: 3 } });
  assert.deepEqual(merged, { aiNotes: { a: 1, b: 2 }, memberships: { a: 1 }, privacyByAsset: { b: 3 } });

  const client = read("app/components/ReviewClient.tsx");
  const act = client.slice(client.indexOf("  async function act("), client.indexOf("  /** Saves a row's name"));
  assert.doesNotMatch(act, /router\.refresh\(\)/, "one decision does not fetch the queue again");
  assert.ok(act.indexOf("setActioned((s) => new Set(s).add(asset.id))") < act.indexOf("await decide("), "the row leaves before the answer");
  assert.match(act, /if \(!outcome\.ok\) \{\s*setActioned\(\(s\) => \{\s*const next = new Set\(s\);\s*next\.delete\(asset\.id\);/, "and comes back if refused");
  assert.match(act, /showToast\(\{ text: `\$\{asset\.filename\} was not changed: \$\{outcome\.reason\}`, tone: "danger" \}\)/);
  assert.match(client, /const every = await everyRow\(\)/, "Approve all loads the rest of the upload first");
});

test("5: the pages read a screen at a time; the public gallery never reads staff share links", () => {
  const gallery = read("app/c/[token]/page.tsx");
  assert.doesNotMatch(gallery, /getCollectionDetail|listShareLinks|\.share_links\b/);
  assert.match(gallery, /listCollectionFiles\(collection\.id, \{ kind: "gallery" \}, \{ offset: 0, limit: SCREEN_BATCH_SIZE \}\)/);
  const collection = read("app/(staff)/collections/[id]/page.tsx");
  assert.doesNotMatch(collection, /getCollectionDetail/);
  assert.match(collection, /listCollectionFiles\(collection\.id, \{ kind: "person", access: user \}/);
  const collections = read("lib/collections.ts");
  const list = collections.slice(collections.indexOf("async function listCollectionAssets("), collections.indexOf("async function countCollectionAssets("));
  assert.doesNotMatch(list, /asset_descriptive_tags/, "no tag lookup per file in the file query");
  assert.match(collections, /where adt\.asset_id = any\(\$1::uuid\[\]\)/, "tags for the batch in one query");
  const group = read("app/(staff)/review/ReviewGroupPage.tsx");
  assert.doesNotMatch(group, /loadReviewIntake/, "one upload never reads the whole queue");
  assert.match(group, /loadReviewGroupBatch\(\{ source, mode, key \}, \{ offset: 0, limit: SCREEN_BATCH_SIZE \}\)/);
  assert.match(read("lib/auth-rules.ts"), /\/\^\\\/api\\\/c\\\/\[\^\/\]\+\\\/files\$\//);
});

test("the Review queue indexes are additive and safe to run twice", () => {
  const sql = read("supabase/migrations/20261112120000_review_queue_indexes.sql");
  assert.match(sql, /create index if not exists assets_pending_idx\s+on asset_library\.assets \(id\)\s+where status = 'pending';/);
  assert.match(sql, /create index if not exists assets_review_queue_updated_idx\s+on asset_library\.assets \(updated_at desc, id desc\)\s+where status in \('pending', 'rejected'\);/);
  assert.doesNotMatch(sql.replace(/^--.*$/gm, ""), /\b(update|delete|insert|drop|alter)\b/i, "no row changes");
});
