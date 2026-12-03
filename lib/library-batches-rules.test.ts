/**
 * Infinite scroll in the Library (Nov 10, 2026): the pure batching rules, the start rule for Back,
 * and source checks that the grid has no pages any more. The same rules through the real route and
 * page, on a database: lib/library-infinite-scroll-routes.test.ts.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  LIBRARY_BATCH_SIZE,
  LIBRARY_PREFETCH_MARGIN,
  LIBRARY_RESTORE_MAX,
  batchHasMore,
  libraryBatchQuery,
  libraryWindowFrom,
  LIBRARY_BATCH_OVERLAP,
  mergeLibraryBatch,
  nextBatchOffset,
  nextBatchWindow,
  parseAsOf,
  pageOfWindow,
  restoreLimit,
  selectAllLabel,
  shouldLoadNextBatch,
  showsEndOfList,
  uniqueById,
} from "./library-batches-rules";
import { libraryStartFrom } from "./library-history-rules";
import { libraryQueryString, parseLibraryQuery, patchLibraryQuery } from "./library-query";

const ids = (n: number, from = 0) => Array.from({ length: n }, (_, i) => ({ id: `a${from + i}` }));

test("batches are 100 files, asked for about two screens ahead", () => {
  assert.equal(LIBRARY_BATCH_SIZE, 100);
  assert.ok(LIBRARY_BATCH_SIZE >= 100, "the owner: at least 100 at a time");
  const bottom = Number(/0px 0px (\d+)px 0px/.exec(LIBRARY_PREFETCH_MARGIN)?.[1]);
  assert.ok(bottom >= 1000 && bottom <= 2400, "one to two screens below the grid");
});

test("the API window: offset and limit, else page (backward compatible), with bad values ignored", () => {
  assert.deepEqual(libraryWindowFrom({}, 1), { offset: 0, limit: 100 });
  assert.deepEqual(libraryWindowFrom({ offset: "200", limit: "100" }, 1), { offset: 200, limit: 100 });
  assert.deepEqual(libraryWindowFrom({ offset: "0", limit: "40" }, 3), { offset: 0, limit: 40 }, "offset wins over page");
  assert.deepEqual(libraryWindowFrom({}, 3), { offset: 200, limit: 100 }, "page 3 is offset 200");
  assert.deepEqual(libraryWindowFrom({}, 2, 48), { offset: 48, limit: 48 }, "AI apps' 48 a page");
  assert.deepEqual(libraryWindowFrom({ limit: "100000" }, 1), { offset: 0, limit: LIBRARY_RESTORE_MAX });
  assert.deepEqual(libraryWindowFrom({ limit: "0" }, 1), { offset: 0, limit: 100 });
  assert.deepEqual(libraryWindowFrom({ offset: "-5", limit: "abc" }, 1), { offset: 0, limit: 100 });
  assert.deepEqual(libraryWindowFrom({ offset: "1e3" }, 2), { offset: 100, limit: 100 }, "not a whole number: page decides");
  assert.equal(pageOfWindow({ offset: 200, limit: 100 }), 3);
  assert.equal(pageOfWindow({ offset: 0, limit: 300 }), 1);
});

test("batch query strings carry the search and the window, never a page", () => {
  const search = libraryQueryString(parseLibraryQuery(new URLSearchParams("q=garden&facility=f1&page=4")));
  const first = new URLSearchParams(libraryBatchQuery(search, { offset: 0, limit: 100 }));
  assert.equal(first.get("q"), "garden");
  assert.equal(first.get("facility"), "f1");
  assert.equal(first.get("page"), null);
  assert.equal(first.get("offset"), null, "offset 0 is left out");
  assert.equal(first.get("limit"), "100");
  const next = new URLSearchParams(libraryBatchQuery(`${search}&offset=9`, { offset: 100, limit: 100 }));
  assert.deepEqual(next.getAll("offset"), ["100"]);
});

test("merging a batch drops files already shown and keeps the order", () => {
  const first = ids(100);
  const second = [...ids(3, 98), ...ids(97, 101)]; // a98, a99 moved down; a100 moved up meanwhile
  const merged = mergeLibraryBatch(first, second);
  assert.equal(merged.added, 98);
  assert.equal(merged.items.length, 198);
  assert.equal(new Set(merged.items.map((item) => item.id)).size, merged.items.length, "no duplicates");
  assert.deepEqual(merged.items.slice(0, 100), first, "files already shown stay where they are");
  assert.equal(merged.items[100].id, "a100");
  // A duplicate inside one batch is dropped too.
  assert.deepEqual(uniqueById([{ id: "x" }, { id: "y" }, { id: "x" }]).map((item) => item.id), ["x", "y"]);
  // The newer copy of a file replaces its data in place.
  const updated = mergeLibraryBatch([{ id: "x", v: 1 }], [{ id: "x", v: 2 }]);
  assert.deepEqual(updated.items, [{ id: "x", v: 2 }]);
  assert.equal(updated.added, 0);
});

test("each later batch starts a little early, ranked as of the first batch", () => {
  assert.deepEqual(nextBatchWindow(0), { offset: 0, limit: 100 });
  assert.deepEqual(nextBatchWindow(100, "2026-11-10T12:00:00.000Z"), {
    offset: 100 - LIBRARY_BATCH_OVERLAP,
    limit: 100 + LIBRARY_BATCH_OVERLAP,
    asOf: "2026-11-10T12:00:00.000Z",
  });
  assert.deepEqual(nextBatchWindow(5), { offset: 0, limit: 105 });
  const qs = new URLSearchParams(libraryBatchQuery("q=a&as_of=old", nextBatchWindow(200, "2026-11-10T12:00:00.000Z")));
  assert.deepEqual(qs.getAll("as_of"), ["2026-11-10T12:00:00.000Z"]);
  const now = Date.parse("2026-11-10T12:00:00Z");
  assert.equal(parseAsOf("2026-11-10T11:30:00Z", now), "2026-11-10T11:30:00.000Z");
  assert.equal(parseAsOf("2026-11-10T12:30:00Z", now), null, "not in the future");
  assert.equal(parseAsOf("2026-11-08T12:00:00Z", now), null, "not older than a day");
  assert.equal(parseAsOf("yesterday-ish", now), null);
  assert.equal(parseAsOf(null, now), null);
});

/** Loads every batch of `order` the way LibraryHome does, calling `between` before each later batch. */
function scrollAll(order: { id: string }[], between: (offset: number) => void) {
  let next = 0;
  let shown: { id: string }[] = [];
  let requests = 0;
  let duplicates = 0;
  for (;;) {
    const window = nextBatchWindow(next);
    const sent = order.slice(window.offset, window.offset + window.limit);
    requests += 1;
    const merged = mergeLibraryBatch(shown, sent);
    duplicates += sent.length - merged.added;
    shown = merged.items;
    const more = batchHasMore(window.offset + sent.length < order.length, sent.length);
    next = Math.max(next, nextBatchOffset(window.offset, sent.length));
    if (!more) break;
    between(next);
  }
  return { shown, requests, duplicates };
}

