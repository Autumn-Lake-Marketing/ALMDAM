/**
 * Per-collection access, called directly (no browser): API routes, server pages, the staff layout,
 * the Library page and search, suggestions, the AI app (MCP) endpoint, and the public share page, on
 * a database built from every migration (lib/test-support/pg-harness.ts) as `asset_library_app`.
 * Faked: sign-in and Next's request helpers only (lib/test-support/route-harness.ts).
 *
 * What these prove:
 *   bug      Someone without View Collections sees no collection they were not added to: not on
 *            the Collections page (403), not by direct address (page or API), not in search cards,
 *            suggestions, Add to collection, or the AI app's tools. Before this change the Library
 *            page sent every collection name to Contributors for Add to collection.
 *   added    A person added to a collection opens it without View Collections, and only it.
 *            Viewer: open and download. Full access: add and remove files, rename, description,
 *            and share links, on that collection only; featuring, archiving, deleting, and who has
 *            access stay with admins. Everyone at an added facility opens it as a Viewer.
 *   limited  A collection set to "only people added to it" is invisible to View Collections alone
 *            (lists, search, suggestions, direct address, ZIP, links, bulk add, AI tools).
 *   admin    Only admins change who can see a collection. Deactivated accounts cannot be added;
 *            Guests can (batch 10-27b item 3; their rights are in lib/guest-share-routes.test.ts). Every change is in the append-only access log and in Activity, and applies on
 *            the person's next request (the access stamp changes, so an open tab refreshes).
 *   outside  Share links made on a limited collection still open for people outside ALMDAM.
 *   links    Outside upload links send files only into collections the person may add files to.
 *   schema   The migration is additive and safe to run twice; the app role cannot delete access
 *            rows or rewrite the log; deleting a collection removes its access rows.
 *   (Before the migration: lib/collection-access-premigration.test.ts.)
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, MIGRATIONS_DIR, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedUser, setSetting, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();
const MIGRATION = "20261028120000_collection_access.sql";

type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;
type PageFn = (props: Record<string, unknown>) => unknown;
type Person = SeedUser & { token: string };
type PageResult = "allowed" | "forbidden" | "notfound" | "signin";

const PEOPLE = [
  "admin",
  "approver",
  "vcViewer",
  "plainViewer",
  "plainContributor",
  "addedViewer",
  "fullContributor",
  "approverNoVc",
  "facilityPerson",
  "guest",
] as const;
type Who = (typeof PEOPLE)[number];

function digestOf(error: unknown): string {
  return String((error as { digest?: unknown })?.digest ?? "");
}

/** Every element in a returned tree whose props match (server components are not run). */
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

function hasComponent(node: unknown, name: string, seen = new WeakSet<object>()): boolean {
  if (!node || typeof node !== "object" || seen.has(node)) return false;
  seen.add(node);
  if (Array.isArray(node)) return node.some((child) => hasComponent(child, name, seen));
  const element = node as { type?: { name?: string }; props?: Record<string, unknown> };
  if (typeof element.type === "function" && element.type.name === name) return true;
  return element.props ? Object.values(element.props).some((value) => hasComponent(value, name, seen)) : false;
}

