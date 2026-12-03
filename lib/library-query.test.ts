import assert from "node:assert/strict";
import test from "node:test";
import {
  CLEARED_LIBRARY_FILTERS,
  DEFAULT_LIBRARY_QUERY,
  describeSearchFilters,
  hasLibraryFilters,
  libraryHref,
  libraryItemHref,
  libraryItemHrefWithReturn,
  libraryQueryString,
  librarySearchKey,
  parseLibraryQuery,
  patchLibraryQuery,
  safeLibraryReturnHref,
  shouldLogLibrarySearch,
} from "./library-query";

test("parse empty / default query", () => {
  assert.deepEqual(parseLibraryQuery(new URLSearchParams()), DEFAULT_LIBRARY_QUERY);
  assert.deepEqual(parseLibraryQuery({}), DEFAULT_LIBRARY_QUERY);
  assert.equal(libraryQueryString(DEFAULT_LIBRARY_QUERY), "");
  assert.equal(libraryHref(DEFAULT_LIBRARY_QUERY), "/");
});

test("round-trip search, type, restricted, view, facilities, creators", () => {
  const qs = new URLSearchParams(
    "q=logo&type=image&restricted=1&usable=1&view=list&facility=aaa&facility=bbb&creator=Sam%40Example.com&creator=studio%20north",
  );
  const query = parseLibraryQuery(qs);
  assert.deepEqual(query, {
    q: "logo",
    type: "image",
    facilityIds: ["aaa", "bbb"],
    creatorKeys: ["sam@example.com", "studio north"],
    includeRestricted: true,
    // "Only files I can fully use" (batch 10-28, item 3).
    usableOnly: true,
    view: "list",
    page: 1,
  });
  assert.deepEqual(parseLibraryQuery(new URLSearchParams(libraryQueryString(query))), query);
  assert.equal(libraryHref(query), `/?${libraryQueryString(query)}`);
});

test("old sort and source links are read as if those were absent (S8, F4)", () => {
  const query = parseLibraryQuery(new URLSearchParams("q=fall&sort=popular&source=upload_link"));
  assert.deepEqual(query, { ...DEFAULT_LIBRARY_QUERY, q: "fall" });
  assert.equal(libraryQueryString(query), "q=fall");
  assert.equal("sort" in query, false);
  assert.equal("source" in query, false);
});

test("Creator keys are trimmed, lowercased, de-duplicated, and capped", () => {
  const many = new URLSearchParams();
  for (let i = 0; i < 30; i += 1) many.append("creator", `Person ${i}`);
  many.append("creator", "  ");
  assert.equal(parseLibraryQuery(many).creatorKeys.length, 20);
  assert.deepEqual(parseLibraryQuery(new URLSearchParams("creator=A&creator=a&creator=%20a%20")).creatorKeys, ["a"]);
  assert.deepEqual(parseLibraryQuery(new URLSearchParams(`creator=${"x".repeat(300)}`)).creatorKeys, []);
});

test("Clear filters keeps the words and clears every filter (F6)", () => {
  const query = parseLibraryQuery(new URLSearchParams("q=fall&type=video&facility=a&creator=b&restricted=1&view=list"));
  assert.equal(hasLibraryFilters(query), true);
  const cleared = patchLibraryQuery(query, CLEARED_LIBRARY_FILTERS);
  assert.equal(hasLibraryFilters(cleared), false);
  assert.equal(cleared.q, "fall");
  assert.equal(cleared.view, "list");
  assert.equal(libraryQueryString(cleared), "q=fall&view=list");
});

test("Core pill and unknown type", () => {
  assert.equal(parseLibraryQuery(new URLSearchParams("type=core")).type, "core");
  assert.equal(parseLibraryQuery(new URLSearchParams("type=audio")).type, null);
  assert.equal(parseLibraryQuery({ q: "  Wordmark  ", type: "document" }).q, "Wordmark");
});

test("patch then href keeps chrome-shareable URL", () => {
  const next = patchLibraryQuery(DEFAULT_LIBRARY_QUERY, { q: "nella", type: "core" });
  assert.equal(libraryHref(next), "/?q=nella&type=core");
});

test("page is omitted at 1, capped, and resets when filters change", () => {
  const paged = parseLibraryQuery(new URLSearchParams("page=3&q=logo"));
  assert.equal(paged.page, 3);
  assert.equal(libraryQueryString(paged), "q=logo&page=3");
  assert.equal(parseLibraryQuery(new URLSearchParams("page=0")).page, 1);
  assert.equal(parseLibraryQuery(new URLSearchParams("page=9000")).page, 500);
  const reset = patchLibraryQuery(paged, { type: "image" });
  assert.equal(reset.page, 1);
  assert.equal(patchLibraryQuery(paged, { page: 4 }).page, 4);
  assert.equal(libraryQueryString(DEFAULT_LIBRARY_QUERY), "");
});

test("Core kit members link to download studio", () => {
  assert.equal(libraryItemHref({ id: "asset-1" }), "/assets/asset-1");
  assert.equal(libraryItemHref({ id: "asset-1", core_kit_id: null }), "/assets/asset-1");
  assert.equal(libraryItemHref({ id: "asset-1", core_kit_id: "kit-9" }), "/branding/kit-9");
});

test("search key drops page and view, and logging skips a bare library", () => {
  const query = parseLibraryQuery(new URLSearchParams("q=fall&type=image&view=list&page=2&sort=popular"));
  assert.equal(librarySearchKey(query), "q=fall&type=image");
  assert.equal(shouldLogLibrarySearch(query), false);
  assert.equal(shouldLogLibrarySearch({ ...query, page: 1 }), true);
  assert.equal(shouldLogLibrarySearch(DEFAULT_LIBRARY_QUERY), false);
  assert.equal(shouldLogLibrarySearch({ ...DEFAULT_LIBRARY_QUERY, includeRestricted: true }), true);
  assert.equal(shouldLogLibrarySearch({ ...DEFAULT_LIBRARY_QUERY, usableOnly: true }), true);
});

test("asset return href keeps the library query and rejects other paths", () => {
  assert.equal(safeLibraryReturnHref("q=fall&type=image&page=2"), "/?q=fall&type=image&page=2");
  assert.equal(safeLibraryReturnHref("/settings"), "/");
  assert.equal(safeLibraryReturnHref("https://evil.example/"), "/");
  assert.equal(libraryItemHrefWithReturn({ id: "asset-1" }, "q=fall&page=2"), "/assets/asset-1?from=q%3Dfall%26page%3D2");
});

test("saved search chips describe filters without a query", () => {
  assert.deepEqual(
    describeSearchFilters({ type: "image", facilityIds: ["a", "b"], creatorKeys: ["c"], includeRestricted: true }),
    ["Images", "2 facilities", "1 creator", "Restricted"],
  );
});