test("no file is shown twice or skipped when the order shifts between batches", () => {
  const sorted = (items: { id: string }[]) => items.map((item) => item.id).sort();
  // Stable order: three batches for 209 files, only the overlap repeated (and merged away).
  const stable = scrollAll(ids(209), () => {});
  assert.equal(stable.requests, 3);
  assert.equal(stable.shown.length, 209);
  assert.deepEqual(sorted(stable.shown), sorted(ids(209)));
  // The first file not shown yet moves up past the edge (someone downloaded it meanwhile).
  const order = ids(209);
  const up = scrollAll(order, (next) => {
    [order[next - 1], order[next]] = [order[next], order[next - 1]];
  });
  assert.equal(new Set(up.shown.map((item) => item.id)).size, up.shown.length, "nothing twice");
  assert.deepEqual(sorted(up.shown), sorted(ids(209)), "nothing skipped");
  // A file already shown leaves the Library (archived meanwhile): everything shifts up one.
  const shrinking = ids(209);
  const gone = scrollAll(shrinking, () => {
    shrinking.splice(10, 1);
  });
  const left = new Set(gone.shown.map((item) => item.id));
  for (const item of shrinking) assert.ok(left.has(item.id), `${item.id} not skipped`);
  assert.equal(batchHasMore(true, 0), false, "an empty batch never asks again");
});

test("the sentinel asks only while there is more, nothing is loading or failed, and no new search is on its way", () => {
  const base = { hasMore: true, loading: false, failed: false, busy: false };
  assert.equal(shouldLoadNextBatch(base), true);
  assert.equal(shouldLoadNextBatch({ ...base, hasMore: false }), false);
  assert.equal(shouldLoadNextBatch({ ...base, loading: true }), false);
  assert.equal(shouldLoadNextBatch({ ...base, failed: true }), false, "a failed batch waits for Retry");
  assert.equal(shouldLoadNextBatch({ ...base, busy: true }), false);
});

