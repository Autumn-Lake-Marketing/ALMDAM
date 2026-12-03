/**
 * The rest of the speed audit, part A (Nov 12, 2026): server and data items 2, 3, 9, 10, 11, 12,
 * 13, called directly on a database built from every migration (lib/test-support/pg-harness.ts).
 * Pure rules: lib/speed-rest-a-rules.test.ts.
 *
 * What these prove:
 * - 2: the trigram indexes exist and word search can use them; the LIKE form finds exactly what
 *   the old `position(...) > 0` form found, for words with %, _, and backslashes too.
 * - 3: the grouped download counts equal each file's own count (so the order is unchanged); a
 *   later Library batch that sends the first total does not count again and still covers every
 *   file once.
 * - 9: the bell's Review count is the header's.
 * - 10: Activity's page does not count the whole feed (exact on the last page); the API and the
 *   AI tool still do. Analytics builds only the tab on screen.
 * - 11: the Branding kit list in one pass equals each kit read on its own.
 * - 12: Releases, Review's PHI tab, and Admin → Access load 100 at a time; the batches cover
 *   every row once; only the people allowed get them.
 * - 13: with the engine off, nothing is warmed.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedKit, seedKitFile, seedTags, seedUser, type SeedUser } from "./test-support/seed";
import { LIBRARY_BATCH_SIZE, mergeLibraryBatch, nextBatchWindow } from "./library-batches-rules";

const skip = dbSkipReason();

type Handler = (request: Request, context?: unknown) => Promise<Response>;
type Who = "admin" | "approver" | "viewer";

/** The old form of the keyword match: every LIKE written back as `position(t in field) > 0`. */
function oldPositionForm(sql: string): string {
  const tail = /^ like \('%' \|\| replace\(replace\(replace\((lower\(\$\d+\)|\$\d+), '\\', '\\\\'\), '%', '\\%'\), '_', '\\_'\) \|\| '%'\)/;
  let out = sql;
  for (let guard = 0; guard < 500; guard += 1) {
    const at = out.indexOf(" like ('%' || replace(");
    if (at < 0) break;
    const match = tail.exec(out.slice(at));
    if (!match) throw new Error("unexpected LIKE form");
    // The field is the balanced (...) call right before " like", with its function name.
    let depth = 0;
    let start = at - 1;
    for (; start >= 0; start -= 1) {
      if (out[start] === ")") depth += 1;
      else if (out[start] === "(") {
        depth -= 1;
        if (depth === 0) break;
      }
    }
    while (start > 0 && /[\w.]/.test(out[start - 1])) start -= 1;
    const field = out.slice(start, at);
    out = `${out.slice(0, start)}position(${match[1]} in ${field}) > 0${out.slice(at + match[0].length)}`;
  }
  return out;
}

