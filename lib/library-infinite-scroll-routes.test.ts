/**
 * Infinite scroll in the Library (Nov 10, 2026), called directly: `GET /api/library` batches, the
 * Library page's first batch, and the AI app's `search_library` pages, on a database built from
 * every migration (lib/test-support/pg-harness.ts). Pure rules: lib/library-batches-rules.test.ts.
 *
 * What these prove:
 * - Batch loading: 100 files a batch; batches read with `offset`, `limit`, `as_of`, and the overlap
 *   LibraryHome uses cover every matching file once (after merging by id), in the same order as one
 *   big request; the count stays the total that matches.
 * - Backward compatible: `page=N` is offset (N − 1) × 100; AI apps keep 48 a page.
 * - Reset on filter: a new filter or search starts from the first batch with its own total; cards
 *   and the recorded search come with the first batch only.
 * - Later batches carry the badge fields cards draw (Restricted / Expired).
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedUser, setSetting, type SeedUser } from "./test-support/seed";
import { LIBRARY_BATCH_SIZE, mergeLibraryBatch, nextBatchWindow, libraryBatchQuery } from "./library-batches-rules";

const skip = dbSkipReason();

type Handler = (request: Request) => Promise<Response>;
type Row = { id: string; filename: string; restriction_reason?: string | null; expires_at?: string | null; expired_at?: string | null };
type Body = {
  total: number;
  page: number;
  pageSize: number;
  offset: number;
  asOf: string;
  hasMore: boolean;
  assets: Row[];
  collections: { id: string }[];
};

const FILES = 230;
const OTHER = 30;
const SUNSET = 130;

describe("Library infinite scroll: direct calls", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let users: { admin: SeedUser; viewer: SeedUser };
  let libraryRoute: { GET: Handler };
  let mcpRoute: { POST: Handler };
  let libraryPage: { default: (props: { searchParams: Promise<Record<string, string>> }) => unknown };
  let viewerKey = "";
  const ids = { all: [] as string[], other: [] as string[], sunset: [] as string[], restricted: "", collection: "" };

  before(async () => {
    db = await createTestDatabase("almdam_t_infinite_scroll");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    users = {
      admin: await seedUser(admin, "ada.admin@autumnlakemarketing.com", "admin"),
      viewer: await seedUser(admin, "vic.viewer@autumnhc.net", "viewer"),
    };
    const facility = async (name: string) =>
      (
        await admin.query<{ id: string }>(
          `insert into asset_library.facilities (name) values ($1)
             on conflict (name) do update set name = excluded.name returning id::text as id`,
          [name],
        )
      ).rows[0].id;
    const scrollton = await facility("Scrollton");
    const otherplace = await facility("Otherplace");
    for (let i = 0; i < FILES; i += 1) {
      const sunset = i < SUNSET;
      const id = await seedAsset(admin, { filename: `${sunset ? "sunset" : "lobby"}-${String(i).padStart(3, "0")}.jpg` });
      ids.all.push(id);
      if (sunset) ids.sunset.push(id);
      // Every 7th file (0, 7, …, 203): 30 at Otherplace.
      const other = i % 7 === 0 && ids.other.length < OTHER;
      if (other) ids.other.push(id);
      await admin.query(`insert into asset_library.asset_facilities (asset_id, facility_id) values ($1, $2)`, [id, other ? otherplace : scrollton]);
      // Many ties on purpose (same day, a few download counts), so the id tiebreak decides.
      await admin.query(`update asset_library.assets set created_at = now() - make_interval(days => $2) where id = $1`, [id, i % 7]);
      for (let d = 0; d < i % 3; d += 1) {
        await admin.query(`insert into asset_library.download_events (asset_id, user_email) values ($1, 'someone@autumnhc.net')`, [id]);
      }
    }
    ids.restricted = await seedAsset(admin, { filename: "restricted-sunset.jpg", status: "restricted" });
    await admin.query(`update asset_library.assets set restriction_reason = 'manual' where id = $1`, [ids.restricted]);
    ids.collection = (
      await admin.query<{ id: string }>(`insert into asset_library.collections (name) values ('Sunset Board') returning id::text as id`)
    ).rows[0].id;
    await setSetting(admin, "ai_connector_enabled", true);
    await setSetting(admin, "ai_max_level_viewer", "read");

    harness = installRouteHarness(db.appUrl);
    libraryRoute = load("app/api/library/route.ts");
    mcpRoute = load("app/api/mcp/route.ts");
    libraryPage = load("app/(staff)/page.tsx");
    const { createPersonalKey } = load<{
      createPersonalKey: (input: { userId: string; name: string; levels: string[]; expiresAt: Date | null }) => Promise<{ token: string }>;
    }>("lib/ai-connections.ts");
    viewerKey = (await createPersonalKey({ userId: users.viewer.id, name: "t viewer", levels: ["read"], expiresAt: null })).token;
  });

  after(async () => {
    harness?.dropAfter();
    if (admin) await admin.end();
    try {
      const { db: appDb } = load<{ db: () => Pool }>("lib/db.ts");
      await appDb().end();
    } catch {
      // never connected
    }
    if (db) await dropTestDatabase(db.name);
  });

  async function library(qs: string, who: keyof typeof users = "viewer", keepAfter = false): Promise<Body> {
    harness.signInAs(users[who]);
    const res = await libraryRoute.GET(jsonRequest(`/api/library?${qs}`, "GET"));
    if (keepAfter) await harness.flushAfter();
    else harness.dropAfter();
    assert.equal(res.status, 200, `/api/library?${qs}`);
    return (await res.json()) as Body;
  }

  /** Every batch of one search, as LibraryHome loads them (overlap, `as_of`, merged by id). */
  async function scrollAll(search: string) {
    const first = await library(libraryBatchQuery(search, { offset: 0, limit: LIBRARY_BATCH_SIZE }));
    let shown = first.assets;
    let next = first.assets.length;
    let hasMore = first.hasMore;
    let requests = 1;
    let received = first.assets.length;
    while (hasMore) {
      const window = nextBatchWindow(next, first.asOf);
      const body = await library(libraryBatchQuery(search, window));
      requests += 1;
      received += body.assets.length;
      assert.equal(body.total, first.total, "the count stays the same across batches");
      assert.equal(body.offset, window.offset);
      shown = mergeLibraryBatch(shown, body.assets).items;
      next = Math.max(next, window.offset + body.assets.length);
      hasMore = body.hasMore && body.assets.length > 0;
      assert.ok(requests < 10, "batches end");
    }
    return { first, shown, requests, received };
  }

  test("batch loading: 100 a batch; every file once, in one stable order; the total stays accurate", async () => {
    const first = await library("");
    assert.equal(first.assets.length, LIBRARY_BATCH_SIZE);
    assert.equal(first.total, FILES);
    assert.equal(first.hasMore, true);
    assert.equal(first.offset, 0);
    assert.ok(Number.isFinite(Date.parse(first.asOf)), "asOf for later batches");

    const { shown, requests, received } = await scrollAll("");
    assert.equal(requests, 3, "230 files: three batches");
    assert.ok(received > FILES, "later batches start a little early (the overlap)");
    assert.equal(shown.length, FILES);
    assert.equal(new Set(shown.map((row) => row.id)).size, FILES, "no duplicates after merging");
    assert.deepEqual(new Set(shown.map((row) => row.id)), new Set(ids.all), "nothing skipped");
    assert.ok(!shown.some((row) => row.id === ids.restricted), "restricted only with the toggle");

    // The same order as one request for everything (Back's restore), ranked as of the same moment.
    const whole = await library(libraryBatchQuery("", { offset: 0, limit: 500, asOf: first.asOf }));
    assert.equal(whole.assets.length, FILES, "a restore may ask for up to 500 at once");
    assert.deepEqual(shown.map((row) => row.id), whole.assets.map((row) => row.id));
    // Plain consecutive windows line up exactly too (no overlap needed when nothing changed).
    const second = await library(libraryBatchQuery("", { offset: 100, limit: 100, asOf: first.asOf }));
    assert.deepEqual(second.assets.map((row) => row.id), whole.assets.slice(100, 200).map((row) => row.id));
  });

  test("backward compatible: page=N is offset (N − 1) × 100, and limits are capped", async () => {
    const asOf = (await library("")).asOf;
    const paged = await library(`page=2&as_of=${encodeURIComponent(asOf)}`);
    const offset = await library(`offset=100&limit=100&as_of=${encodeURIComponent(asOf)}`);
    assert.equal(paged.page, 2);
    assert.equal(paged.pageSize, 100);
    assert.equal(paged.offset, 100);
    assert.deepEqual(paged.assets.map((row) => row.id), offset.assets.map((row) => row.id));
    const last = await library("page=3");
    assert.equal(last.assets.length, FILES - 200);
    assert.equal(last.hasMore, false);
    assert.equal((await library("limit=100000")).assets.length, FILES, "capped at 500, which covers all 230");
    assert.equal((await library("limit=7")).assets.length, 7);
  });

  test("reset on filter: a filter or search starts from the first batch with its own total", async () => {
    const otherplace = (await admin.query<{ id: string }>(`select id::text as id from asset_library.facilities where name = 'Otherplace'`)).rows[0].id;
    const filtered = await scrollAll(`facility=${otherplace}`);
    assert.equal(filtered.first.total, OTHER);
    assert.equal(filtered.first.offset, 0);
    assert.equal(filtered.requests, 1, "fits in one batch");
    assert.deepEqual(new Set(filtered.shown.map((row) => row.id)), new Set(ids.other));

    const sunset = await scrollAll("q=sunset");
    assert.equal(sunset.first.total, SUNSET);
    assert.equal(sunset.requests, 2);
    assert.deepEqual(new Set(sunset.shown.map((row) => row.id)), new Set(ids.sunset));
    assert.equal(new Set(sunset.shown.map((row) => row.id)).size, SUNSET);
  });

  test("cards and the recorded search come with the first batch only", async () => {
    const count = async () =>
      Number((await admin.query<{ n: string }>(`select count(*) as n from asset_library.search_events where query = 'sunset'`)).rows[0].n);
    const before = await count();
    const first = await library("q=sunset", "admin", true);
    assert.deepEqual(first.collections.map((card) => card.id), [ids.collection]);
    assert.equal(await count(), before + 1);
    const later = await library(libraryBatchQuery("q=sunset", nextBatchWindow(100, first.asOf)), "admin", true);
    assert.deepEqual(later.collections, [], "no cards on a later batch");
    assert.equal(await count(), before + 1, "a later batch is not a search of its own");
  });

  test("later batches carry the fields cards draw badges from", async () => {
    const asOf = (await library("restricted=1")).asOf;
    const later = await library(libraryBatchQuery("restricted=1", { offset: 0, limit: 500, asOf }));
    const row = later.assets.find((asset) => asset.id === ids.restricted);
    assert.ok(row, "the restricted file is listed with the toggle");
    assert.equal(row.restriction_reason, "manual");
    assert.ok("expires_at" in row && "expired_at" in row);
  });

  test("the Library page renders the first batch, and an old page= link opens it too", async () => {
    harness.signInAs(users.viewer);
    const page = (await libraryPage.default({ searchParams: Promise.resolve({ page: "3" }) })) as {
      props: { children: { type: (p: unknown) => Promise<{ props: Record<string, unknown> }>; props: unknown } };
    };
    const inner = page.props.children;
    const element = await inner.type(inner.props);
    harness.dropAfter();
    const props = element.props as { initialQuery: { page: number }; initialAssets: Row[]; initialTotal: number; initialHasMore: boolean; initialAsOf: string };
    assert.equal(props.initialQuery.page, 1);
    assert.equal(props.initialAssets.length, LIBRARY_BATCH_SIZE);
    assert.equal(props.initialTotal, FILES);
    assert.equal(props.initialHasMore, true);
    assert.ok(Number.isFinite(Date.parse(props.initialAsOf)));
  });

  test("AI apps' search_library keeps 48 a page", async () => {
    const call = async (page: number) => {
      const res = await mcpRoute.POST(
        jsonRequest(
          "/api/mcp",
          "POST",
          { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_library", arguments: { page } } },
          { authorization: `Bearer ${viewerKey}`, accept: "application/json, text/event-stream" },
        ),
      );
      harness.dropAfter();
      const body = (await res.json()) as { result: { content: { text: string }[] } };
      return JSON.parse(body.result.content[0].text) as { total: number; page: number; page_size: number; has_more: boolean; files?: unknown[]; results?: unknown[] };
    };
    const first = await call(1);
    assert.equal(first.page_size, 48);
    assert.equal(first.total, FILES);
    assert.equal(first.has_more, true);
    const last = await call(5);
    assert.equal(last.page, 5);
    assert.equal(last.has_more, false, "48 × 4 = 192, so page 5 is the last of 230");
  });
});