test("Back restores what was loaded in one request, capped", () => {
  assert.equal(restoreLimit(0), 100);
  assert.equal(restoreLimit(100), 100);
  assert.equal(restoreLimit(300), 300);
  assert.equal(restoreLimit(9000), LIBRARY_RESTORE_MAX);
  assert.equal(restoreLimit(Number.NaN), 100);
});

test("end of list and Select all say what they mean", () => {
  assert.equal(showsEndOfList({ loaded: 80, hasMore: false }), false, "one batch: nothing to say");
  assert.equal(showsEndOfList({ loaded: 209, hasMore: false }), true);
  assert.equal(showsEndOfList({ loaded: 200, hasMore: true }), false);
  assert.equal(selectAllLabel(100, 209), "Select all 100 loaded");
  assert.equal(selectAllLabel(209, 209), "Select all 209");
  assert.equal(selectAllLabel(1, 1), "Select all");
});

test("a new search or filter starts again from the first batch", () => {
  const scrolled = parseLibraryQuery(new URLSearchParams("q=garden&page=3"));
  for (const patch of [{ q: "lobby" }, { type: "image" as const }, { facilityIds: ["f2"] }, { includeRestricted: true }]) {
    assert.equal(patchLibraryQuery(scrolled, patch).page, 1);
  }
});

test("Back from a file keeps every batch loaded for the same search", () => {
  const base = { propsKey: "q=a", urlKey: "q=a", snapshotKey: "q=a", provisional: false };
  assert.equal(libraryStartFrom({ ...base, propsLoaded: 100, snapshotLoaded: 300 }), "snapshot");
  assert.equal(libraryStartFrom({ ...base, propsLoaded: 100, snapshotLoaded: 100 }), "props");
  assert.equal(libraryStartFrom({ ...base, snapshotKey: "q=b", propsLoaded: 100, snapshotLoaded: 300 }), "props", "another search's grid");
  assert.equal(libraryStartFrom({ ...base, provisional: true, propsLoaded: 100, snapshotLoaded: 300 }), "props");
  assert.equal(libraryStartFrom({ ...base, urlKey: null, propsLoaded: 100, snapshotLoaded: 300 }), "props", "on the server");
  // Unchanged: the address bar's search wins over an older render.
  assert.equal(libraryStartFrom({ propsKey: "", urlKey: "q=a", snapshotKey: "q=a", provisional: false }), "snapshot");
  assert.equal(libraryStartFrom({ propsKey: "", urlKey: "q=a", snapshotKey: null, provisional: false }), "fetch");
});

const read = (rel: string) => readFileSync(join(process.cwd(), rel), "utf8");

test("the Library grid and list have no pages: a sentinel loads the next batch, with Retry and an end line", () => {
  const home = read("app/components/LibraryHome.tsx");
  assert.doesNotMatch(home, /aria-label="Pages"/);
  assert.doesNotMatch(home, />\s*Previous\s*</);
  assert.doesNotMatch(home, /page: query\.page \+ 1/);
  assert.match(home, /new IntersectionObserver\(/);
  assert.match(home, /rootMargin: LIBRARY_PREFETCH_MARGIN/);
  assert.match(home, /mergeLibraryBatch\(/);
  assert.match(home, /Retry/);
  assert.match(home, /That&apos;s everything/);
  assert.match(home, /selectAllLabel\(/);
  assert.match(home, /saveLibraryLoaded\(/, "the loaded count is saved with the scroll position");
  // The selected wash (#145) is unchanged.
  assert.match(home, /className="select-wash"/);
  // Thumbnails still load lazily past the first row.
  assert.match(read("app/components/AssetPreview.tsx"), /loading=\{priority \? "eager" : "lazy"\}/);
});

test("later batches carry the fields cards draw badges from", () => {
  const route = read("app/api/library/route.ts");
  for (const field of ["restriction_reason", "expires_at", "expired_at", "smart_match", "media"]) {
    assert.match(route, new RegExp(`${field}:`), field);
  }
  assert.match(route, /offset === 0 && shouldLogLibrarySearch/, "only the first batch is recorded as a search");
});
