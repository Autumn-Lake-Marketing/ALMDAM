/**
 * Batch of Oct 27, 2026: the pure rules (no database, no browser). Items 3, 5, 6, 7, 8, 9, 10, and
 * 14 have their own test files (ai-description-rules, confirm-dialog-rules, library-history-rules,
 * search-strip-rules, hero-flight, cloudinary / image-engine, pdf-pages, ai-pause-rules); the
 * database side is in lib/batch-oct27-routes.test.ts.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { CORPORATE_BRAND, brandOf, pickBrandingCards, type BrandingMatchRow } from "./branding-card-rules";
import {
  HEADER_SEARCH_FILES,
  headerSearchHref,
  headerSearchOptions,
  headerSearchReady,
  nextHeaderOption,
  showsHeaderSearch,
} from "./header-search-rules";
import { REVIEW_ASK_STATE_WORD, askPersonName, reviewAskLine, reviewAskState, sortReviewAsks } from "./review-request-rules";
import { BrandingShell, CoreDownloadProvider } from "../app/components/CoreDownloadTray";

const ROOT = path.join(__dirname, "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

// ---------------------------------------------------------------------------------------------
// Item 1: the Branding download tray
// ---------------------------------------------------------------------------------------------

test("item 1: Branding pages start with the tray closed, invisible, and taking no room", () => {
  const html = renderToStaticMarkup(
    createElement(CoreDownloadProvider, null, createElement(BrandingShell, null, createElement("p", null, "Brand page"))),
  );
  assert.match(html, /class="branding-shell" data-tray-open="false"/);
  assert.match(html, /<aside[^>]*aria-hidden="true"[^>]*inert=""[^>]*data-open="false"[^>]*class="branding-tray/);
  assert.doesNotMatch(html, /branding-tray-fab/, "no Download tray button while the tray is empty");
  assert.doesNotMatch(html, /branding-tray-scrim/);
  // The closed column is zero wide on wide screens: no permanent cart column.
  const css = read("app/globals.css");
  assert.match(css, /\.branding-shell \{\s*display: grid;\s*grid-template-columns: minmax\(0, 1fr\) 0rem;/);
  assert.match(css, /\.branding-shell\[data-tray-open="true"\] \{\s*grid-template-columns: minmax\(0, 1fr\) var\(--tray-w\);/);
  assert.match(css, /\.branding-tray \{[^}]*visibility: hidden;/);
});

test("item 1: Add to download opens the tray; it closes with its X and reopens with the items kept", () => {
  const tray = read("app/components/CoreDownloadTray.tsx");
  // Adding opens it (even when that logo is already in it).
  assert.match(tray, /const addItem = useCallback\(\(item: Omit<CoreTrayItem, "id">\) => \{\s*\/\/[^\n]*\n\s*setOpen\(true\);/);
  assert.match(tray, /data-tray-close/, "a close button in the tray");
  assert.match(tray, /!open && tray\.length > 0 \?/, "a Download tray button brings it back while it has items");
  // The items are kept in this browser; whether it is open is not remembered.
  assert.match(tray, /localStorage\.setItem\(STORAGE_KEY/);
  assert.doesNotMatch(tray, /localStorage\.setItem\([^)]*open/);
  assert.doesNotMatch(read("app/(staff)/branding/layout.tsx"), /CoreDownloadTray \/>/, "the layout no longer pins the tray");
});

// ---------------------------------------------------------------------------------------------
// Item 2: whose logos the Branding cards show
// ---------------------------------------------------------------------------------------------

function row(kit: string, layout: string, extra: Partial<BrandingMatchRow> = {}): BrandingMatchRow {
  return { id: `${kit}:${layout}`, kit_id: kit, kit_name: `Facility · ${kit}`, layout, kit_phrase: false, kit_downloads: 0, ...extra };
}
const corporate = (layout: string): BrandingMatchRow => ({
  id: `corp-${layout}`,
  kit_id: `corp-kit-${layout}`,
  kit_name: `Corporate · ${layout}`,
  layout,
  kit_phrase: false,
  kit_downloads: 3,
});
// "logo" matches every logo: Windsor is the busiest kit by far.
const LOGO_ROWS = [
  row("Windsor", "Stacked", { kit_downloads: 900 }),
  row("Windsor", "Horizontal", { kit_downloads: 900 }),
  row("Alice Manor", "Stacked", { kit_downloads: 4 }),
  row("Alice Manor", "Horizontal", { kit_downloads: 4 }),
  row("Alice Manor", "Digital", { kit_downloads: 4 }),
  corporate("Stacked"),
  corporate("Horizontal"),
  corporate("Secondary Stacked"),
];

test("item 2: someone at Alice Manor searching 'logo' sees Alice Manor's logos first", () => {
  const mine = LOGO_ROWS.map((r) => (r.kit_id === "Alice Manor" ? { ...r, own_facility: true } : r));
  assert.deepEqual(
    pickBrandingCards(mine).map((r) => r.id),
    ["Alice Manor:Stacked", "Alice Manor:Horizontal", "Alice Manor:Digital"],
  );
});

test("item 2: someone with no facility sees the corporate Autumn Lake logos, never Windsor by downloads", () => {
  const cards = pickBrandingCards(LOGO_ROWS);
  assert.ok(cards.every((r) => brandOf(r) === CORPORATE_BRAND), "Corporate, not the busiest facility");
  // Every Corporate kit is one brand: its main layouts come together, in order.
  assert.deepEqual(cards.map((r) => r.layout), ["Stacked", "Horizontal", "Secondary Stacked"]);
  // Someone whose facility has no matching kit gets Corporate too.
  assert.ok(pickBrandingCards(LOGO_ROWS.map((r) => ({ ...r, own_facility: false }))).every((r) => brandOf(r) === CORPORATE_BRAND));
});

test("item 2: a facility the words name still wins (searching 'Windsor logo' at Alice Manor)", () => {
  const rows = LOGO_ROWS.map((r) => ({
    ...r,
    own_facility: r.kit_id === "Alice Manor",
    kit_phrase: r.kit_id === "Windsor",
  }));
  assert.ok(pickBrandingCards(rows).every((r) => r.kit_id === "Windsor"));
  // Downloads only break ties among other facilities (no Corporate, nobody's own).
  const facilitiesOnly = LOGO_ROWS.filter((r) => brandOf(r) !== CORPORATE_BRAND);
  assert.ok(pickBrandingCards(facilitiesOnly).every((r) => r.kit_id === "Windsor"));
});

test("item 2: the Library passes the searcher's profile facility to the Branding search", () => {
  const library = read("lib/library.ts");
  assert.match(library, /profileFacilityId\(viewer\.id\)\.then\(\(facilityId\) => searchBrandingCards\(tokens, \{ facilityId \}\)\)/);
});

// ---------------------------------------------------------------------------------------------
// Item 4: requests to review on the Review queue
// ---------------------------------------------------------------------------------------------

test("item 4: a request reads as waiting until the person asked replies or decides", () => {
  const base = { status: "open" as const, outcome: null, reviewer_email: "dana@autumnhc.net", closed_at: null };
  assert.deepEqual(reviewAskState({ ...base, comments: [] }), { state: "waiting", answeredAt: null });
  // The asker's own reply does not count as an answer.
  assert.equal(reviewAskState({ ...base, comments: [{ author_email: "april@autumnhc.net", created_at: "2026-10-27T10:00:00Z" }] }).state, "waiting");
  assert.deepEqual(
    reviewAskState({ ...base, comments: [{ author_email: "Dana@autumnhc.net", created_at: "2026-10-27T11:00:00Z" }] }),
    { state: "answered", answeredAt: "2026-10-27T11:00:00Z" },
  );
  assert.equal(reviewAskState({ ...base, status: "done", outcome: "approved", closed_at: "2026-10-27T12:00:00Z", comments: [] }).state, "approved");
  assert.equal(reviewAskState({ ...base, status: "done", outcome: "rejected", closed_at: "2026-10-27T12:00:00Z", comments: [] }).state, "sent_back");
  assert.equal(reviewAskState({ ...base, status: "withdrawn", outcome: "withdrawn", closed_at: "x", comments: [] }).state, "withdrawn");
  assert.equal(reviewAskState({ ...base, status: "done", outcome: "marked_done", closed_at: "x", comments: [] }).state, "done");
});

test("item 4: names, order, and the line on an upload's card", () => {
  assert.equal(askPersonName("Dana Viewer", "dana@autumnhc.net"), "Dana Viewer");
  assert.equal(askPersonName(null, "dana@autumnhc.net"), "dana");
  const asks = [
    { id: "1", state: "withdrawn" as const, askedAt: "2026-10-27T09:00:00Z" },
    { id: "2", state: "answered" as const, askedAt: "2026-10-26T09:00:00Z" },
    { id: "3", state: "waiting" as const, askedAt: "2026-10-25T09:00:00Z" },
    { id: "4", state: "waiting" as const, askedAt: "2026-10-27T08:00:00Z" },
  ];
  assert.deepEqual(sortReviewAsks(asks).map((a) => a.id), ["4", "3", "2", "1"], "open first, newest first");
  assert.equal(reviewAskLine({ reviewer: "Dana", state: "waiting" }), `Asked Dana · ${REVIEW_ASK_STATE_WORD.waiting}`);
});

test("item 4: the Review list and rows show the requests", () => {
  const client = read("app/components/ReviewClient.tsx");
  assert.match(client, /<GroupAsks asks=\{sortReviewAsks\(group\.assets\.flatMap/);
  assert.match(client, /<RowAsks assetId=\{a\.id\} asks=\{asks\} \/>/);
  assert.match(read("app/(staff)/review/page.tsx"), /asksByAsset=\{asks\}/);
  // One upload and one person share ReviewGroupPage (a screen at a time, Nov 12, 2026).
  for (const page of ["app/(staff)/review/[batch]/page.tsx", "app/(staff)/review/person/[key]/page.tsx"]) {
    assert.match(read(page), /<ReviewGroupPage /, page);
  }
  assert.match(read("app/(staff)/review/ReviewGroupPage.tsx"), /asksByAsset=\{rows\.asksByAsset\}/);
  assert.match(read("lib/review-group-rows.ts"), /reviewAsksForAssets\(/);
});

// ---------------------------------------------------------------------------------------------
// Item 11: rename on the file page
// ---------------------------------------------------------------------------------------------

test("item 11: the file page's Review card renames with the decision, for people with Edit tags", () => {
  const panel = read("app/components/ReviewRequestPanel.tsx");
  assert.match(panel, /\.\.\.\(renaming \? \{ filename: typedName\.trim\(\) \} : \{\}\)/, "sent with PATCH /api/review/[id]");
  assert.match(panel, /send\(`\/api\/assets\/\$\{assetId\}`, "PATCH", \{ filename: typedName\.trim\(\) \}\)/, "or saved on its own");
  assert.match(read("app/(staff)/assets/[id]/page.tsx"), /canRename: actions\.editLabels/);
});

// ---------------------------------------------------------------------------------------------
// Item 12: the header search
// ---------------------------------------------------------------------------------------------

test("item 12: the header search shows on every page but the Library, and Enter opens the Library", () => {
  assert.equal(showsHeaderSearch("/"), false, "the Library keeps its own search bar");
  for (const page of ["/review", "/assets/abc", "/branding", "/settings/general", "/collections/1"]) {
    assert.equal(showsHeaderSearch(page), true, page);
  }
  assert.equal(headerSearchHref("  garden party "), "/?q=garden+party");
  assert.equal(headerSearchReady("g"), false);
  assert.equal(headerSearchReady("ga"), true);
});

test("item 12: the dropdown lists the search, then suggestions, then the top files", () => {
  const files = Array.from({ length: 8 }, (_, i) => ({ id: `id${i}`, filename: `file-${i}.jpg`, href: `/assets/id${i}` }));
  const options = headerSearchOptions("garden", ["garden", "garden party", "Garden Party", "garden tour", "greenhouse"], files);
  assert.equal(options[0].kind, "search");
  assert.equal(options[0].href, "/?q=garden");
  assert.deepEqual(
    options.filter((o) => o.kind === "suggestion").map((o) => o.text),
    ["garden party", "garden tour", "greenhouse"],
    "no repeat of the words, no duplicates, at most three",
  );
  assert.equal(options.filter((o) => o.kind === "file").length, HEADER_SEARCH_FILES);
  assert.deepEqual(headerSearchOptions("  ", ["x"], files), []);
  assert.equal(nextHeaderOption(-1, 4, "ArrowDown"), 0);
  assert.equal(nextHeaderOption(3, 4, "ArrowDown"), 0);
  assert.equal(nextHeaderOption(0, 4, "ArrowUp"), 3);
  assert.equal(nextHeaderOption(-1, 0, "ArrowDown"), -1);
});

test("item 12: the header search is in the staff layout and is not recorded as a search", () => {
  assert.match(read("app/(staff)/layout.tsx"), /<HeaderSearch \/>/);
  const peek = read("app/api/search/peek/route.ts");
  assert.doesNotMatch(peek, /recordSearchEvent/);
  assert.match(peek, /requireRole\("guest"\)/);
});

// ---------------------------------------------------------------------------------------------
// Item 13: sticky Library search
// ---------------------------------------------------------------------------------------------

test("item 13: the Library search sticks under the staff bar and the results toolbar sticks below it", () => {
  const css = read("app/globals.css");
  assert.match(css, /\.library-search-sticky \{\s*position: sticky;\s*top: var\(--header-h\);/);
  assert.match(css, /\.results-toolbar \{\s*position: sticky;\s*top: calc\(var\(--header-h\) \+ var\(--library-search-h, 0px\)\);/);
  const home = read("app/components/LibraryHome.tsx");
  assert.match(home, /className="library-search-sticky mb-3"/);
  assert.match(home, /"--library-search-h": `\$\{searchBarHeight\}px`/);
  assert.match(home, /lg:top-\[calc\(var\(--header-h\)\+var\(--library-search-h,0px\)\+0\.5rem\)\]/, "the filter column sits below it too");
});
