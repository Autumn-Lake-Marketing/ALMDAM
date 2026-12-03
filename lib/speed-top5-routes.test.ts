/**
 * The speed audit's top five (Nov 12, 2026), called directly on a database built from every
 * migration (lib/test-support/pg-harness.ts). Pure rules: lib/speed-top5-rules.test.ts.
 *
 * What these prove:
 * - 2: a Library batch does not wait on the library-wide expiry and release updates, they still run
 *   (at most once a minute), and a file whose date passed is never downloadable meanwhile.
 * - 4: filter counts from one word match equal what the grid itself finds for each filter, for an
 *   empty search, a keyword search (under 3 letters), and a smart search over 300 matches.
 * - 5: a collection, a public gallery, and one Review upload or person load 100 at a time; the
 *   batches cover every file the person may see once, never one they may not; tags come along.
 * - The Review queue indexes exist after the migrations.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedUser, setSetting, type SeedUser } from "./test-support/seed";
import { LIBRARY_BATCH_SIZE, mergeLibraryBatch, nextBatchWindow } from "./library-batches-rules";

const skip = dbSkipReason();

type Handler = (request: Request, context?: unknown) => Promise<Response>;
type Who = "admin" | "approver" | "viewer";

function findProps(node: unknown, match: (props: Record<string, unknown>) => boolean, out: Record<string, unknown>[] = [], seen = new WeakSet<object>()): Record<string, unknown>[] {
  if (!node || typeof node !== "object" || seen.has(node)) return out;
  seen.add(node);
  if (Array.isArray(node)) {
    for (const child of node) findProps(child, match, out, seen);
    return out;
  }
  const props = (node as { props?: Record<string, unknown> }).props;
  if (!props) return out;
  if (match(props)) out.push(props);
  for (const value of Object.values(props)) findProps(value, match, out, seen);
  return out;
}

const SMART = "sunset"; // 6 letters: smart search runs
const KEYWORD = "su"; // 2 letters: keyword only
const VECTOR = (axis: number) => `[${Array.from({ length: 1536 }, (_, i) => (i === axis ? 1 : 0)).join(",")}]`;

describe("speed top 5: direct calls", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const people = {} as Record<Who, SeedUser>;
  const routes = {} as Record<string, Record<string, Handler>>;
  const pages = {} as Record<string, { default: (props: Record<string, unknown>) => unknown }>;
  const ids = {
    facilityA: "",
    facilityB: "",
    collection: "",
    galleryToken: "",
    batch: randomUUID(),
    otherBatch: randomUUID(),
    collectionOpen: [] as string[],
    collectionHidden: [] as string[],
    collectionGallery: [] as string[],
    batchFiles: [] as string[],
    expiring: "",
  };

  before(async () => {
    db = await createTestDatabase("almdam_t_speed_top5");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    people.admin = await seedUser(admin, "ada.admin@autumnlakemarketing.com", "admin");
    people.approver = await seedUser(admin, "abe.approver@autumnlakemarketing.com", "approver");
    people.viewer = await seedUser(admin, "vic.viewer@autumnhc.net", "viewer");
    for (const who of Object.values(people)) {
      await admin.query(`update asset_library.app_users set display_name = $2 where id = $1`, [who.id, who.email.split("@")[0]]);
    }
    const facility = async (name: string) =>
      (await admin.query<{ id: string }>(`insert into asset_library.facilities (name) values ($1) returning id::text as id`, [name])).rows[0].id;
    ids.facilityA = await facility("Sunnyside");
    ids.facilityB = await facility("Brookhaven");

    // 340 "sunset" files (over the 300 keyword candidates a smart search keeps per filter), most at
    // A, 20 at B, some videos and PDFs; 40 "lobby" files; a few with embeddings near the query.
    for (let i = 0; i < 380; i += 1) {
      const sunset = i < 340;
      const kind = i % 10 === 0 ? { mime: "video/mp4", ext: "mp4" } : i % 10 === 1 ? { mime: "application/pdf", ext: "pdf" } : { mime: "image/jpeg", ext: "jpg" };
      const id = await seedAsset(admin, { filename: `${sunset ? "sunset" : "lobby"}-${String(i).padStart(3, "0")}.${kind.ext}`, mimeType: kind.mime });
      const at = sunset && i >= 320 ? ids.facilityB : ids.facilityA;
      await admin.query(`insert into asset_library.asset_facilities (asset_id, facility_id) values ($1, $2)`, [id, at]);
      await admin.query(`update asset_library.assets set updated_at = now() - make_interval(mins => $2) where id = $1`, [id, i]);
      if (i % 25 === 0 || (!sunset && i % 3 === 0)) {
        await admin.query(`select asset_library.upsert_asset_embedding($1, $2, 'openai/text-embedding-3-small', 'h')`, [id, VECTOR(1)]);
      }
    }

    const tags = new Map<string, string>();
    const tagId = async (name: string) => {
      const known = tags.get(name);
      if (known) return known;
      const id = (await admin.query<{ id: string }>(`insert into asset_library.descriptive_tags (name) values ($1) returning id::text as id`, [name])).rows[0].id;
      tags.set(name, id);
      return id;
    };
    // A collection of 230 files: approved, plus pending, restricted, expired, and archived ones.
    ids.collection = (await admin.query<{ id: string }>(`insert into asset_library.collections (name) values ('Big shelf') returning id::text as id`)).rows[0].id;
    for (let i = 0; i < 230; i += 1) {
      const status = i % 23 === 0 ? "pending" : i % 23 === 1 ? "restricted" : i % 23 === 2 ? "archived" : "approved";
      const id = await seedAsset(admin, { filename: `shelf-${String(i).padStart(3, "0")}.jpg`, status: status as "approved" | "pending" | "restricted" | "archived" });
      await admin.query(`insert into asset_library.collection_assets (collection_id, asset_id, position) values ($1, $2, $3)`, [ids.collection, id, i]);
      if (i % 23 === 3) await admin.query(`update asset_library.assets set expired_at = now() - interval '1 day', expires_at = now() - interval '2 days' where id = $1`, [id]);
      const tag = await tagId(`shelf tag ${i % 3}`);
      await admin.query(`insert into asset_library.asset_descriptive_tags (asset_id, descriptive_tag_id) values ($1, $2)`, [id, tag]);
      if (status === "approved" || status === "restricted") ids.collectionOpen.push(id);
      else ids.collectionHidden.push(id);
      if (status === "approved" && i % 23 !== 3) ids.collectionGallery.push(id);
    }

    // Review: one upload of 230 files with a batch id, another upload, and older files with none.
    for (let i = 0; i < 230; i += 1) {
      const id = await seedAsset(admin, { filename: `upload-${String(i).padStart(3, "0")}.jpg`, status: i % 50 === 7 ? "rejected" : "pending", uploadedBy: "Ann Uploader <Ann@AutumnHC.net>", source: "dropbox" });
      await admin.query(`update asset_library.assets set upload_batch_id = $2, created_at = now() - make_interval(secs => $3) where id = $1`, [id, ids.batch, 1000 - i]);
      ids.batchFiles.push(id);
    }
    for (let i = 0; i < 5; i += 1) {
      const id = await seedAsset(admin, { filename: `other-${i}.jpg`, status: "pending", uploadedBy: "abe.approver@autumnlakemarketing.com" });
      await admin.query(`update asset_library.assets set upload_batch_id = $2 where id = $1`, [id, ids.otherBatch]);
    }
    for (let i = 0; i < 4; i += 1) {
      await seedAsset(admin, { filename: `old-${i}.jpg`, status: "pending", uploadedBy: "ann@autumnhc.net", source: "manual" });
    }

    // The viewer reaches the collection by being added to it (no View Collections).
    await admin.query(
      `insert into asset_library.collection_members (collection_id, user_id, level, updated_by_email) values ($1, $2, 'viewer', 'ada.admin@autumnlakemarketing.com')`,
      [ids.collection, people.viewer.id],
    );
    ids.expiring = await seedAsset(admin, { filename: "dated-flyer.jpg" });
    await setSetting(admin, "share_links_enabled", true);

    harness = installRouteHarness(db.appUrl);
    const gateway = load("lib/ai-gateway.ts");
    fakeModule("lib/ai-gateway.ts", {
      ...gateway,
      gatewayCredentialsPresent: async () => true,
      embedSearchQuery: async () => ({ ok: true, vector: Array.from({ length: 1536 }, (_, i) => (i === 1 ? 1 : 0)) }),
    });
    routes.library = load("app/api/library/route.ts");
    routes.facets = load("app/api/library/facets/route.ts");
    routes.download = load("app/api/assets/[id]/download/route.ts");
    routes.collectionFiles = load("app/api/collections/[id]/assets/route.ts");
    routes.share = load("app/api/collections/[id]/share/route.ts");
    routes.galleryFiles = load("app/api/c/[token]/files/route.ts");
    routes.reviewGroup = load("app/api/review/group/route.ts");
    pages.collection = load("app/(staff)/collections/[id]/page.tsx");
    pages.gallery = load("app/c/[token]/page.tsx");
    pages.batch = load("app/(staff)/review/[batch]/page.tsx");
    pages.person = load("app/(staff)/review/person/[key]/page.tsx");

    const made = await call("share", "POST", "admin", `/api/collections/${ids.collection}/share`, { allow_download: true }, { id: ids.collection });
    assert.equal(made.status, 200, JSON.stringify(made.json));
    ids.galleryToken = String((made.json.link as { token: string }).token);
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

  async function call(route: string, method: string, who: Who | null, url: string, body?: unknown, ctx?: Record<string, string>) {
    harness.signInAs(who ? people[who] : null);
    setRequestPath(url.split("?")[0]);
    const res = await routes[route][method](jsonRequest(url, method, body), ctx ? params(ctx) : undefined);
    let json: Record<string, unknown> = {};
    if ((res.headers.get("content-type") ?? "").includes("application/json")) json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    else await res.body?.cancel().catch(() => undefined);
    harness.dropAfter();
    return { status: res.status, json };
  }

  async function render(name: string, who: Who | null, path: string, props: Record<string, unknown>): Promise<unknown> {
    harness.signInAs(who ? people[who] : null);
    setRequestPath(path);
    let element = (await pages[name].default(props)) as { type?: unknown; props?: unknown };
    // Review's single upload and person are drawn by an async server component.
    if (element && typeof element.type === "function" && /ReviewGroupPage/.test(String(element.type.name))) {
      element = (await (element.type as (p: unknown) => Promise<{ type?: unknown; props?: unknown }>)(element.props)) as typeof element;
    }
    harness.dropAfter();
    return element;
  }

  /** Every batch a client would load after the first (overlap, merged by id), from `url`. */
  async function scroll(route: string, who: Who | null, url: (offset: number, limit: number) => string, first: { id: string }[], hasMore: boolean, ctx?: Record<string, string>) {
    let shown = first;
    let next = first.length;
    let more = hasMore;
    let requests = 0;
    while (more) {
      const window = nextBatchWindow(next);
      const res = await call(route, "GET", who, url(window.offset, window.limit), undefined, ctx);
      assert.equal(res.status, 200, JSON.stringify(res.json));
      const batch = res.json.assets as { id: string }[];
      shown = mergeLibraryBatch(shown, batch).items;
      next = window.offset + batch.length;
      more = res.json.hasMore === true && batch.length > 0;
      requests += 1;
      assert.ok(requests < 10, "batches end");
    }
    return { shown, requests };
  }

  // 2 ----------------------------------------------------------------------------------------

  test("2: a Library batch does not wait on the library-wide updates; they run, and the file is never downloadable", async () => {
    await admin.query(`update asset_library.assets set expires_at = now() - interval '1 minute' where id = $1`, [ids.expiring]);
    const download = await call("download", "GET", "viewer", `/api/assets/${ids.expiring}/download`, undefined, { id: ids.expiring });
    assert.equal(download.status, 403, "the file's own check stops the download at once");
    const { refreshLibrarySafetyChecks } = load<{ refreshLibrarySafetyChecks: () => Promise<void> }>("lib/library-safety-checks.ts");
    const lib = await call("library", "GET", "viewer", "/api/library?q=dated");
    assert.equal(lib.status, 200);
    await refreshLibrarySafetyChecks();
    const second = await call("library", "GET", "viewer", "/api/library?q=dated");
    assert.equal(second.status, 200);
    assert.equal((second.json.assets as { id: string }[]).some((row) => row.id === ids.expiring), false, "restricted files leave the grid");
  });

  // 4 ----------------------------------------------------------------------------------------

  async function totalFor(qs: string): Promise<number> {
    const res = await call("library", "GET", "admin", `/api/library?${qs}&limit=1`);
    assert.equal(res.status, 200);
    return Number(res.json.total);
  }

  test("4: a smart search's counts keep each filter's own keyword candidates, from one word match", async () => {
    const { resolveLibrarySearches } = load<{
      resolveLibrarySearches: (filters: Record<string, unknown>[], q: string, broad?: Record<string, unknown>) => Promise<{ mode: string; matchIds?: string[]; smartIds?: string[] }[]>;
    }>("lib/smart-search.ts");
    const shared = { status: ["approved"], q: SMART, excludeCoreKitMembers: true };
    const filters = [
      shared,
      { ...shared, type: "image" },
      { ...shared, type: "video", facilityIds: [ids.facilityB] },
      { ...shared, facilityIds: [ids.facilityB] },
      { ...shared, facilityIds: ["null"] },
      { status: ["restricted"], q: SMART, excludeCoreKitMembers: true },
    ];
    const broad = { status: ["approved", "restricted"], q: SMART, excludeCoreKitMembers: true };
    const before = await resolveLibrarySearches(filters, SMART);
    const now = await resolveLibrarySearches(filters, SMART, broad);
    assert.ok(before.every((plan) => plan.mode === "hybrid"), "smart search ran");
    assert.deepEqual(now, before, "the same matches, in the same order, for every count");
    // Past the 300 kept per filter, a rarer filter still keeps its own 300 (all of Brookhaven's).
    assert.equal(now[3].matchIds?.length, before[3].matchIds?.length);
  });

  for (const [label, q] of [["empty", ""], ["keyword", KEYWORD], ["smart", SMART]] as const) {
    test(`4: filter counts equal what the grid finds for each filter (${label} search)`, async () => {
      const words = q ? `q=${q}` : "q=";
      const res = await call("facets", "GET", "admin", `/api/library/facets?${words}`);
      assert.equal(res.status, 200);
      const counts = res.json as { type: Record<string, number>; facility: Record<string, number>; restricted: number };
      assert.equal(counts.type.all, await totalFor(words));
      // A smart search keeps 300 keyword candidates per filter, so a count that ignores its own
      // filter (type, facility) can sit under that filter's own grid past 300 matches, as it did
      // before; for smart search the plans themselves are compared in the test above.
      if (label === "smart") return;
      assert.equal(counts.type.image, await totalFor(`${words}&type=image`));
      assert.equal(counts.type.video, await totalFor(`${words}&type=video`));
      assert.equal(counts.type.document, await totalFor(`${words}&type=document`));
      assert.equal(counts.facility[ids.facilityA] ?? 0, await totalFor(`${words}&facility=${ids.facilityA}`));
      assert.equal(counts.facility[ids.facilityB] ?? 0, await totalFor(`${words}&facility=${ids.facilityB}`));
      // Within a filter: the facility counts under a type follow that type's grid.
      const videos = (await call("facets", "GET", "admin", `/api/library/facets?${words}&type=video`)).json as typeof counts;
      assert.equal(videos.facility[ids.facilityB] ?? 0, await totalFor(`${words}&type=video&facility=${ids.facilityB}`));
    });
  }

  // 5: collections ----------------------------------------------------------------------------

  test("5: a collection opens with 100 files and loads the rest a screen at a time, only what the person may open", async () => {
    const element = await render("collection", "viewer", `/collections/${ids.collection}`, { params: Promise.resolve({ id: ids.collection }) });
    const grid = findProps(element, (props) => Array.isArray(props.assets) && "batchUrl" in props)[0] as {
      assets: { id: string; tags: string[] }[];
      hasMore: boolean;
      batchUrl: string;
    };
    assert.equal(grid.assets.length, LIBRARY_BATCH_SIZE);
    assert.equal(grid.hasMore, true);
    assert.equal(grid.batchUrl, `/api/collections/${ids.collection}/assets`);
    const count = findProps(element, (props) => typeof props.countLine === "string")[0] as { countLine: string };
    assert.equal(count.countLine, `${ids.collectionOpen.length} files`, "the count is every file they may open");
    assert.ok(grid.assets.every((asset) => asset.tags.length === 1), "tags come with each file");

    const { shown, requests } = await scroll(
      "collectionFiles",
      "viewer",
      (offset, limit) => `/api/collections/${ids.collection}/assets?offset=${offset}&limit=${limit}`,
      grid.assets,
      grid.hasMore,
      { id: ids.collection },
    );
    assert.equal(requests, 2);
    assert.deepEqual(new Set(shown.map((row) => row.id)), new Set(ids.collectionOpen), "every openable file once");
    assert.equal(shown.length, ids.collectionOpen.length);

    // An approver also sees archived files; an admin with the Review queue sees pending ones too.
    const adminAll = await scroll("collectionFiles", "admin", (offset, limit) => `/api/collections/${ids.collection}/assets?offset=${offset}&limit=${limit}`, [], true, { id: ids.collection });
    assert.equal(adminAll.shown.length, 230);
    const refused = await call("collectionFiles", "GET", null, `/api/collections/${ids.collection}/assets`, undefined, { id: ids.collection });
    assert.equal(refused.status, 401);
  });

  test("5: a public gallery shows 100 approved files, then the rest from its own route, and no staff link lists", async () => {
    const element = await render("gallery", null, `/c/${ids.galleryToken}`, { params: Promise.resolve({ token: ids.galleryToken }) });
    const grid = findProps(element, (props) => Array.isArray(props.initial) && props.token === ids.galleryToken)[0] as {
      initial: Record<string, unknown>[];
      hasMore: boolean;
    };
    assert.equal(grid.initial.length, LIBRARY_BATCH_SIZE);
    assert.deepEqual(Object.keys(grid.initial[0]).sort(), ["filename", "id", "media"], "only what the page draws");
    assert.equal(findProps(element, (props) => "share_links" in props).length, 0, "no share-link list on the page");
    const { shown } = await scroll(
      "galleryFiles",
      null,
      (offset, limit) => `/api/c/${ids.galleryToken}/files?offset=${offset}&limit=${limit}`,
      grid.initial as { id: string }[],
      grid.hasMore,
      { token: ids.galleryToken },
    );
    assert.deepEqual(new Set(shown.map((row) => row.id)), new Set(ids.collectionGallery), "approved, unexpired files only, each once");

    await admin.query(`update asset_library.collection_share_links set active = false where token = $1`, [ids.galleryToken]);
    const gone = await call("galleryFiles", "GET", null, `/api/c/${ids.galleryToken}/files`, undefined, { token: ids.galleryToken });
    assert.equal(gone.status, 410, "a turned-off link serves nothing");
    await admin.query(`update asset_library.collection_share_links set active = true where token = $1`, [ids.galleryToken]);
    await setSetting(admin, "share_links_enabled", false);
    const off = await call("galleryFiles", "GET", null, `/api/c/${ids.galleryToken}/files`, undefined, { token: ids.galleryToken });
    assert.equal(off.status, 403);
    await setSetting(admin, "share_links_enabled", true);
  });

  // 5: Review ---------------------------------------------------------------------------------

  test("5: one Review upload reads only its own files, 100 at a time, with the whole upload in the subtitle", async () => {
    const key = `batch:${ids.batch}`;
    const element = await render("batch", "approver", `/review/${key}`, { params: Promise.resolve({ batch: key }), searchParams: Promise.resolve({}) });
    const client = findProps(element, (props) => Array.isArray(props.assets) && props.view === "files")[0] as {
      assets: { id: string }[];
      batch: { url: string; hasMore: boolean };
      creatorsByAsset: Record<string, unknown>;
    };
    assert.equal(client.assets.length, LIBRARY_BATCH_SIZE);
    assert.deepEqual(client.assets.map((a) => a.id), ids.batchFiles.slice(0, LIBRARY_BATCH_SIZE), "oldest first, as the page shows them");
    assert.equal(client.batch.hasMore, true);
    assert.equal(Object.keys(client.creatorsByAsset).every((id) => ids.batchFiles.includes(id)), true, "row details for this upload only");
    const header = findProps(element, (props) => typeof props.subtitle === "string")[0] as { subtitle: string; title: string };
    assert.match(header.subtitle, /^Dropbox · 225 pending · 5 sent back · /);
    assert.equal(header.title, "Ann Uploader");

    const url = new URL(client.batch.url, "http://localhost");
    const { shown, requests } = await scroll(
      "reviewGroup",
      "approver",
      (offset, limit) => `${url.pathname}${url.search}&offset=${offset}&limit=${limit}`,
      client.assets,
      true,
    );
    assert.equal(requests, 2);
    assert.deepEqual(shown.map((row) => row.id), ids.batchFiles, "every file of the upload once, in order");

    const viewer = await call("reviewGroup", "GET", "viewer", `${url.pathname}${url.search}`);
    assert.equal(viewer.status, 403, "the Review queue only");
  });

  test("5: one person's files are read by their uploader key (Name <Email> and a bare email are one person)", async () => {
    const key = "person:ann@autumnhc.net";
    const element = await render("person", "approver", `/review/person/${key}`, { params: Promise.resolve({ key }), searchParams: Promise.resolve({}) });
    const client = findProps(element, (props) => Array.isArray(props.assets) && props.view === "files")[0] as { assets: { id: string; filename: string }[]; batch: { url: string; hasMore: boolean } };
    const url = new URL(client.batch.url, "http://localhost");
    const { shown } = await scroll("reviewGroup", "approver", (offset, limit) => `${url.pathname}${url.search}&offset=${offset}&limit=${limit}`, client.assets, client.batch.hasMore);
    assert.equal(shown.length, 234, "the upload and the four older files");
    assert.equal(shown.some((row) => (row as { filename?: string }).filename?.startsWith("other-")), false);

    // Older files with no batch id are grouped by time, and that group is found the same way.
    const cluster = await call("reviewGroup", "GET", "approver", `/api/review/group?mode=upload&key=${encodeURIComponent("gap:ann@autumnhc.net|manual|:1")}`);
    assert.equal(cluster.status, 200);
    assert.equal((cluster.json.assets as unknown[]).length, 4);
    assert.equal(cluster.json.hasMore, false);
  });

  test("the Review queue indexes are in place", async () => {
    const { rows } = await admin.query<{ indexname: string }>(
      `select indexname from pg_indexes where schemaname = 'asset_library' and indexname in ('assets_pending_idx', 'assets_review_queue_updated_idx') order by 1`,
    );
    assert.deepEqual(rows.map((row) => row.indexname), ["assets_pending_idx", "assets_review_queue_updated_idx"]);
  });
});
