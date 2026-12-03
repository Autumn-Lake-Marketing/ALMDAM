/**
 * Per-collection access before 20261028120000_collection_access.sql is applied: the app works as it
 * did. Every collection is open to everyone with View Collections, nobody has been added to one, the
 * sign-in check does not fail on the missing tables, and saving a change on the Access panel says to
 * apply the migration. Called directly on a database built from every other migration.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedUser, type SeedUser } from "./test-support/seed";
import { COLLECTION_ACCESS_NOT_READY } from "./collection-access-rules";

const skip = dbSkipReason();
const MIGRATION = "20261028120000_collection_access.sql";

type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;

describe("per-collection access before its migration", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const users = {} as Record<"admin" | "approver" | "viewer" | "contributor", SeedUser>;
  const ids = {} as Record<string, string>;
  const routes = {} as Record<string, Record<string, Handler>>;
  let editPage: { default: (props: Record<string, unknown>) => Promise<unknown> };

  function as(user: SeedUser) {
    harness.signInAs({ id: user.id, email: user.email });
  }

  async function call(res: Response) {
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    harness.dropAfter();
    return { status: res.status, json };
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_collection_access_pre");
    await applyMigrations(db.adminUrl, migrationFiles().filter((file) => file !== MIGRATION));
    admin = new Pool({ connectionString: db.adminUrl });
    harness = installRouteHarness(db.appUrl);
    for (const role of ["admin", "approver", "viewer", "contributor"] as const) {
      users[role] = await seedUser(admin, `${role}.${randomUUID().slice(0, 6)}@autumnhc.net`, role);
    }
    const file = await seedAsset(admin, { filename: "harbor-pre.jpg" });
    ids.collection = (await admin.query<{ id: string }>(`insert into asset_library.collections (name) values ('Harbor Before') returning id::text as id`)).rows[0].id;
    await admin.query(`insert into asset_library.collection_assets (collection_id, asset_id, position) values ($1, $2, 0)`, [ids.collection, file]);
    routes.collections = load("app/api/collections/route.ts");
    routes.collection = load("app/api/collections/[id]/route.ts");
    routes.library = load("app/api/library/route.ts");
    routes.access = load("app/api/collections/[id]/access/route.ts");
    editPage = load("app/(staff)/collections/[id]/edit/page.tsx");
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

  test("lists, cards, and the collection page work as before for View Collections; others still get 403", async () => {
    for (const user of [users.admin, users.approver]) {
      as(user);
      const list = await call(await routes.collections.GET(jsonRequest("/api/collections", "GET")));
      assert.equal(list.status, 200);
      assert.deepEqual((list.json.collections as { id: string; visibility: string }[]).map((row) => [row.id, row.visibility]), [[ids.collection, "everyone"]]);
      as(user);
      assert.equal((await call(await routes.collection.GET(jsonRequest(`/api/collections/${ids.collection}`, "GET"), params({ id: ids.collection })))).status, 200);
      as(user);
      const cards = await call(await routes.library.GET(jsonRequest("/api/library?q=harbor", "GET")));
      assert.deepEqual((cards.json.collections as { id: string }[]).map((card) => card.id), [ids.collection]);
    }
    for (const user of [users.viewer, users.contributor]) {
      as(user);
      assert.equal((await call(await routes.collections.GET(jsonRequest("/api/collections", "GET")))).status, 403);
      as(user);
      assert.equal((await call(await routes.collection.GET(jsonRequest(`/api/collections/${ids.collection}`, "GET"), params({ id: ids.collection })))).status, 403);
    }
  });

  test("the Access panel says to apply the migration, and saving refuses with that message", async () => {
    as(users.admin);
    const state = await call(await routes.access.GET(jsonRequest(`/api/collections/${ids.collection}/access`, "GET"), params({ id: ids.collection })));
    assert.equal(state.status, 200);
    assert.equal((state.json.access as { ready: boolean }).ready, false);
    for (const body of [
      { action: "visibility", visibility: "members" },
      { action: "person", user_id: users.viewer.id, level: "viewer" },
    ]) {
      as(users.admin);
      const saved = await call(await routes.access.POST(jsonRequest(`/api/collections/${ids.collection}/access`, "POST", body), params({ id: ids.collection })));
      assert.equal(saved.status, 409, JSON.stringify(saved.json));
      assert.equal(saved.json.error, COLLECTION_ACCESS_NOT_READY);
    }
    as(users.admin);
    setRequestPath(`/collections/${ids.collection}/edit`);
    const element = await editPage.default({ params: Promise.resolve({ id: ids.collection }) });
    harness.dropAfter();
    assert.ok(element, "the Edit page renders");
  });
});