describe("per-collection access: direct calls", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const people = {} as Record<Who, Person>;
  const ids = {} as Record<string, string>;
  const routes = {} as Record<string, Record<string, Handler>>;
  const pages = {} as Record<string, { default: PageFn }>;
  let clearCaches: () => void;
  let createPersonalKey: (input: { userId: string; name: string; levels: string[]; expiresAt: Date | null }) => Promise<{ token: string }>;

  function as(who: Who | null) {
    harness.signInAs(who ? { id: people[who].id, email: people[who].email } : null);
  }

  /** Reads a response. Work queued with after() is dropped, unless `keep` (then run it: Activity rows). */
  async function call(res: Response, keep = false): Promise<{ status: number; json: Record<string, unknown> }> {
    const type = res.headers.get("content-type") ?? "";
    let json: Record<string, unknown> = {};
    if (type.includes("application/json")) json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    else await res.body?.cancel().catch(() => undefined);
    if (keep) await settle();
    else harness.dropAfter();
    return { status: res.status, json };
  }

  async function page(name: string, path: string, props: Record<string, unknown> = {}): Promise<{ result: PageResult; element: unknown }> {
    setRequestPath(path);
    try {
      const element = await pages[name].default({ params: Promise.resolve({}), searchParams: Promise.resolve({}), ...props });
      harness.dropAfter();
      return { result: "allowed", element };
    } catch (error) {
      harness.dropAfter();
      const digest = digestOf(error);
      if (digest.includes("403")) return { result: "forbidden", element: null };
      if (digest.includes("404")) return { result: "notfound", element: null };
      if (digest.includes("/login")) return { result: "signin", element: null };
      throw error;
    }
  }

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 30));
    await harness.flushAfter();
  }

  async function mcp(who: Who, method: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
    const res = await routes.mcp.POST(
      jsonRequest("/api/mcp", "POST", { jsonrpc: "2.0", id: 1, method, params: body }, {
        authorization: `Bearer ${people[who].token}`,
        accept: "application/json, text/event-stream",
      }),
    );
    const text = await res.text();
    harness.dropAfter();
    return res.status === 200 ? (JSON.parse(text) as Record<string, unknown>) : { status: res.status };
  }

  async function tool(who: Who, name: string, args: Record<string, unknown> = {}): Promise<{ refused: boolean; data: Record<string, unknown> | null; text: string }> {
    const parsed = (await mcp(who, "tools/call", { name, arguments: args })) as { result?: { isError?: boolean; content?: { type: string; text?: string }[] }; error?: unknown };
    const text = parsed.result?.content?.find((item) => item.type === "text")?.text ?? "";
    let data: Record<string, unknown> | null = null;
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {
      data = null;
    }
    return { refused: Boolean(parsed.error) || parsed.result?.isError === true, data, text };
  }

  async function toolNames(who: Who): Promise<string[]> {
    const parsed = (await mcp(who, "tools/list", {})) as { result?: { tools?: { name: string }[] } };
    return (parsed.result?.tools ?? []).map((entry) => entry.name);
  }

  async function accessChange(body: Record<string, unknown>, who: Who = "admin", collection = ids.limited) {
    as(who);
    return call(await routes.access.POST(jsonRequest(`/api/collections/${collection}/access`, "POST", body), params({ id: collection })), true);
  }

  async function stamp(who: Who): Promise<string> {
    as(who);
    const { json } = await call(await routes.accountAccess.GET(jsonRequest("/api/account/access", "GET")));
    return String(json.stamp);
  }

  /** The collections each surface shows this person, as ids (null when the surface refuses them). */
  async function surfaces(who: Who) {
    as(who);
    const list = await call(await routes.collections.GET(jsonRequest("/api/collections", "GET")));
    const apiList = list.status === 200 ? ((list.json.collections as { id: string }[]) ?? []).map((row) => row.id).sort() : null;
    as(who);
    const listPage = await page("collections", "/collections");
    const pageIds =
      listPage.result === "allowed"
        ? [...new Set(findProps(listPage.element, (props) => typeof props.href === "string" && /^\/collections\/[0-9a-f-]{36}$/.test(String(props.href))).map((props) => String(props.href).slice(13)))]
            .filter((id) => id !== ids.archived)
            .sort()
        : null;
    as(who);
    const library = await call(await routes.library.GET(jsonRequest("/api/library?q=harbor", "GET")));
    const cards = ((library.json.collections as { id: string }[]) ?? []).map((card) => card.id).sort();
    return { apiList, pageIds, cards };
  }

  before(async () => {
    assert.ok(migrationFiles().includes(MIGRATION));
    db = await createTestDatabase("almdam_t_collection_access");
    await applyMigrations(db.adminUrl, migrationFiles());
    // Safe to run twice.
    await applyMigrations(db.adminUrl, [MIGRATION]);
    admin = new Pool({ connectionString: db.adminUrl });
    harness = installRouteHarness(db.appUrl);
    ({ createPersonalKey } = load<{ createPersonalKey: typeof createPersonalKey }>("lib/ai-connections.ts"));
    await setSetting(admin, "ai_connector_enabled", true);

    ids.riverside = (
      await admin.query<{ id: string }>(
        `insert into asset_library.facilities (name) values ('Riverside Test Facility') on conflict (name) do update set name = excluded.name returning id::text as id`,
      )
    ).rows[0].id;
    const roles: Record<Who, SeedUser["role"]> = {
      admin: "admin",
      approver: "approver",
      vcViewer: "viewer",
      plainViewer: "viewer",
      plainContributor: "contributor",
      addedViewer: "viewer",
      fullContributor: "contributor",
      approverNoVc: "approver",
      facilityPerson: "viewer",
      guest: "guest",
    };
    for (const who of PEOPLE) {
      const user = await seedUser(admin, `${who.toLowerCase()}.${randomUUID().slice(0, 6)}@autumnhc.net`, roles[who]);
      await admin.query(`update asset_library.app_users set display_name = $2 where id = $1`, [user.id, `${who} Person`]);
      let token = "";
      if (roles[who] !== "guest") {
        await admin.query(`insert into asset_library.ai_user_overrides (user_id, max_level) values ($1, 'admin')`, [user.id]);
        token = (await createPersonalKey({ userId: user.id, name: `t ${who}`, levels: ["read", "contribute", "review", "admin"], expiresAt: null })).token;
      }
      people[who] = { ...user, token };
    }
    await admin.query(
      `insert into asset_library.user_access_grants (user_id, capability, effect, updated_by_email) values ($1, 'collections', 'add', 'seed@test'), ($2, 'collections', 'remove', 'seed@test')`,
      [people.vcViewer.id, people.approverNoVc.id],
    );
    await admin.query(`update asset_library.app_users set facility_id = $2 where id = $1`, [people.facilityPerson.id, ids.riverside]);
    ids.deactivated = (await seedUser(admin, `gone.${randomUUID().slice(0, 6)}@autumnhc.net`, "viewer")).id;
    await admin.query(`update asset_library.app_users set active = false where id = $1`, [ids.deactivated]);

    ids.openFile = await seedAsset(admin, { filename: "harbor-open-1.jpg" });
    ids.limitedFile = await seedAsset(admin, { filename: "harbor-board-1.jpg" });
    ids.spareFile = await seedAsset(admin, { filename: "harbor-spare.jpg" });
    const collection = async (name: string, extra = "") =>
      (await admin.query<{ id: string }>(`insert into asset_library.collections (name${extra ? ", archived_at" : ""}) values ($1${extra ? ", now()" : ""}) returning id::text as id`, [name])).rows[0].id;
    ids.open = await collection("Harbor Open House");
    ids.limited = await collection("Harbor Board Photos");
    ids.archived = await collection("Harbor Archive", "archived");
    await admin.query(`insert into asset_library.collection_assets (collection_id, asset_id, position) values ($1, $2, 0), ($3, $4, 0)`, [
      ids.open,
      ids.openFile,
      ids.limited,
      ids.limitedFile,
    ]);
    // A Guest added with Full access (batch 10-27b item 3: Guests count, see lib/guest-share-routes.test.ts).
    await admin.query(
      `insert into asset_library.collection_members (collection_id, user_id, level, updated_by_email) values ($1, $2, 'full', 'seed@test')`,
      [ids.limited, people.guest.id],
    );

    routes.collections = load("app/api/collections/route.ts");
    routes.collection = load("app/api/collections/[id]/route.ts");
    routes.collectionAssets = load("app/api/collections/[id]/assets/route.ts");
    routes.gallery = load("app/api/collections/[id]/share/route.ts");
    routes.shares = load("app/api/libraries/[id]/shares/route.ts");
    routes.zip = load("app/api/collections/[id]/zip/route.ts");
    routes.access = load("app/api/collections/[id]/access/route.ts");
    routes.accessPeople = load("app/api/collections/[id]/access/people/route.ts");
    routes.library = load("app/api/library/route.ts");
    routes.suggest = load("app/api/search/suggest/route.ts");
    routes.bulk = load("app/api/assets/bulk/route.ts");
    routes.links = load("app/api/links/route.ts");
    routes.link = load("app/api/links/[id]/route.ts");
    routes.accountAccess = load("app/api/account/access/route.ts");
    routes.mcp = load("app/api/mcp/route.ts");
    pages.collections = load("app/(staff)/collections/page.tsx");
    pages.collection = load("app/(staff)/collections/[id]/page.tsx");
    pages.edit = load("app/(staff)/collections/[id]/edit/page.tsx");
    pages.library = load("app/(staff)/page.tsx");
    pages.share = load("app/s/[token]/page.tsx");
    pages.layout = load("app/(staff)/layout.tsx");
    const suggest = load<{ clearSuggestCache: () => void }>("lib/search-suggest.ts");
    clearCaches = () => suggest.clearSuggestCache();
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

  test("schema: additive, idempotent, app role cannot delete access rows or rewrite the log", async () => {
    // Grants and revokes aside (they name privileges such as delete and truncate), nothing is destructive.
    const sql = readFileSync(`${MIGRATIONS_DIR}/${MIGRATION}`, "utf8")
      .replace(/--.*$/gm, "")
      .replace(/^\s*(grant|revoke)\b.*$/gim, "");
    assert.doesNotMatch(sql, /\b(drop|truncate|rename)\b/i, "nothing destructive");
    assert.doesNotMatch(sql, /\bdelete\s+from\b/i, "no rows deleted");
    const [column] = await adminQuery<{ column_default: string; is_nullable: string }>(
      db.adminUrl,
      `select column_default, is_nullable from information_schema.columns where table_schema = 'asset_library' and table_name = 'collections' and column_name = 'visibility'`,
    );
    assert.deepEqual(column, { column_default: "'everyone'::text", is_nullable: "NO" });
    const grants = await adminQuery<{ table_name: string; privilege_type: string }>(
      db.adminUrl,
      `select table_name, privilege_type from information_schema.role_table_grants
        where grantee = 'asset_library_app' and table_name in ('collection_members', 'collection_facility_access', 'collection_access_events')
        order by 1, 2`,
    );
    const by = (table: string) => grants.filter((row) => row.table_name === table).map((row) => row.privilege_type).sort();
    assert.deepEqual(by("collection_members"), ["INSERT", "SELECT", "UPDATE"]);
    assert.deepEqual(by("collection_facility_access"), ["INSERT", "SELECT", "UPDATE"]);
    assert.deepEqual(by("collection_access_events"), ["INSERT", "SELECT"]);
    const outsiders = await adminQuery<{ n: number }>(
      db.adminUrl,
      `select count(*)::int as n from information_schema.role_table_grants
        where grantee in ('anon', 'authenticated', 'PUBLIC') and table_name in ('collection_members', 'collection_facility_access', 'collection_access_events')`,
    );
    assert.equal(outsiders[0].n, 0);
    const rls = await adminQuery<{ relname: string; relrowsecurity: boolean }>(
      db.adminUrl,
      `select relname, relrowsecurity from pg_class where relname in ('collection_members', 'collection_facility_access', 'collection_access_events') order by 1`,
    );
    assert.ok(rls.length === 3 && rls.every((row) => row.relrowsecurity));
    const app = new Pool({ connectionString: db.appUrl });
    try {
      await assert.rejects(app.query(`delete from asset_library.collection_members`), /permission denied/);
      await app.query(
        `insert into asset_library.collection_access_events (actor_email, collection_id, change, previous_value, value) values ('t@test', $1, 'visibility', 'everyone', 'everyone')`,
        [ids.open],
      );
      await assert.rejects(app.query(`update asset_library.collection_access_events set value = 'members'`), /permission denied|append-only/);
      await assert.rejects(admin.query(`update asset_library.collection_access_events set value = 'members'`), /append-only/);
      await assert.rejects(admin.query(`update asset_library.collections set visibility = 'nobody' where id = $1`, [ids.open]), /collections_visibility_check/);
    } finally {
      await app.end();
    }
  });

  test("before anyone is added, nothing changed: View Collections sees every open collection, others see none", async () => {
    for (const who of ["approver", "vcViewer"] as const) {
      const seen = await surfaces(who);
      assert.deepEqual(seen.apiList, [ids.limited, ids.open].sort(), who);
      assert.deepEqual(seen.pageIds, [ids.limited, ids.open].sort(), who);
    }
  });

  test("admins limit a collection, add people and a facility; deactivated accounts are refused; every change is logged", async () => {
    let res = await accessChange({ action: "visibility", visibility: "members" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal(res.json.changed, true);
    // Saving the same thing again changes nothing and logs nothing.
    res = await accessChange({ action: "visibility", visibility: "members" });
    assert.equal(res.json.changed, false);

    assert.equal((await accessChange({ action: "person", user_id: people.addedViewer.id, level: "viewer" })).status, 200);
    assert.equal((await accessChange({ action: "person", user_id: people.fullContributor.id, level: "viewer" })).status, 200);
    assert.equal((await accessChange({ action: "person", user_id: people.fullContributor.id, level: "full" })).status, 200);
    assert.equal((await accessChange({ action: "facility", facility_id: ids.riverside, level: "viewer" })).status, 200);
    // Someone whose View Collections was taken away can still be added to one collection.
    assert.equal((await accessChange({ action: "person", user_id: people.approverNoVc.id, level: "viewer" }, "admin", ids.open)).status, 200);

    // A Guest can be added now; saving the level they already have changes nothing.
    const guest = await accessChange({ action: "person", user_id: people.guest.id, level: "full" });
    assert.equal(guest.status, 200, JSON.stringify(guest.json));
    assert.equal(guest.json.changed, false);
    const gone = await accessChange({ action: "person", user_id: ids.deactivated, level: "viewer" });
    assert.equal(gone.status, 400);
    assert.match(String(gone.json.error), /deactivated/);
    assert.equal((await accessChange({ action: "person", user_id: randomUUID(), level: "viewer" })).status, 404);
    assert.equal((await accessChange({ action: "person", user_id: people.addedViewer.id, level: "owner" })).status, 400);
    assert.equal((await accessChange({ action: "facility", facility_id: ids.riverside, level: "full" })).status, 400, "facilities are Viewer only");

    await settle();
    const events = await adminQuery<{ change: string; subject_user_id: string | null; previous_value: string; value: string; actor_email: string }>(
      db.adminUrl,
      `select change, subject_user_id::text as subject_user_id, previous_value, value, actor_email
         from asset_library.collection_access_events where collection_id = $1 order by id`,
      [ids.limited],
    );
    assert.deepEqual(
      events.map((row) => [row.change, row.subject_user_id, row.previous_value, row.value]),
      [
        ["visibility", null, "everyone", "members"],
        ["person", people.addedViewer.id, "none", "viewer"],
        ["person", people.fullContributor.id, "none", "viewer"],
        ["person", people.fullContributor.id, "viewer", "full"],
        ["facility", null, "none", "viewer"],
      ],
    );
    assert.ok(events.every((row) => row.actor_email === people.admin.email));
    const activity = await adminQuery<{ summary: string }>(
      db.adminUrl,
      `select summary from asset_library.audit_log where action = 'collection.access_change' and entity_id = $1 order by occurred_at, id`,
      [ids.limited],
    );
    assert.equal(activity.length, 5);
    assert.match(activity[0].summary, /Only people added to it/);
    assert.match(activity[3].summary, /Full access/);

    // The panel's state says who has access.
    as("admin");
    const state = await call(await routes.access.GET(jsonRequest(`/api/collections/${ids.limited}/access`, "GET"), params({ id: ids.limited })));
    const access = state.json.access as {
      visibility: string;
      members: { userId: string; level: string; counts: boolean }[];
      facilities: { facilityId: string; people: number }[];
      events: unknown[];
    };
    assert.equal(access.visibility, "members");
    assert.deepEqual(
      access.members.map((member) => [member.userId, member.level, member.counts]).sort(),
      [
        [people.addedViewer.id, "viewer", true],
        [people.fullContributor.id, "full", true],
        // A Guest on the collection counts (batch 10-27b item 3).
        [people.guest.id, "full", true],
      ].sort(),
    );
    assert.deepEqual(access.facilities.map((row) => [row.facilityId, row.people]), [[ids.riverside, 1]]);
    assert.ok(access.events.length >= 5);
    // People search for the picker: by display name, Guests included, never someone already on it.
    as("admin");
    const found = await call(await routes.accessPeople.GET(jsonRequest(`/api/collections/${ids.limited}/access/people?q=plainviewer`, "GET"), params({ id: ids.limited })));
    assert.deepEqual((found.json.people as { id: string }[]).map((person) => person.id), [people.plainViewer.id]);
    as("admin");
    const guests = await call(await routes.accessPeople.GET(jsonRequest(`/api/collections/${ids.limited}/access/people?q=guest`, "GET"), params({ id: ids.limited })));
    assert.deepEqual(guests.json.people, [], "the Guest is already on this collection");
    as("admin");
    const guestsElsewhere = await call(await routes.accessPeople.GET(jsonRequest(`/api/collections/${ids.open}/access/people?q=guest`, "GET"), params({ id: ids.open })));
    assert.deepEqual((guestsElsewhere.json.people as { id: string; role: string }[]).map((person) => [person.id, person.role]), [[people.guest.id, "guest"]]);
  });

  test("only admins change access: everyone else is refused (or sees no such collection)", async () => {
    for (const who of ["approver", "fullContributor", "addedViewer", "vcViewer"] as const) {
      const res = await accessChange({ action: "person", user_id: people.plainViewer.id, level: "full" }, who);
      assert.ok(res.status === 403 || res.status === 404, `${who}: ${res.status}`);
      as(who);
      const state = await call(await routes.access.GET(jsonRequest(`/api/collections/${ids.limited}/access`, "GET"), params({ id: ids.limited })));
      assert.ok(state.status === 403 || state.status === 404, `${who} GET: ${state.status}`);
    }
    // The approver sees the open collection (View Collections) but still cannot change who sees it.
    assert.equal((await accessChange({ action: "visibility", visibility: "members" }, "approver", ids.open)).status, 403);
    assert.equal((await accessChange({ action: "visibility", visibility: "members" }, "plainViewer", ids.open)).status, 403);
  });

  test("the bug: without View Collections you see only what you were added to, on every surface", async () => {
    const expected: Record<Who, string[] | null> = {
      admin: [ids.limited, ids.open],
      approver: [ids.open],
      vcViewer: [ids.open],
      plainViewer: null,
      plainContributor: null,
      addedViewer: [ids.limited],
      fullContributor: [ids.limited],
      approverNoVc: [ids.open],
      facilityPerson: [ids.limited],
      // Added with Full access: only that collection (batch 10-27b item 3).
      guest: [ids.limited],
    };
    for (const who of PEOPLE) {
      const want = expected[who] ? [...expected[who]!].sort() : null;
      const seen = await surfaces(who);
      assert.deepEqual(seen.apiList, want, `${who}: GET /api/collections`);
      assert.deepEqual(seen.pageIds, want, `${who}: Collections page`);
      assert.deepEqual(seen.cards, want ?? [], `${who}: collection cards in Library search`);
      for (const [name, id] of [["open", ids.open], ["limited", ids.limited], ["archived", ids.archived]] as const) {
        const visible = name === "archived" ? who === "admin" : Boolean(want?.includes(id));
        as(who);
        const api = await call(await routes.collection.GET(jsonRequest(`/api/collections/${id}`, "GET"), params({ id })));
        assert.equal(api.status, visible ? 200 : want ? 404 : 403, `${who}: GET /api/collections/${name}`);
        as(who);
        const detail = await page("collection", `/collections/${id}`, { params: Promise.resolve({ id }) });
        assert.equal(detail.result, visible ? "allowed" : want ? "notfound" : "forbidden", `${who}: /collections/${name}`);
        as(who);
        const zip = await call(await routes.zip.GET(jsonRequest(`/api/collections/${id}/zip`, "GET"), params({ id })));
        assert.equal(zip.status, visible ? 200 : want ? 404 : 403, `${who}: ZIP of ${name}`);
      }
    }
  });

  test("the bug: suggestions and Add to collection never name a collection you cannot reach", async () => {
    const names = async (who: Who) => {
      clearCaches();
      as(who);
      const { json } = await call(await routes.suggest.GET(jsonRequest("/api/search/suggest?q=harbor%20bo", "GET")));
      return (json.suggestions as string[]).filter((text) => /harbor board photos/i.test(text));
    };
    for (const who of ["admin", "addedViewer", "fullContributor", "facilityPerson", "guest"] as const) assert.equal((await names(who)).length, 1, who);
    for (const who of ["approver", "vcViewer", "plainViewer", "plainContributor", "approverNoVc"] as const) assert.deepEqual(await names(who), [], who);

    // Add to collection on the Library page: only collections the person may add files to.
    const addable = async (who: Who) => {
      as(who);
      setRequestPath("/");
      const outer = (await pages.library.default({ searchParams: Promise.resolve({}) })) as { props: { children: { type: (p: unknown) => Promise<{ props: { collections: { id: string; name: string }[] } }>; props: unknown } } };
      const element = await outer.props.children.type(outer.props.children.props);
      harness.dropAfter();
      return element.props.collections.map((row) => row.id).sort();
    };
    assert.deepEqual(await addable("plainContributor"), [], "a Contributor without View Collections is offered no collection (before: every one)");
    assert.deepEqual(await addable("fullContributor"), [ids.limited]);
    assert.deepEqual(await addable("addedViewer"), [], "Viewer level cannot add files");
    assert.deepEqual(await addable("approver"), [ids.open]);
    assert.deepEqual(await addable("admin"), [ids.limited, ids.open].sort());
    as("fullContributor");
    const listed = await call(await routes.collections.GET(jsonRequest("/api/collections?can=add", "GET")));
    assert.deepEqual((listed.json.collections as { id: string }[]).map((row) => row.id), [ids.limited]);
  });

  test("the bug: the AI app lists and opens only reachable collections", async () => {
    for (const who of ["plainViewer", "plainContributor"] as const) {
      assert.ok(!(await toolNames(who)).includes("list_collections"), `${who}: no collection tools`);
    }
    for (const [who, want] of [
      ["addedViewer", [ids.limited]],
      ["fullContributor", [ids.limited]],
      ["approver", [ids.open]],
      ["admin", [ids.limited, ids.open]],
    ] as const) {
      assert.ok((await toolNames(who)).includes("list_collections"), who);
      const listed = await tool(who, "list_collections");
      assert.equal(listed.refused, false, listed.text);
      assert.deepEqual(((listed.data?.collections ?? []) as { id: string }[]).map((row) => row.id).sort(), [...want].sort(), who);
      for (const id of [ids.open, ids.limited]) {
        const opened = await tool(who, "get_collection", { collection_id: id });
        assert.equal(opened.refused, !(want as readonly string[]).includes(id), `${who} get_collection`);
        if (opened.refused) assert.match(opened.text, /No collection has that id/);
      }
      const search = await tool(who, "search_library", { query: "harbor" });
      assert.deepEqual(((search.data?.collections ?? []) as { id: string }[]).map((row) => row.id).sort(), [...want].sort(), `${who} search_library`);
    }
    // Share-link tools: the approver cannot even see the limited collection; the Full member can.
    const approverLinks = await tool("approver", "list_share_links", { collection_id: ids.limited });
    assert.equal(approverLinks.refused, true);
    assert.match(approverLinks.text, /No collection has that id/);
  });

  test("Viewer level: open and download only", async () => {
    as("addedViewer");
    assert.equal((await page("collection", `/collections/${ids.limited}`, { params: Promise.resolve({ id: ids.limited }) })).result, "allowed");
    as("addedViewer");
    assert.equal((await page("edit", `/collections/${ids.limited}/edit`, { params: Promise.resolve({ id: ids.limited }) })).result, "forbidden");
    const checks: [string, () => Promise<Response>][] = [
      ["add a file", () => routes.collectionAssets.POST(jsonRequest(`/api/collections/${ids.limited}/assets`, "POST", { asset_id: ids.spareFile }), params({ id: ids.limited }))],
      ["remove a file", () => routes.collectionAssets.DELETE(jsonRequest(`/api/collections/${ids.limited}/assets?asset_id=${ids.limitedFile}`, "DELETE"), params({ id: ids.limited }))],
      ["rename", () => routes.collection.PATCH(jsonRequest(`/api/collections/${ids.limited}`, "PATCH", { name: "Hijacked" }), params({ id: ids.limited }))],
      ["make a share link", () => routes.shares.POST(jsonRequest(`/api/libraries/${ids.limited}/shares`, "POST", { access_mode: "full" }), params({ id: ids.limited }))],
      ["make a gallery link", () => routes.gallery.POST(jsonRequest(`/api/collections/${ids.limited}/share`, "POST", {}), params({ id: ids.limited }))],
      ["bulk add", () => routes.bulk.POST(jsonRequest("/api/assets/bulk", "POST", { action: "add_to_collection", ids: [ids.spareFile], collection_id: ids.limited }))],
    ];
    for (const [label, run] of checks) {
      as("addedViewer");
      const res = await call(await run());
      assert.equal(res.status, 403, `${label}: ${res.status} ${JSON.stringify(res.json)}`);
    }
    const [row] = await adminQuery<{ name: string; n: number }>(
      db.adminUrl,
      `select c.name, (select count(*)::int from asset_library.collection_assets ca where ca.collection_id = c.id) as n from asset_library.collections c where c.id = $1`,
      [ids.limited],
    );
    assert.deepEqual(row, { name: "Harbor Board Photos", n: 1 }, "nothing changed");
  });

  test("Full access: change that one collection and its links, never admin-only parts", async () => {
    as("fullContributor");
    const edit = await page("edit", `/collections/${ids.limited}/edit`, { params: Promise.resolve({ id: ids.limited }) });
    assert.equal(edit.result, "allowed");
    assert.equal(hasComponent(edit.element, "CollectionDangerZone"), false, "no archive or delete");
    assert.equal(hasComponent(edit.element, "CollectionAccessPanel"), false, "no Access panel");
    assert.equal(findProps(edit.element, (props) => props.canFeature === false).length, 1, "no Featured box");
    as("fullContributor");
    assert.equal((await page("edit", `/collections/${ids.open}/edit`, { params: Promise.resolve({ id: ids.open }) })).result, "notfound");

    as("fullContributor");
    assert.equal((await call(await routes.collection.PATCH(jsonRequest(`/api/collections/${ids.limited}`, "PATCH", { name: "Harbor Board Photos 2026", description: "Board meeting" }), params({ id: ids.limited })))).status, 200);
    as("fullContributor");
    assert.equal((await call(await routes.collection.PATCH(jsonRequest(`/api/collections/${ids.limited}`, "PATCH", { featured: true }), params({ id: ids.limited })))).status, 403);
    as("fullContributor");
    assert.equal((await call(await routes.collectionAssets.POST(jsonRequest(`/api/collections/${ids.limited}/assets`, "POST", { asset_id: ids.spareFile }), params({ id: ids.limited })))).status, 200);
    as("fullContributor");
    assert.equal((await call(await routes.collectionAssets.DELETE(jsonRequest(`/api/collections/${ids.limited}/assets?asset_id=${ids.spareFile}`, "DELETE"), params({ id: ids.limited })))).status, 200);
    as("fullContributor");
    const bulk = await call(await routes.bulk.POST(jsonRequest("/api/assets/bulk", "POST", { action: "add_to_collection", ids: [ids.spareFile], collection_id: ids.limited })));
    assert.equal(bulk.status, 200, JSON.stringify(bulk.json));
    assert.deepEqual(bulk.json.ok, [ids.spareFile]);
    as("fullContributor");
    const share = await call(await routes.shares.POST(jsonRequest(`/api/libraries/${ids.limited}/shares`, "POST", { access_mode: "full" }), params({ id: ids.limited })));
    assert.equal(share.status, 200, JSON.stringify(share.json));
    ids.shareToken = String((share.json.link as { token: string }).token);
    as("fullContributor");
    const gallery = await call(await routes.gallery.POST(jsonRequest(`/api/collections/${ids.limited}/share`, "POST", {}), params({ id: ids.limited })));
    assert.equal(gallery.status, 200, JSON.stringify(gallery.json));
    // On a collection they are not on, nothing.
    for (const run of [
      () => routes.collection.PATCH(jsonRequest(`/api/collections/${ids.open}`, "PATCH", { name: "x" }), params({ id: ids.open })),
      () => routes.shares.POST(jsonRequest(`/api/libraries/${ids.open}/shares`, "POST", { access_mode: "full" }), params({ id: ids.open })),
      () => routes.bulk.POST(jsonRequest("/api/assets/bulk", "POST", { action: "add_to_collection", ids: [ids.spareFile], collection_id: ids.open })),
    ]) {
      as("fullContributor");
      assert.equal((await call(await run())).status, 404);
    }
    const [row] = await adminQuery<{ name: string; featured: boolean }>(db.adminUrl, `select name, featured from asset_library.collections where id = $1`, [ids.limited]);
    assert.deepEqual(row, { name: "Harbor Board Photos 2026", featured: false });
  });

  test("View Collections alone keeps its old rights on open collections and none on limited ones", async () => {
    as("approver");
    const share = await call(await routes.shares.POST(jsonRequest(`/api/libraries/${ids.open}/shares`, "POST", { access_mode: "full" }), params({ id: ids.open })));
    assert.equal(share.status, 200, "approvers still make links on open collections");
    as("approver");
    assert.equal((await call(await routes.bulk.POST(jsonRequest("/api/assets/bulk", "POST", { action: "add_to_collection", ids: [ids.spareFile], collection_id: ids.open })))).status, 200);
    as("approver");
    assert.equal((await call(await routes.collection.PATCH(jsonRequest(`/api/collections/${ids.open}`, "PATCH", { name: "Renamed" }), params({ id: ids.open })))).status, 403, "renaming needs Full access");
    as("approver");
    assert.equal((await page("edit", `/collections/${ids.open}/edit`, { params: Promise.resolve({ id: ids.open }) })).result, "forbidden");
    for (const run of [
      () => routes.shares.POST(jsonRequest(`/api/libraries/${ids.limited}/shares`, "POST", { access_mode: "full" }), params({ id: ids.limited })),
      () => routes.gallery.POST(jsonRequest(`/api/collections/${ids.limited}/share`, "POST", {}), params({ id: ids.limited })),
      () => routes.collectionAssets.POST(jsonRequest(`/api/collections/${ids.limited}/assets`, "POST", { asset_id: ids.openFile }), params({ id: ids.limited })),
      () => routes.bulk.POST(jsonRequest("/api/assets/bulk", "POST", { action: "add_to_collection", ids: [ids.openFile], collection_id: ids.limited })),
    ]) {
      as("approver");
      assert.equal((await call(await run())).status, 404);
    }
    // Outside upload links send files only into collections the person may add files to.
    as("approver");
    const link = await call(await routes.links.POST(jsonRequest("/api/links", "POST", { name: "Harbor drop", collection_ids: [ids.limited] })));
    assert.equal(link.status, 403);
    as("admin");
    assert.equal((await call(await routes.links.POST(jsonRequest("/api/links", "POST", { name: "Harbor drop", collection_ids: [ids.limited] })))).status, 200);
  });

  test("outside share links on a limited collection still open for people outside ALMDAM", async () => {
    as(null);
    setRequestPath(`/s/${ids.shareToken}`);
    const element = await pages.share.default({ params: Promise.resolve({ token: ids.shareToken }) });
    harness.dropAfter();
    const galleries = findProps(element, (props) => Array.isArray(props.assets));
    assert.equal(galleries.length, 1, "the gallery renders");
    assert.deepEqual(((galleries[0].assets as { id: string }[]) ?? []).map((asset) => asset.id).sort(), [ids.limitedFile, ids.spareFile].sort());
  });

  test("link tokens and files a member could not open never reach them", async () => {
    // Gallery links (with tokens) only for people who may manage links on the collection.
    as("addedViewer");
    const viewer = await call(await routes.collection.GET(jsonRequest(`/api/collections/${ids.limited}`, "GET"), params({ id: ids.limited })));
    assert.equal(viewer.status, 200);
    assert.deepEqual((viewer.json.collection as { share_links?: unknown[] }).share_links ?? [], [], "a Viewer gets no link tokens");
    as("fullContributor");
    const full = await call(await routes.collection.GET(jsonRequest(`/api/collections/${ids.limited}`, "GET"), params({ id: ids.limited })));
    assert.equal(((full.json.collection as { share_links: unknown[] }).share_links ?? []).length, 1, "Full access sees the gallery link");

    // A file that went back to Pending is listed only for people who could open it.
    const pending = await seedAsset(admin, { filename: "harbor-board-pending.jpg", status: "pending" });
    await admin.query(`insert into asset_library.collection_assets (collection_id, asset_id, position) values ($1, $2, 9)`, [ids.limited, pending]);
    const listed = async (who: Who) => {
      as(who);
      const api = await call(await routes.collection.GET(jsonRequest(`/api/collections/${ids.limited}`, "GET"), params({ id: ids.limited })));
      const apiIds = ((api.json.collection as { assets: { id: string }[] }).assets ?? []).map((asset) => asset.id);
      as(who);
      const pageView = await page("collection", `/collections/${ids.limited}`, { params: Promise.resolve({ id: ids.limited }) });
      const grid = findProps(pageView.element, (props) => Array.isArray(props.assets))[0];
      const pageIds = ((grid?.assets ?? []) as { id: string }[]).map((asset) => asset.id);
      const opened = await tool(who, "get_collection", { collection_id: ids.limited });
      const toolIds = ((opened.data?.files ?? []) as { id: string }[]).map((file) => file.id);
      return { api: apiIds.includes(pending), page: pageIds.includes(pending), tool: toolIds.includes(pending) };
    };
    assert.deepEqual(await listed("addedViewer"), { api: false, page: false, tool: false });
    assert.deepEqual(await listed("fullContributor"), { api: false, page: false, tool: false });
    assert.deepEqual(await listed("admin"), { api: true, page: true, tool: true });
    // Nor can a Full member attach a file they could not open.
    const other = await seedAsset(admin, { filename: "harbor-other-pending.jpg", status: "pending" });
    as("fullContributor");
    assert.equal((await call(await routes.collectionAssets.POST(jsonRequest(`/api/collections/${ids.limited}/assets`, "POST", { asset_id: other }), params({ id: ids.limited })))).status, 404);
    await admin.query(`delete from asset_library.collection_assets where asset_id = $1`, [pending]);
  });

  test("Featured stays with admins, on create as on edit", async () => {
    as("approver");
    assert.equal((await call(await routes.collections.POST(jsonRequest("/api/collections", "POST", { name: "Harbor Featured Try", featured: true })))).status, 403);
    as("approver");
    assert.equal((await call(await routes.collections.POST(jsonRequest("/api/collections", "POST", { name: "Harbor Plain" })))).status, 200);
    as("admin");
    assert.equal((await call(await routes.collections.POST(jsonRequest("/api/collections", "POST", { name: "Harbor Featured", featured: true })))).status, 200);
  });

  test("upload links never name a collection the person cannot see, and saving keeps it on the link", async () => {
    const [link] = await adminQuery<{ id: string }>(db.adminUrl, `select id::text as id from asset_library.upload_links where name = 'Harbor drop'`);
    const listed = await tool("approver", "list_upload_links", {});
    assert.equal(listed.refused, false, listed.text);
    const mine = ((listed.data?.links ?? []) as { name: string; collections: string[]; other_collections?: number }[]).find((row) => row.name === "Harbor drop");
    assert.ok(mine);
    assert.deepEqual(mine.collections, []);
    assert.equal(mine.other_collections, 1);
    assert.doesNotMatch(listed.text, /Harbor Board Photos/);
    // The approver adds the open collection; the limited one they cannot see stays.
    as("approver");
    const saved = await call(await routes.link.PATCH(jsonRequest(`/api/links/${link.id}`, "PATCH", { collection_ids: [ids.open] }), params({ id: link.id })));
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    const kept = await adminQuery<{ collection_id: string }>(
      db.adminUrl,
      `select collection_id::text as collection_id from asset_library.upload_link_collections where upload_link_id = $1 order by 1`,
      [link.id],
    );
    assert.deepEqual(kept.map((row) => row.collection_id).sort(), [ids.limited, ids.open].sort());
  });

  test("the tab and the access stamp follow a change at once; removing ends access on the next request", async () => {
    // Collections tab for someone added without View Collections, not for someone with neither.
    const navFor = async (who: Who) => {
      as(who);
      setRequestPath("/");
      const element = await pages.layout.default({ children: null });
      harness.dropAfter();
      const nav = findProps(element, (props) => Array.isArray(props.items))[0];
      return ((nav?.items ?? []) as { href: string }[]).map((item) => item.href);
    };
    assert.ok((await navFor("addedViewer")).includes("/collections"));
    assert.ok((await navFor("facilityPerson")).includes("/collections"));
    assert.ok(!(await navFor("plainViewer")).includes("/collections"));

    const before = await stamp("addedViewer");
    assert.equal((await accessChange({ action: "person", user_id: people.addedViewer.id, level: "full" })).status, 200);
    const promoted = await stamp("addedViewer");
    assert.notEqual(promoted, before);
    assert.equal((await accessChange({ action: "person", user_id: people.addedViewer.id, level: "none" })).status, 200);
    assert.notEqual(await stamp("addedViewer"), promoted);
    as("addedViewer");
    assert.equal((await call(await routes.collection.GET(jsonRequest(`/api/collections/${ids.limited}`, "GET"), params({ id: ids.limited })))).status, 403);
    assert.ok(!(await navFor("addedViewer")).includes("/collections"));

    // Opening it back up to everyone with View Collections lets the approver in again.
    assert.equal((await accessChange({ action: "visibility", visibility: "everyone" })).status, 200);
    as("approver");
    assert.equal((await call(await routes.collection.GET(jsonRequest(`/api/collections/${ids.limited}`, "GET"), params({ id: ids.limited })))).status, 200);
    assert.equal((await accessChange({ action: "visibility", visibility: "members" })).status, 200);
    as("approver");
    assert.equal((await call(await routes.collection.GET(jsonRequest(`/api/collections/${ids.limited}`, "GET"), params({ id: ids.limited })))).status, 404);

    // Removing the facility ends access for people there.
    assert.equal((await accessChange({ action: "facility", facility_id: ids.riverside, level: "none" })).status, 200);
    as("facilityPerson");
    assert.equal((await call(await routes.collection.GET(jsonRequest(`/api/collections/${ids.limited}`, "GET"), params({ id: ids.limited })))).status, 403);
  });

  test("request deliveries are not changed from Access, and deleting a collection removes its access rows", async () => {
    const [request] = (
      await admin.query<{ id: string }>(
        `insert into asset_library.asset_requests (title, source, status_token) values ('Harbor request', 'staff', $1) returning id::text as id`,
        [randomUUID()],
      )
    ).rows;
    const [delivery] = (
      await admin.query<{ id: string }>(`insert into asset_library.collections (name, request_id) values ('Request delivery', $1) returning id::text as id`, [request.id])
    ).rows;
    const refused = await accessChange({ action: "person", user_id: people.plainViewer.id, level: "viewer" }, "admin", delivery.id);
    assert.ok(refused.status === 400 || refused.status === 403, String(refused.status));

    const [doomed] = (await admin.query<{ id: string }>(`insert into asset_library.collections (name) values ('Doomed') returning id::text as id`)).rows;
    assert.equal((await accessChange({ action: "person", user_id: people.plainViewer.id, level: "viewer" }, "admin", doomed.id)).status, 200);
    const { deleteCollection } = load<{ deleteCollection: (id: string) => Promise<unknown> }>("lib/collections.ts");
    await deleteCollection(doomed.id);
    const [left] = await adminQuery<{ members: number; events: number }>(
      db.adminUrl,
      `select (select count(*)::int from asset_library.collection_members where collection_id = $1) as members,
              (select count(*)::int from asset_library.collection_access_events where collection_id = $1) as events`,
      [doomed.id],
    );
    assert.deepEqual(left, { members: 0, events: 1 }, "member rows go with the collection; the log stays");
  });
});
