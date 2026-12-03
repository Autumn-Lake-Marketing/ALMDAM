/**
 * Marketing Portal read API (Nov 25, 2026), called directly (no browser) on a database built from
 * every migration (lib/test-support/pg-harness.ts). Faked: Next's request helpers
 * (lib/test-support/route-harness.ts) and R2 (configured, with a fake presigner, so the engine
 * backend is on and logo links are signed). Every Cloudinary request fails the test.
 *
 * The token is a fake test value, set in process.env here only (TEST_TOKEN below).
 *
 * What these prove:
 *   setup      503 with a plain message when MARKETING_PORTAL_READ_TOKEN is unset, too short, or
 *              the same value as another secret; the message names no secret.
 *   auth       401 (no data) for a missing header, an empty one, "Bearer ", a wrong token, another
 *              scheme, and another existing secret (CRON_SECRET); the previous token works while
 *              it is set and stops when it is removed; no staff session is read or needed.
 *   data       facilities list and get with needs_review and the kit link, no notes and no editor
 *              email; 404 for unknown ids; regions; kits; templates; fonts; the index's live
 *              data-quality counts.
 *   logos      only approved, unexpired, unrestricted kit files, after the expiry and photo-release
 *              checks (a file past its expiry date and one with a revoked release are dropped);
 *              signed absolute /api/media links for the Viewer role that end within 10 minutes and
 *              are refused once the logo is restricted, pending, or expired; the original link
 *              redirects to R2; a facility with no kit is 200 with kits []; an
 *              unknown kit is 404; Branding turned off is 403.
 *   limits     the 301st read in a minute and the 21st wrong token from one address get 429 with
 *              Retry-After; the right token from that address still works.
 *   audit      portal.read rows with actor_kind service and actor service:marketing-portal, the
 *              endpoint and resource only; one portal.denied per address per minute; no token in
 *              any answer, audit row, or log line; before the actor-kind migration the row is still
 *              written (as user).
 *   proxy      isPublicPath lets /api/portal/v1 through with no session; nothing else under
 *              /api/portal is public.
 *   migration  20261125120000_audit_actor_kind_service.sql runs twice and only widens the check.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, params, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedKit, seedKitFile, setSetting } from "./test-support/seed";

const skip = dbSkipReason();
const MIGRATION = "20261125120000_audit_actor_kind_service.sql";
/** Fake values for this test only. */
const TEST_TOKEN = "portal-test-token-0123456789abcdef-not-a-real-one";
const NEXT_TOKEN = "portal-next-token-fedcba9876543210-not-a-real-one";
const CRON_TEST_SECRET = "cron-test-secret-0123456789abcdef-not-real";

type Handler = (request: Request, context?: unknown) => Promise<Response>;
type Json = Record<string, unknown>;