describe("speed rest A: direct calls", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const people = {} as Record<Who, SeedUser>;
  const routes = {} as Record<string, Record<string, Handler>>;
  const pages = {} as Record<string, { default: (props: Record<string, unknown>) => unknown }>;
  const ids = { tricky: {} as Record<string, string>, browse: [] as string[], kits: [] as string[], releases: [] as string[], phiShown: [] as string[], users: [] as string[] };

  before(async () => {
    db = await createTestDatabase("almdam_t_speed_rest_a");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    people.admin = await seedUser(admin, "ada.admin@autumnlakemarketing.com", "admin");
    people.approver = await seedUser(admin, "abe.approver@autumnlakemarketing.com", "approver");
    people.viewer = await seedUser(admin, "vic.viewer@autumnhc.net", "viewer");
    for (const who of Object.values(people)) {
      await admin.query(`update asset_library.app_users set display_name = $2 where id = $1`, [who.id, who.email.split("@")[0]]);
    }

    // Item 2: names and tags with LIKE's own special characters.
    for (const name of ["50%-off.jpg", "50 off.jpg", "a_b.jpg", "axb.jpg", "back\\slash.jpg", "plain-sunset.jpg", "Sunset Gala.png"]) {
      ids.tricky[name] = await seedAsset(admin, { filename: name });
    }
    await seedTags(admin, ids.tricky["axb.jpg"], ["100% fun", "under_score"]);
    await seedTags(admin, ids.tricky["plain-sunset.jpg"], ["Sunset", "beach"]);

    // Item 3: 230 browsable files with downloads at different ages, some by the viewer.
    for (let i = 0; i < 230; i += 1) {
      const id = await seedAsset(admin, { filename: `browse-${String(i).padStart(3, "0")}.jpg` });
      ids.browse.push(id);
      const downloads = i % 7;
      for (let d = 0; d < downloads; d += 1) {
        const days = d % 3 === 0 ? 45 : d; // some outside the 30-day window
        const who = d % 2 === 0 ? people.viewer.email : "someone@autumnhc.net";
        await admin.query(
          `insert into asset_library.download_events (asset_id, user_email, created_at) values ($1, $2, now() - make_interval(days => $3))`,
          [id, who, days],
        );
      }
    }

    // Item 11: kits with no files, only pending files, expired files, an approved file, and a cover.
    const kitPlan: { name: string; files: { status: string; expired?: boolean }[]; cover?: number }[] = [
      { name: "Facility · Empty", files: [] },
      { name: "Facility · Pending only", files: [{ status: "pending" }, { status: "pending" }] },
      { name: "Facility · Expired only", files: [{ status: "approved", expired: true }] },
      { name: "Facility · Mixed", files: [{ status: "pending" }, { status: "approved" }, { status: "approved" }] },
      { name: "Facility · Own cover", files: [{ status: "approved" }, { status: "approved" }], cover: 1 },
      { name: "Facility · Pending cover", files: [{ status: "pending" }, { status: "approved" }], cover: 0 },
    ];
    for (const plan of kitPlan) {
      const kit = await seedKit(admin, plan.name);
      ids.kits.push(kit);
      const files: string[] = [];
      for (const [position, file] of plan.files.entries()) {
        const asset = await seedAsset(admin, { filename: `${plan.name}-${position}.svg`, mimeType: "image/svg+xml", status: file.status });
        if (file.expired) await admin.query(`update asset_library.assets set expired_at = now() where id = $1`, [asset]);
        await seedKitFile(admin, { kitId: kit, assetId: asset, label: `File ${position}`, position, layout: null });
        files.push(asset);
      }
      if (plan.cover != null) await admin.query(`update asset_library.core_kits set cover_asset_id = $2 where id = $1`, [kit, files[plan.cover]]);
    }

    // Item 12: 230 releases, 230 open PHI flags (some unreadable screens left out), 230 people.
    for (let i = 0; i < 230; i += 1) {
      const { rows } = await admin.query<{ id: string }>(
        `insert into asset_library.photo_releases (signed_on, scopes, created_by, created_at)
         values (current_date, array['internal'], 'ada.admin@autumnlakemarketing.com', now() - make_interval(mins => $1))
         returning id::text as id`,
        [i],
      );
      await admin.query(
        `insert into asset_library.photo_release_subjects (release_id, position, full_name, subject_type, is_minor) values ($1, 0, $2, 'resident', false)`,
        [rows[0].id, i % 10 === 0 ? `Pat Marker ${i}` : `Resident ${i}`],
      );
      ids.releases.push(rows[0].id);
    }
    for (let i = 0; i < 230; i += 1) {
      const asset = await seedAsset(admin, { filename: `phi-${String(i).padStart(3, "0")}.jpg` });
      const unreadable = i % 9 === 0;
      await admin.query(
        `insert into asset_library.asset_ai_analysis (asset_id, status, model, description, keywords, visible_text, phi_flags, phi_reasons, phi_severity, source_fingerprint, analyzed_at)
         values ($1, 'done', 'test', 'a room', '{}', $2, $3::text[], array['Something on a wall'], 'review', 'fp', now() - make_interval(mins => $4))`,
        [asset, unreadable ? "" : "Room 4", unreadable ? ["screen_or_document"] : ["medical_info"], i],
      );
      if (!unreadable) ids.phiShown.push(asset);
    }
    for (let i = 0; i < 230; i += 1) {
      const person = await seedUser(admin, `person${String(i).padStart(3, "0")}@autumnhc.net`, "viewer");
      ids.users.push(person.id);
      if (i % 40 === 0) {
        await admin.query(
          `insert into asset_library.user_access_grants (user_id, capability, effect, updated_by_email) values ($1, 'collections', 'add', 'ada.admin@autumnlakemarketing.com')`,
          [person.id],
        );
      }
    }

    harness = installRouteHarness(db.appUrl);
    routes.library = load("app/api/library/route.ts");
    routes.activity = load("app/api/activity/route.ts");
    routes.notifications = load("app/api/notifications/route.ts");
    routes.releases = load("app/api/releases/route.ts");
    routes.phi = load("app/api/review/phi/route.ts");
    routes.people = load("app/api/admin/access/people/route.ts");
    pages.releases = load("app/(staff)/releases/page.tsx");
    pages.access = load("app/(staff)/admin/access/page.tsx");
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

  async function call(route: string, method: string, who: Who | null, url: string) {
    harness.signInAs(who ? people[who] : null);
    setRequestPath(url.split("?")[0]);
    const res = await routes[route][method](jsonRequest(url, method));
    let json: Record<string, unknown> = {};
    if ((res.headers.get("content-type") ?? "").includes("application/json")) json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    else await res.body?.cancel().catch(() => undefined);
    harness.dropAfter();
    return { status: res.status, json };
  }

  async function render(name: string, who: Who, path: string, props: Record<string, unknown>): Promise<unknown> {
    harness.signInAs(people[who]);
    setRequestPath(path);
    const element = await pages[name].default(props);
    harness.dropAfter();
    return element;
  }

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

  // ---- 2 ----

  test("2: pg_trgm and the four trigram indexes exist, and a contains test can use them", async () => {
    const { rows } = await admin.query<{ indexname: string }>(
      `select indexname from pg_indexes where schemaname = 'asset_library'
          and indexname in ('assets_filename_trgm_idx', 'descriptive_tags_name_trgm_idx', 'ai_tags_name_trgm_idx', 'facilities_name_trgm_idx')`,
    );
    assert.equal(rows.length, 4);
    const client = await admin.connect();
    try {
      await client.query("begin; set local enable_seqscan = off");
      const plan = await client.query<{ "QUERY PLAN": string }>(
        `explain select id from asset_library.assets a where lower(a.filename) like ('%' || 'sunset' || '%')`,
      );
      await client.query("rollback");
      assert.match(plan.rows.map((row) => row["QUERY PLAN"]).join("\n"), /assets_filename_trgm_idx/);
    } finally {
      client.release();
    }
  });

  test("2: the LIKE form finds exactly what position() found, special characters included", async () => {
    const { keywordMatchSql, containsSql } = load<typeof import("./search-match-sql")>("lib/search-match-sql.ts");
    const words = ["50%", "50", "a_b", "_", "%", "\\", "back\\s", "sunset", "SUNSET gala", "100% fun", "under_score", "off 50", "browse-01", "nothing-here", "s"];
    for (const q of words) {
      const params: unknown[] = [];
      const sql = keywordMatchSql(q, params);
      assert.ok(sql);
      const old = oldPositionForm(sql);
      assert.equal(/ like \('%'/.test(old), false, `every LIKE rewritten back for ${q}`);
      const now = await admin.query<{ id: string }>(`select a.id::text as id from asset_library.assets a where ${sql} order by 1`, params);
      const before = await admin.query<{ id: string }>(`select a.id::text as id from asset_library.assets a where ${old} order by 1`, params);
      assert.deepEqual(now.rows, before.rows, `same files for ${JSON.stringify(q)}`);
    }
    // The words' own wildcards are plain letters: "a_b" is not "axb", "50%" is not "50 off".
    const like = async (text: string, q: string) =>
      (await admin.query<{ ok: boolean }>(`select ${containsSql("lower($1)", "lower($2)")} as ok`, [text, q])).rows[0].ok;
    assert.equal(await like("a_b.jpg", "a_b"), true);
    assert.equal(await like("axb.jpg", "a_b"), false);
    assert.equal(await like("50%-off", "50%"), true);
    assert.equal(await like("50 off", "50%"), false);
    assert.equal(await like("back\\slash", "k\\s"), true);
    assert.equal(await like("backslash", "k\\s"), false);
    assert.equal(await like("anything", ""), true);
  });

  // ---- 3 ----

  test("3: the grouped download counts equal each file's own count", async () => {
    const { rankScoreSql, DEFAULT_RANKING_WEIGHTS } = load<typeof import("./search-ranking-rules")>("lib/search-ranking-rules.ts");
    for (const asOf of [null, new Date(Date.now() - 2 * 86_400_000).toISOString()]) {
      const params: unknown[] = [people.viewer.email];
      if (asOf) params.push(asOf);
      const ranked = rankScoreSql({
        weights: { ...DEFAULT_RANKING_WEIGHTS, history: 1, popularity: 1 },
        relevanceSql: null,
        emailParam: 1,
        facilities: [],
        browse: true,
        asOfParam: asOf ? 2 : null,
      });
      const at = asOf ? "$2::timestamptz" : "now()";
      const { rows } = await admin.query<{ recent: string; own: string; recent_each: string; own_each: string }>(
        `select rank_dl.recent::text as recent, rank_dl.own::text as own,
                (select count(*) from asset_library.download_events de
                  where de.asset_id = a.id and de.created_at > ${at} - interval '30 days'${asOf ? " and de.created_at <= $2::timestamptz" : ""})::text as recent_each,
                (select count(*) from asset_library.download_events de
                  where de.asset_id = a.id and lower(de.user_email) = $1${asOf ? " and de.created_at <= $2::timestamptz" : ""})::text as own_each
           from asset_library.assets a
           ${ranked.joins}`,
        params,
      );
      assert.ok(rows.length > 230);
      assert.ok(rows.some((row) => Number(row.recent) > 0) && rows.some((row) => Number(row.own) > 0));
      for (const row of rows) {
        assert.equal(row.recent, row.recent_each);
        assert.equal(row.own, row.own_each);
      }
    }
  });

  test("3: later Library batches reuse the first total and still cover every file once, in the same order", async () => {
    const first = await call("library", "GET", "viewer", `/api/library?limit=${LIBRARY_BATCH_SIZE}`);
    assert.equal(first.status, 200);
    const total = Number(first.json.total);
    assert.ok(total >= 230);
    const asOf = String(first.json.asOf);
    let shown = (first.json.assets as { id: string }[]).map((a) => ({ id: a.id }));
    let next = shown.length;
    let more = first.json.hasMore === true;
    let guard = 0;
    while (more && guard < 20) {
      guard += 1;
      const window = nextBatchWindow(next, asOf, total);
      const page = await call("library", "GET", "viewer", `/api/library?offset=${window.offset}&limit=${window.limit}&as_of=${encodeURIComponent(asOf)}&total=${total}`);
      assert.equal(page.status, 200);
      assert.equal(page.json.total, total, "the first total comes back, not a new count");
      const got = page.json.assets as { id: string }[];
      next = window.offset + got.length;
      shown = mergeLibraryBatch(shown, got.map((a) => ({ id: a.id }))).items;
      more = page.json.hasMore === true && got.length > 0;
    }
    assert.equal(shown.length, total);
    const all = await call("library", "GET", "viewer", `/api/library?limit=500&as_of=${encodeURIComponent(asOf)}`);
    assert.deepEqual(shown.map((a) => a.id), (all.json.assets as { id: string }[]).map((a) => a.id));
    // Without `total` a later batch counts as before.
    const counted = await call("library", "GET", "viewer", `/api/library?offset=100&limit=50&as_of=${encodeURIComponent(asOf)}`);
    assert.equal(counted.json.total, total);
    // A made-up total is only a number shown: the files and hasMore come from the rows.
    const fake = await call("library", "GET", "viewer", `/api/library?offset=${total - 50}&limit=100&as_of=${encodeURIComponent(asOf)}&total=5`);
    assert.equal(fake.json.hasMore, false);
    assert.equal((fake.json.assets as unknown[]).length, 50);
    const middle = await call("library", "GET", "viewer", `/api/library?offset=${total - 150}&limit=100&as_of=${encodeURIComponent(asOf)}&total=5`);
    assert.equal(middle.json.hasMore, true);
    assert.equal((middle.json.assets as unknown[]).length, 100);
  });

  // ---- 9 ----

  test("9: the bell's Review count is the header's count", async () => {
    await seedAsset(admin, { filename: "waiting.jpg", status: "pending" });
    const { countAssetsAwaitingReview } = load<typeof import("./review-count")>("lib/review-count.ts");
    const res = await call("notifications", "GET", "approver", "/api/notifications");
    assert.equal(res.status, 200);
    assert.equal(res.json.review_pending, await countAssetsAwaitingReview());
    assert.ok(Number(res.json.review_pending) >= 1);
    const viewer = await call("notifications", "GET", "viewer", "/api/notifications");
    assert.equal(viewer.json.review_pending, 0);
  });

  // ---- 10 ----

  test("10: Activity's page does not count the whole feed; the API and the AI tool still do", async () => {
    for (let i = 0; i < 130; i += 1) {
      await admin.query(
        `insert into asset_library.audit_log (actor_email, action, entity_type, entity_id, summary, occurred_at)
         values ('ada.admin@autumnlakemarketing.com', 'asset.metadata_edit', 'asset', $1, 'test', now() - make_interval(secs => $2))`,
        [randomUUID(), i],
      );
    }
    const { listActivity, parseActivityFilter } = load<typeof import("./activity")>("lib/activity.ts");
    const filter = (page: number) => parseActivityFilter(new URLSearchParams({ action: "asset.metadata_edit", page: String(page) }), { limit: 50 });
    const firstPage = await listActivity(filter(1));
    assert.equal(firstPage.total, null);
    assert.equal(firstPage.hasMore, true);
    assert.equal(firstPage.rows.length, 50);
    const lastPage = await listActivity(filter(3));
    assert.equal(lastPage.hasMore, false);
    assert.equal(lastPage.total, 130);
    const counted = await listActivity(filter(1), { countTotal: true });
    assert.equal(counted.total, 130);
    const api = await call("activity", "GET", "admin", "/api/activity?action=asset.metadata_edit");
    assert.equal(api.status, 200);
    assert.equal(api.json.total, 130);
    assert.equal((await call("activity", "GET", "approver", "/api/activity")).status, 403);
  });

  test("10: Analytics builds only the tab on screen; the export gets everything", async () => {
    const { loadAnalytics, parseAnalyticsQuery } = load<typeof import("./analytics")>("lib/analytics.ts");
    const query = parseAnalyticsQuery({ range: "30" });
    const all = await loadAnalytics(query);
    assert.ok(!("unavailable" in all));
    assert.ok(all.topDownloads.length > 0);
    assert.ok(all.downloadsByUser.length > 0);
    const searches = await loadAnalytics(query, { tab: "searches" });
    assert.ok(!("unavailable" in searches));
    assert.deepEqual(searches.topDownloads, []);
    assert.deepEqual(searches.downloadsByUser, []);
    assert.deepEqual(searches.headline, all.headline);
    assert.deepEqual(searches.series, all.series);
    const files = await loadAnalytics(query, { tab: "files" });
    assert.ok(!("unavailable" in files));
    assert.deepEqual(files.topDownloads, all.topDownloads);
    assert.deepEqual(files.neverDownloaded, all.neverDownloaded);
  });

  // ---- 11 ----

  test("11: the kit list in one pass equals each kit read on its own, and approvedOnly keeps kits with a usable file", async () => {
    const { listCoreKits, getCoreKit } = load<typeof import("./core-kits")>("lib/core-kits.ts");
    const listed = await listCoreKits();
    const ours = listed.filter((kit) => ids.kits.includes(kit.id));
    assert.equal(ours.length, ids.kits.length);
    for (const kit of ours) {
      const one = await getCoreKit(kit.id);
      assert.deepEqual(kit, one, kit.name);
    }
    const approved = (await listCoreKits({ approvedOnly: true })).filter((kit) => ids.kits.includes(kit.id)).map((kit) => kit.name).sort();
    assert.deepEqual(approved, ["Facility · Mixed", "Facility · Own cover", "Facility · Pending cover"]);
    const pendingCover = ours.find((kit) => kit.name === "Facility · Pending cover");
    assert.ok(pendingCover?.cover && pendingCover.cover.status === "approved", "a pending cover falls back to the first usable file");
    assert.deepEqual((await listCoreKits({ q: "mixed" })).map((kit) => kit.name), ["Facility · Mixed"]);
  });

  // ---- 12 ----

  async function walk(route: string, who: Who, base: string, key: string, first: { items: { id: string }[]; hasMore: boolean; consumed?: number }) {
    let shown = first.items.map((row) => ({ id: row.id }));
    let next = first.consumed ?? first.items.length;
    let more = first.hasMore;
    let guard = 0;
    while (more && guard < 20) {
      guard += 1;
      const window = nextBatchWindow(next);
      const page = await call(route, "GET", who, `${base}${base.includes("?") ? "&" : "?"}offset=${window.offset}&limit=${window.limit}`);
      assert.equal(page.status, 200, JSON.stringify(page.json));
      const items = page.json[key] as { id: string }[];
      next = window.offset + (typeof page.json.consumed === "number" ? (page.json.consumed as number) : items.length);
      shown = mergeLibraryBatch(shown, items.map((row) => ({ id: row.id }))).items;
      more = page.json.hasMore === true;
    }
    return shown.map((row) => row.id);
  }

  test("12: Releases load 100 at a time; the batches cover every release once; approvers only", async () => {
    const element = await render("releases", "approver", "/releases", { searchParams: Promise.resolve({}) });
    const [table] = findProps(element, (props) => Array.isArray(props.initial) && typeof props.today === "string");
    assert.ok(table);
    assert.equal((table.initial as unknown[]).length, 100);
    assert.equal(table.hasMore, true);
    const ids2 = await walk("releases", "approver", "/api/releases", "releases", {
      items: table.initial as { id: string }[],
      hasMore: true,
    });
    assert.deepEqual([...ids2].sort(), [...ids.releases].sort());
    const searched = await call("releases", "GET", "approver", "/api/releases?q=marker&offset=0&limit=100");
    assert.equal((searched.json.releases as unknown[]).length, 23);
    assert.equal((await call("releases", "GET", "viewer", "/api/releases?offset=0&limit=100")).status, 403);
    // Without offset or limit the API still returns every release (AI tools and older callers).
    const everything = await call("releases", "GET", "approver", "/api/releases");
    assert.equal((everything.json.releases as unknown[]).length, 230);
  });

  test("12: the PHI tab loads 100 at a time, leaves unreadable screens out, and counts without reading names", async () => {
    const { listOpenPhiQueue, listOpenPhiQueuePage, countOpenPhiQueue } = load<typeof import("./phi-reviews")>("lib/phi-reviews.ts");
    const all = (await listOpenPhiQueue()).map((row) => row.id);
    assert.deepEqual([...all].sort(), [...ids.phiShown].sort());
    assert.equal(await countOpenPhiQueue(), ids.phiShown.length);
    const first = await listOpenPhiQueuePage({ offset: 0, limit: 100 });
    assert.equal(first.consumed, 100);
    assert.ok(first.rows.length < 100, "unreadable screens are left out");
    assert.equal(first.rows.some((row) => "visible_text" in row), false);
    const walked = await walk("phi", "approver", "/api/review/phi", "rows", { items: first.rows, hasMore: first.hasMore, consumed: first.consumed });
    assert.deepEqual(walked, all, "same rows, same order");
    assert.equal((await call("phi", "GET", "viewer", "/api/review/phi?offset=0&limit=100")).status, 403);
  });

  test("12: Admin → Access searches on the server and loads people 100 at a time; admins only", async () => {
    const element = await render("access", "admin", "/admin/access", { searchParams: Promise.resolve({}) });
    const [table] = findProps(element, (props) => Array.isArray(props.initial) && "show" in props);
    assert.ok(table);
    assert.equal((table.initial as unknown[]).length, 100);
    const everyone = await walk("people", "admin", "/api/admin/access/people", "people", { items: table.initial as { id: string }[], hasMore: table.hasMore === true });
    const { rows } = await admin.query<{ id: string }>(`select id::text as id from asset_library.app_users order by email, id`);
    assert.deepEqual(everyone, rows.map((row) => row.id));
    const changed = await call("people", "GET", "admin", "/api/admin/access/people?show=changed&offset=0&limit=100");
    assert.deepEqual(
      (changed.json.people as { id: string }[]).map((p) => p.id).sort(),
      ids.users.filter((_, i) => i % 40 === 0).sort(),
    );
    const searched = await call("people", "GET", "admin", "/api/admin/access/people?q=PERSON01&offset=0&limit=100");
    assert.equal((searched.json.people as unknown[]).length, 10);
    assert.equal((await call("people", "GET", "approver", "/api/admin/access/people")).status, 403);
  });

  // ---- 13 ----

  test("13: with the image engine off, nothing is warmed", async () => {
    const { warmEngineSizes } = load<typeof import("./media-warm")>("lib/media-warm.ts");
    assert.deepEqual(await warmEngineSizes(ids.browse.slice(0, 3)), { made: 0 });
  });
});