describe("marketing portal read API", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const routes = {} as Record<string, Handler>;
  let mediaGet: Handler;
  let resetLimits: () => void;
  let verifyToken: (token: string, key: Buffer) => { a: string; u: string; k?: number; r?: string; x: number | null } | null;
  let signingKey: () => Buffer | null;
  const realFetch = globalThis.fetch;
  const cloudinaryCalls: string[] = [];
  const logLines: string[] = [];
  const realLog = { error: console.error, warn: console.warn, log: console.log };
  const ids = {} as Record<string, string>;
  let address = 0;

  /** A request from its own address (so the per-address refusal limit only bites where a test wants it). */
  function call(path: string, auth?: string | null, ip?: string): Request {
    const headers: Record<string, string> = { "x-real-ip": ip ?? `10.0.0.${(address++ % 250) + 1}` };
    if (auth !== null && auth !== undefined) headers.authorization = auth;
    return jsonRequest(path, "GET", undefined, headers);
  }

  async function get(name: string, path: string, opts: { auth?: string | null; ip?: string; id?: string } = {}) {
    const auth = opts.auth === undefined ? `Bearer ${TEST_TOKEN}` : opts.auth;
    const res = await routes[name](call(path, auth, opts.ip), opts.id ? params({ id: opts.id }) : undefined);
    const text = await res.text();
    await harness.flushAfter();
    let json: Json = {};
    try {
      json = JSON.parse(text) as Json;
    } catch {
      // not JSON
    }
    return { status: res.status, json, text, headers: res.headers };
  }

  async function r2File(input: { kitId: string; label: string; position: number; layout: string; status?: string; mime?: string; filename: string }) {
    const id = await seedAsset(admin, { filename: input.filename, mimeType: input.mime ?? "image/png", status: input.status ?? "approved" });
    const key = `originals/${id}/${randomUUID()}`;
    await admin.query(`update asset_library.assets set original_storage = 'r2', original_storage_path = $2, original_bytes = 2048, width = 1200, height = 600 where id = $1`, [id, key]);
    await admin.query(`update asset_library.asset_versions set original_storage = 'r2', original_storage_path = $2 where asset_id = $1`, [id, key]);
    await seedKitFile(admin, { kitId: input.kitId, assetId: id, label: input.label, position: input.position, layout: input.layout });
    return id;
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_portal_api");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });

    process.env.CLOUDINARY_CLOUD_NAME = "democloud";
    process.env.MEDIA_SIGNING_SECRET = "a-long-test-secret-for-portal-media-links";
    process.env.CRON_SECRET = CRON_TEST_SECRET;
    process.env.MARKETING_PORTAL_READ_TOKEN = TEST_TOKEN;
    delete process.env.MARKETING_PORTAL_READ_TOKEN_PREVIOUS;

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (/cloudinary\.com/i.test(url)) {
        cloudinaryCalls.push(url);
        throw new Error("Cloudinary must never be called");
      }
      return realFetch(input, init);
    }) as typeof fetch;
    for (const level of ["error", "warn", "log"] as const) {
      console[level] = (...args: unknown[]) => {
        logLines.push(args.map((a) => (a instanceof Error ? `${a.name}: ${a.message}` : String(a))).join(" "));
      };
    }

    harness = installRouteHarness(db.appUrl);
    const r2 = load<Record<string, unknown>>("lib/r2.ts");
    fakeModule("lib/r2.ts", {
      ...r2,
      r2Configured: () => true,
      presignGet: async (key: string) => `https://r2.test/presigned/${encodeURIComponent(key)}?X-Amz-Expires=300`,
    });

    const base = "app/api/portal/v1";
    const handler = (file: string) => load<{ GET: Handler }>(`${base}/${file}`).GET;
    routes.index = handler("route.ts");
    routes.facilities = handler("facilities/route.ts");
    routes.facility = handler("facilities/[id]/route.ts");
    routes.facilityLogos = handler("facilities/[id]/logos/route.ts");
    routes.kits = handler("kits/route.ts");
    routes.kitLogos = handler("kits/[id]/logos/route.ts");
    routes.regions = handler("regions/route.ts");
    routes.templates = handler("templates/route.ts");
    routes.fonts = handler("fonts/route.ts");
    mediaGet = load<{ GET: Handler }>("app/api/media/[token]/route.ts").GET;
    resetLimits = load<{ resetPortalLimits: () => void }>("lib/portal-api.ts").resetPortalLimits;
    verifyToken = load<{ verifyMediaToken: typeof verifyToken }>("lib/media-token.ts").verifyMediaToken;
    signingKey = load<{ mediaSigningKey: () => Buffer | null }>("lib/media-delivery.ts").mediaSigningKey;

    // A facility kit with one good logo and four that must never reach the portal.
    ids.kit = await seedKit(admin, "Facility · Portal Manor");
    ids.good = await r2File({ kitId: ids.kit, label: "Stacked · Two Color", position: 0, layout: "stacked", filename: "PortalManor_Stacked.png" });
    ids.svg = await r2File({ kitId: ids.kit, label: "Horizontal · Two Color", position: 1, layout: "horizontal", filename: "PortalManor_Horizontal.svg", mime: "image/svg+xml" });
    ids.pending = await r2File({ kitId: ids.kit, label: "Digital", position: 2, layout: "digital", status: "pending", filename: "PortalManor_Digital.png" });
    ids.expiring = await r2File({ kitId: ids.kit, label: "Secondary Stacked", position: 3, layout: "secondary-stacked", filename: "PortalManor_Secondary.png" });
    await admin.query(`update asset_library.assets set expires_at = now() - interval '1 day', expired_at = null where id = $1`, [ids.expiring]);
    ids.released = await r2File({ kitId: ids.kit, label: "Secondary Horizontal", position: 4, layout: "secondary-horizontal", filename: "PortalManor_SecondaryH.png" });
    const release = await admin.query<{ id: string }>(
      `insert into asset_library.photo_releases (signed_on, scopes, created_by, revoked_at, revoked_by, revoke_reason)
       values (current_date - 30, array['social'], 'seed@test', now(), 'seed@test', 'withdrawn') returning id::text as id`,
    );
    await admin.query(`insert into asset_library.asset_releases (asset_id, release_id, linked_by) values ($1, $2, 'seed@test')`, [ids.released, release.rows[0].id]);
    ids.archived = await r2File({ kitId: ids.kit, label: "Old", position: 5, layout: "stacked", status: "archived", filename: "PortalManor_Old.png" });

    ids.corporateKit = await seedKit(admin, "Corporate · Main");
    ids.corporateLogo = await r2File({ kitId: ids.corporateKit, label: "Stacked", position: 0, layout: "stacked", filename: "ALH_Stacked.png" });

    // Facility details: one linked to the kit (with notes that must not leave ALMDAM), one with no kit.
    const linked = await admin.query<{ id: string }>(
      `insert into asset_library.facility_details (display_name, street, city, state, zip, website, core_kit_id, notes, needs_review, updated_by_email)
       values ('Portal Manor', '1 Main St', 'Baltimore', 'MD', '21201', 'www.portalmanor.example', $1, 'secret admin note', true, 'editor@autumnhc.net')
       returning id::text as id`,
      [ids.kit],
    );
    ids.linkedFacility = linked.rows[0].id;
    const unlinked = await admin.query<{ id: string }>(
      `insert into asset_library.facility_details (display_name, needs_review) values ('Portal Unlinked House', false) returning id::text as id`,
    );
    ids.unlinkedFacility = unlinked.rows[0].id;
    await admin.query(`insert into asset_library.regions (name) values ('Portal North'), ('Portal South') on conflict do nothing`);
  });

  beforeEach(() => {
    resetLimits?.();
    process.env.MARKETING_PORTAL_READ_TOKEN = TEST_TOKEN;
    delete process.env.MARKETING_PORTAL_READ_TOKEN_PREVIOUS;
  });

  after(async () => {
    globalThis.fetch = realFetch;
    Object.assign(console, realLog);
    harness?.dropAfter();
    if (admin) await admin.end();
    try {
      const { db: appDb } = load<{ db: () => Pool }>("lib/db.ts");
      await appDb().end();
    } catch {
      // never connected
    }
    if (db) await dropTestDatabase(db.name);
    delete process.env.MARKETING_PORTAL_READ_TOKEN;
    delete process.env.MARKETING_PORTAL_READ_TOKEN_PREVIOUS;
  });

  /** Audit rows are queued with after() through a dynamic import, sometimes after the last flush: flush and poll briefly. */
  async function waitForRows(action: string, count: number): Promise<Json[]> {
    for (let i = 0; i < 50; i++) {
      await harness.flushAfter();
      const rows = await auditRows(action);
      if (rows.length >= count) return rows;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    return auditRows(action);
  }

  async function auditRows(action: string): Promise<Json[]> {
    return adminQuery<Json>(
      db.adminUrl,
      `select action, actor_email, actor_kind, actor_user_id, entity_type, entity_id, summary, after from asset_library.audit_log where action = $1 order by id`,
      [action],
    );
  }

  test("setup: 503 when the token is unset, too short, or reuses another secret", async () => {
    for (const value of [undefined, "", "   ", "short-token", CRON_TEST_SECRET]) {
      if (value === undefined) delete process.env.MARKETING_PORTAL_READ_TOKEN;
      else process.env.MARKETING_PORTAL_READ_TOKEN = value;
      const res = await get("facilities", "/api/portal/v1/facilities", { auth: `Bearer ${CRON_TEST_SECRET}` });
      assert.equal(res.status, 503, `value ${JSON.stringify(value)}`);
      assert.deepEqual(res.json, { error: "The Marketing Portal API is not set up in ALMDAM." });
      assert.doesNotMatch(res.text, /CRON|SECRET|VIDEO|MEDIA|TOKEN/i);
      assert.equal(res.headers.get("cache-control"), "no-store, private");
    }
  });

  test("auth: 401 with no data for every bad header", async () => {
    const bad = [null, "", "Bearer", "Bearer ", "Bearer  ", "bearer wrong", `Basic ${TEST_TOKEN}`, `Bearer ${TEST_TOKEN}x`, `Bearer ${TEST_TOKEN.slice(0, -1)}`, `Bearer ${CRON_TEST_SECRET}`, `Bearer ${TEST_TOKEN} extra`, `Token ${TEST_TOKEN}`];
    for (const auth of bad) {
      for (const [name, path, id] of [
        ["facilities", "/api/portal/v1/facilities", undefined],
        ["facilityLogos", `/api/portal/v1/facilities/${ids.linkedFacility}/logos`, ids.linkedFacility],
        ["kitLogos", `/api/portal/v1/kits/${ids.kit}/logos`, ids.kit],
      ] as const) {
        const res = await get(name, path, { auth, id });
        assert.equal(res.status, 401, `${name} ${JSON.stringify(auth)}`);
        assert.deepEqual(res.json, { error: "Unauthorized" });
        assert.match(res.headers.get("www-authenticate") ?? "", /^Bearer /);
        assert.doesNotMatch(res.text, /Portal Manor|api\/media|PortalManor/);
        assert.ok(!res.text.includes(TEST_TOKEN.slice(0, 20)));
      }
    }
    // A signed-in staff session is not a way in: the harness session is ignored by these routes.
    harness.signInAs({ id: randomUUID(), email: "ada.admin@autumnhc.net" });
    assert.equal((await get("facilities", "/api/portal/v1/facilities", { auth: null })).status, 401);
    harness.signInAs(null);
  });

  test("auth: rotation with the previous token", async () => {
    process.env.MARKETING_PORTAL_READ_TOKEN = NEXT_TOKEN;
    process.env.MARKETING_PORTAL_READ_TOKEN_PREVIOUS = TEST_TOKEN;
    assert.equal((await get("regions", "/api/portal/v1/regions", { auth: `Bearer ${TEST_TOKEN}` })).status, 200);
    assert.equal((await get("regions", "/api/portal/v1/regions", { auth: `Bearer ${NEXT_TOKEN}` })).status, 200);
    delete process.env.MARKETING_PORTAL_READ_TOKEN_PREVIOUS;
    assert.equal((await get("regions", "/api/portal/v1/regions", { auth: `Bearer ${TEST_TOKEN}` })).status, 401);
    assert.equal((await get("regions", "/api/portal/v1/regions", { auth: `bearer ${NEXT_TOKEN}` })).status, 200);
  });

  test("facilities: list and get, kit link and needs_review, no notes", async () => {
    const list = await get("facilities", "/api/portal/v1/facilities");
    assert.equal(list.status, 200);
    assert.equal(list.headers.get("cache-control"), "no-store, private");
    const facilities = list.json.facilities as Json[];
    assert.equal(list.json.count, facilities.length);
    const linked = facilities.find((f) => f.id === ids.linkedFacility) as Json;
    assert.equal(linked.core_kit_id, ids.kit);
    assert.equal(linked.core_kit_name, "Facility · Portal Manor");
    assert.equal(linked.needs_review, true);
    assert.equal(linked.main_phone, null);
    assert.equal(linked.fax, null);
    assert.equal(linked.street, "1 Main St");
    assert.match(String(linked.updated_at), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/);
    assert.deepEqual(
      Object.keys(linked).sort(),
      ["city", "core_kit_id", "core_kit_name", "display_name", "facility_id", "facility_name", "fax", "id", "main_phone", "needs_review", "state", "street", "updated_at", "website", "zip"],
    );
    assert.doesNotMatch(list.text, /secret admin note|editor@autumnhc\.net|updated_by_email|"notes"/);
    const unlinked = facilities.find((f) => f.id === ids.unlinkedFacility) as Json;
    assert.equal(unlinked.core_kit_id, null);
    assert.equal(unlinked.needs_review, false);
    assert.equal((list.json.corporate as Json).displayName, "Autumn Lake Healthcare");

    const one = await get("facility", `/api/portal/v1/facilities/${ids.linkedFacility}`, { id: ids.linkedFacility });
    assert.equal(one.status, 200);
    assert.deepEqual(one.json.facility, linked);
    for (const id of [randomUUID(), "not-a-uuid"]) {
      const missing = await get("facility", `/api/portal/v1/facilities/${id}`, { id });
      assert.equal(missing.status, 404);
      assert.deepEqual(missing.json, { error: "Facility not found." });
    }
  });

  test("logos: approved, unexpired, release-checked files only, with short signed media links", async () => {
    cloudinaryCalls.length = 0;
    const res = await get("facilityLogos", `/api/portal/v1/facilities/${ids.linkedFacility}/logos`, { id: ids.linkedFacility });
    assert.equal(res.status, 200);
    assert.equal(res.json.kit_linked, true);
    const kits = res.json.kits as Json[];
    assert.equal(kits.length, 1);
    assert.equal(kits[0].id, ids.kit);
    assert.equal(kits[0].section, "facility");
    const logos = kits[0].logos as Json[];
    assert.deepEqual(logos.map((l) => l.id).sort(), [ids.good, ids.svg].sort());
    // The expiry and release checks ran (getCoreBrand) and restricted the two files on the way.
    const states = await adminQuery<{ id: string; status: string; restriction_reason: string | null }>(
      db.adminUrl,
      `select id::text as id, status::text as status, restriction_reason from asset_library.assets where id = any($1::uuid[])`,
      [[ids.expiring, ids.released]],
    );
    for (const row of states) assert.equal(row.status, "restricted", row.id);

    const key = signingKey();
    assert.ok(key);
    const expiresAt = Date.parse(String(res.json.expires_at));
    assert.ok(expiresAt > Date.now() && expiresAt <= Date.now() + 10 * 60 * 1000 + 1000);
    assert.equal(res.json.link_ttl_seconds, 600);
    const good = logos.find((l) => l.id === ids.good) as Json;
    assert.equal(good.filename, "PortalManor_Stacked.png");
    assert.equal(good.layout, "stacked");
    assert.equal(good.width, 1200);
    const urls = good.urls as Record<string, string>;
    for (const which of ["original", "preview", "large"]) {
      const url = urls[which];
      assert.match(url, /^http:\/\/localhost:3000\/api\/media\/[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/, which);
      const payload = verifyToken(url.split("/api/media/")[1], key as Buffer);
      assert.ok(payload, which);
      assert.equal(payload.a, ids.good);
      assert.equal(payload.r, "viewer", "a Viewer's role link: re-checked when opened");
      assert.equal(payload.k, undefined);
      assert.ok(payload.x !== null && payload.x * 1000 >= expiresAt, "no link ends before the advertised time");
      assert.ok(payload.x !== null && payload.x * 1000 <= Date.now() + 10 * 60 * 1000 + 1000, "ends within 10 minutes");
    }
    assert.match(verifyToken(urls.preview.split("/api/media/")[1], key as Buffer)!.u, /c_fit,w_400,h_300/);
    assert.doesNotMatch(res.text, /res\.cloudinary\.com|originals\//);

    // The original link works with no session: a short R2 redirect.
    const token = urls.original.split("/api/media/")[1];
    const media = await mediaGet(new Request(urls.original), params({ token }));
    assert.equal(media.status, 302);
    assert.match(media.headers.get("location") ?? "", /^https:\/\/r2\.test\/presigned\//);
    assert.equal(cloudinaryCalls.length, 0);

    // A link already handed out stops once the logo is restricted (or sent back), and works again after.
    for (const change of [
      `update asset_library.assets set status = 'restricted', restriction_reason = 'manual' where id = $1`,
      `update asset_library.assets set status = 'pending' where id = $1`,
      `update asset_library.assets set expired_at = now() where id = $1`,
    ]) {
      await admin.query(change, [ids.good]);
      const refused = await mediaGet(new Request(urls.original), params({ token }));
      assert.equal(refused.status, 403, change);
      assert.equal(refused.headers.get("location"), null);
      await admin.query(`update asset_library.assets set status = 'approved', restriction_reason = null, expired_at = null where id = $1`, [ids.good]);
    }
    assert.equal((await mediaGet(new Request(urls.original), params({ token }))).status, 302);

    // By kit id, and Corporate.
    const byKit = await get("kitLogos", `/api/portal/v1/kits/${ids.kit}/logos`, { id: ids.kit });
    assert.equal(byKit.status, 200);
    assert.deepEqual(((byKit.json.kits as Json[])[0].logos as Json[]).map((l) => l.id).sort(), [ids.good, ids.svg].sort());
    const corporate = await get("kitLogos", "/api/portal/v1/kits/corporate/logos", { id: "corporate" });
    assert.equal(corporate.status, 200);
    const corporateKits = corporate.json.kits as Json[];
    assert.ok(corporateKits.some((k) => k.id === ids.corporateKit && k.section === "corporate"));
  });

  test("logos: links end before the logo's own expiry and its photo release's end date", async () => {
    const kit = await seedKit(admin, "Facility · Deadline House");
    const soon = await r2File({ kitId: kit, label: "Stacked", position: 0, layout: "stacked", filename: "Deadline_Stacked.png" });
    const now = await r2File({ kitId: kit, label: "Horizontal", position: 1, layout: "horizontal", filename: "Deadline_Horizontal.png" });
    const underReserve = await r2File({ kitId: kit, label: "Horizontal 2", position: 4, layout: "horizontal", filename: "Deadline_Horizontal2.png" });
    const released = await r2File({ kitId: kit, label: "Digital", position: 2, layout: "digital", filename: "Deadline_Digital.png" });
    const later = await r2File({ kitId: kit, label: "Secondary", position: 3, layout: "secondary-stacked", filename: "Deadline_Secondary.png" });
    // Deadlines in the future: nothing is restricted or stamped yet, so only the link's own end protects them.
    await admin.query(`update asset_library.assets set expires_at = now() + interval '13 minutes' where id = $1`, [soon]);
    await admin.query(`update asset_library.assets set expires_at = now() + interval '30 seconds' where id = $1`, [now]);
    // Under the 10-minute reserve (route time plus the R2 redirect): a redirect made from it could outlive the deadline.
    await admin.query(`update asset_library.assets set expires_at = now() + interval '9 minutes' where id = $1`, [underReserve]);
    await admin.query(`update asset_library.assets set expires_at = now() + interval '30 days' where id = $1`, [later]);
    const release = await admin.query<{ id: string; ends: string }>(
      `insert into asset_library.photo_releases (signed_on, expires_on, scopes, created_by)
       values (current_date - 30, current_date + 2, array['social'], 'seed@test')
       returning id::text as id, ((current_date + 2)::timestamp at time zone 'UTC')::text as ends`,
    );
    await admin.query(`insert into asset_library.asset_releases (asset_id, release_id, linked_by) values ($1, $2, 'seed@test')`, [released, release.rows[0].id]);
    const releaseEnds = Date.parse(release.rows[0].ends.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"));

    const res = await get("kitLogos", `/api/portal/v1/kits/${kit}/logos`, { id: kit });
    assert.equal(res.status, 200);
    const logos = ((res.json.kits as Json[])[0].logos as Json[]);
    assert.deepEqual(logos.map((l) => l.id).sort(), [soon, released, later].sort(), "logos expiring within the redirect reserve are left out");
    const reserveMs = 600 * 1000;
    const key = signingKey() as Buffer;
    const ends = (id: string) => {
      const logo = logos.find((l) => l.id === id) as Json;
      const urls = logo.urls as Record<string, string>;
      const xs = Object.values(urls).map((url) => verifyToken(url.split("/api/media/")[1], key)!.x as number);
      return { advertised: Date.parse(String(logo.urls_expire_at)), xs };
    };
    const soonEnds = ends(soon);
    assert.ok(soonEnds.advertised <= Date.now() + 3 * 60 * 1000 && soonEnds.advertised > Date.now() + 2 * 60 * 1000);
    for (const x of soonEnds.xs) assert.ok(x * 1000 + reserveMs <= Date.now() + 13 * 60 * 1000, "the route's work and its R2 redirect end by the file's expiry");
    for (const x of ends(released).xs) assert.ok(x * 1000 + reserveMs < releaseEnds && x * 1000 <= Date.now() + 10 * 60 * 1000 + 1000, "ends before the release does");
    for (const x of ends(later).xs) assert.ok(x * 1000 >= Date.now() + 9 * 60 * 1000, "a far deadline keeps the full 10 minutes");
    assert.equal(res.json.expires_at, new Date(Math.min(...logos.map((l) => Date.parse(String(l.urls_expire_at))))).toISOString(), "the answer's expiry is the earliest link's");

    // With asset expiry off, a file's own date is not enforced (as on the Branding page); release dates still are.
    await setSetting(admin, "asset_expiry_enabled", false);
    try {
      const off = await get("kitLogos", `/api/portal/v1/kits/${kit}/logos`, { id: kit });
      const offLogos = (off.json.kits as Json[])[0].logos as Json[];
      assert.deepEqual(offLogos.map((l) => l.id).sort(), [soon, now, underReserve, released, later].sort());
      const full = Date.parse(String((offLogos.find((l) => l.id === now) as Json).urls_expire_at));
      assert.ok(full >= Date.now() + 9 * 60 * 1000, "full 10 minutes");
      const rel = Date.parse(String((offLogos.find((l) => l.id === released) as Json).urls_expire_at));
      assert.ok(rel + reserveMs < releaseEnds);
    } finally {
      await setSetting(admin, "asset_expiry_enabled", true);
    }
  });

  test("logos: no kit linked is 200 with kits []; unknown kit is 404; Branding off is 403", async () => {
    const none = await get("facilityLogos", `/api/portal/v1/facilities/${ids.unlinkedFacility}/logos`, { id: ids.unlinkedFacility });
    // (Branding off is 403 for this one too; checked below.)
    assert.equal(none.status, 200);
    assert.equal(none.json.kit_linked, false);
    assert.deepEqual(none.json.kits, []);
    assert.equal(none.json.expires_at, null);
    for (const id of [randomUUID(), "nope"]) {
      const missing = await get("kitLogos", `/api/portal/v1/kits/${id}/logos`, { id });
      assert.equal(missing.status, 404);
    }
    assert.equal((await get("facilityLogos", `/api/portal/v1/facilities/${randomUUID()}/logos`, { id: randomUUID() })).status, 404);
    await setSetting(admin, "core_assets_enabled", false);
    try {
      const off = await get("kitLogos", `/api/portal/v1/kits/${ids.kit}/logos`, { id: ids.kit });
      assert.equal(off.status, 403);
      assert.doesNotMatch(off.text, /api\/media/);
      assert.equal((await get("kits", "/api/portal/v1/kits")).status, 403);
      assert.equal((await get("kitLogos", "/api/portal/v1/kits/nope/logos", { id: "nope" })).status, 403, "403 before 404");
      assert.equal((await get("facilityLogos", `/api/portal/v1/facilities/${ids.unlinkedFacility}/logos`, { id: ids.unlinkedFacility })).status, 403, "unlinked facility too");
    } finally {
      await setSetting(admin, "core_assets_enabled", true);
    }
  });

  test("kits, regions, templates, fonts, index", async () => {
    const kits = await get("kits", "/api/portal/v1/kits");
    assert.equal(kits.status, 200);
    const kit = (kits.json.kits as Json[]).find((k) => k.id === ids.kit) as Json;
    assert.deepEqual(kit.facility_ids, [ids.linkedFacility]);
    assert.equal(kit.approved_logo_count, 2);
    assert.equal(kit.section, "facility");

    const regions = await get("regions", "/api/portal/v1/regions");
    assert.equal(regions.status, 200);
    assert.equal(regions.json.ready, true);
    const names = (regions.json.regions as Json[]).map((r) => r.name);
    assert.ok(names.includes("Portal North") && names.includes("Portal South"));
    assert.ok((regions.json.regions as Json[]).every((r) => Object.keys(r).sort().join() === "id,name"));

    const templates = await get("templates", "/api/portal/v1/templates");
    assert.equal(templates.status, 200);
    const art = templates.json.art as Json[];
    assert.ok(art.some((a) => a.path === "/brand/templates/keep-good-going.svg" && a.url === "http://localhost:3000/brand/templates/keep-good-going.svg"));
    assert.ok((templates.json.items as Json[]).some((i) => i.id === "business-card"));
    assert.doesNotMatch(templates.text, /brand-fonts/);

    const fonts = await get("fonts", "/api/portal/v1/fonts");
    assert.equal(fonts.status, 200);
    const info = fonts.json.fonts as Record<string, Json>;
    assert.equal(info.proxima_nova.available, false);
    assert.equal((info.figtree.weights as Json[]).length, 4);

    const index = await get("index", "/api/portal/v1");
    assert.equal(index.status, 200);
    assert.ok((index.json.endpoints as Json[]).length >= 9);
    const quality = index.json.data_quality as Json;
    const counts = await adminQuery<{ total: number; review: number; nokit: number }>(
      db.adminUrl,
      `select count(*)::int as total, count(*) filter (where needs_review)::int as review, count(*) filter (where core_kit_id is null)::int as nokit from asset_library.facility_details`,
    );
    assert.equal(quality.facilities, counts[0].total);
    assert.equal(quality.needs_review, counts[0].review);
    assert.equal(quality.no_kit_linked, counts[0].nokit);
  });

  test("limits: 429 with Retry-After for reads and for refused requests", async () => {
    let last = 0;
    let retry: string | null = null;
    for (let i = 0; i < 301; i++) {
      const res = await routes.fonts(call("/api/portal/v1/fonts", `Bearer ${TEST_TOKEN}`));
      last = res.status;
      retry = res.headers.get("retry-after");
      harness.dropAfter();
      if (i < 300) assert.equal(last, 200, `read ${i + 1}`);
    }
    assert.equal(last, 429);
    assert.ok(Number(retry) >= 1 && Number(retry) <= 60);

    resetLimits();
    const ip = "203.0.113.9";
    for (let i = 0; i < 20; i++) assert.equal((await routes.fonts(call("/api/portal/v1/fonts", "Bearer wrong", ip))).status, 401);
    harness.dropAfter();
    const blocked = await routes.fonts(call("/api/portal/v1/fonts", "Bearer wrong-again", ip));
    assert.equal(blocked.status, 429, "the 21st wrong token from the address");
    assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
    assert.equal((await routes.fonts(call("/api/portal/v1/fonts", `Bearer ${TEST_TOKEN}`, ip))).status, 200, "the right token still gets through");
    assert.equal((await routes.fonts(call("/api/portal/v1/fonts", "Bearer wrong", "203.0.113.10"))).status, 401);
    harness.dropAfter();
  });

  test("audit: service rows with endpoint and resource only; one denial per address; no token anywhere", async () => {
    // Rows queued by earlier tests (the limits test drops its answers before their rows are queued).
    await new Promise((resolve) => setTimeout(resolve, 50));
    await harness.flushAfter();
    const before = (await auditRows("portal.read")).length;
    await get("facility", `/api/portal/v1/facilities/${ids.linkedFacility}`, { id: ids.linkedFacility });
    await get("facilityLogos", `/api/portal/v1/facilities/${ids.linkedFacility}/logos`, { id: ids.linkedFacility });
    const rows = (await waitForRows("portal.read", before + 2)).slice(before);
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.actor_kind, "service");
      assert.equal(row.actor_email, "service:marketing-portal");
      assert.equal(row.actor_user_id, null);
      assert.equal(row.entity_type, "portal");
      assert.equal(row.entity_id, ids.linkedFacility);
      assert.deepEqual(Object.keys(row.after as Json).sort(), ["endpoint", "key_slot", "resource", "status"]);
    }
    assert.equal((rows[1].after as Json).endpoint, "facility_logos");

    const deniedBefore = (await auditRows("portal.denied")).length;
    const ip = "198.51.100.7";
    for (let i = 0; i < 3; i++) await get("facilities", "/api/portal/v1/facilities", { auth: `Bearer guess-${i}-${TEST_TOKEN}`, ip });
    const denied = (await waitForRows("portal.denied", deniedBefore + 1)).slice(deniedBefore);
    assert.equal(denied.length, 1);
    assert.deepEqual(denied[0].after, { endpoint: "facilities", refused: "invalid" });

    const all = await adminQuery<Json>(db.adminUrl, `select summary, before, after, entity_id from asset_library.audit_log where action like 'portal.%'`);
    const dump = JSON.stringify(all) + logLines.join("\n");
    for (const secret of [TEST_TOKEN, NEXT_TOKEN, CRON_TEST_SECRET, "guess-"]) assert.ok(!dump.includes(secret), `no ${secret.slice(0, 10)}…`);
    assert.doesNotMatch(dump, /api\/media\//);
  });

  test("audit: before the actor-kind migration the row is still written (as user)", async () => {
    await admin.query(`alter table asset_library.audit_log drop constraint audit_log_actor_kind_check`);
    await admin.query(`alter table asset_library.audit_log add constraint audit_log_actor_kind_check check (actor_kind in ('user', 'ai')) not valid`);
    try {
      const before = (await auditRows("portal.read")).length;
      await get("regions", "/api/portal/v1/regions");
      const rows = (await waitForRows("portal.read", before + 1)).slice(before);
      assert.equal(rows.length, 1);
      assert.equal(rows[0].actor_kind, "user");
      assert.equal(rows[0].actor_email, "service:marketing-portal");
    } finally {
      await applyMigrations(db.adminUrl, [MIGRATION]);
    }
  });

  test("migration: runs twice and only widens the check", async () => {
    const count = async () => (await adminQuery<{ n: number }>(db.adminUrl, `select count(*)::int as n from asset_library.audit_log`))[0].n;
    const n = await count();
    await applyMigrations(db.adminUrl, [MIGRATION]);
    await applyMigrations(db.adminUrl, [MIGRATION]);
    assert.equal(await count(), n);
    const [check] = await adminQuery<{ def: string }>(
      db.adminUrl,
      `select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'audit_log_actor_kind_check' and conrelid = 'asset_library.audit_log'::regclass`,
    );
    assert.match(check.def, /'user'.*'ai'.*'service'/);
    const grants = await adminQuery<{ privilege_type: string }>(
      db.adminUrl,
      `select privilege_type from information_schema.role_table_grants where table_schema = 'asset_library' and table_name = 'audit_log' and grantee = 'asset_library_app' order by 1`,
    );
    assert.deepEqual(grants.map((g) => g.privilege_type), ["INSERT", "SELECT"]);
  });

  test("proxy: the portal paths are public; the handlers still need the token", async () => {
    const { isPublicPath } = load<{ isPublicPath: (p: string) => boolean }>("lib/auth-rules.ts");
    for (const path of ["/api/portal/v1", "/api/portal/v1/facilities", `/api/portal/v1/kits/${ids.kit}/logos`]) assert.equal(isPublicPath(path), true, path);
    for (const path of ["/api/portal", "/api/portal/v2/facilities", "/api/portalx", "/api/portal/v1x", "/api/assets"]) assert.equal(isPublicPath(path), false, path);
    assert.equal((await get("index", "/api/portal/v1", { auth: null })).status, 401);
  });
});
