/**
 * Batch 10-28 before its two migrations are applied (20261101120000_guest_access_requests.sql,
 * 20261101120100_file_share_links.sql): asking for access and the file link say to apply the
 * migration (409), and the Library, its usable filter, and Collections keep working.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedUser, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();
const NEW = new Set(["20261101120000_guest_access_requests.sql", "20261101120100_file_share_links.sql"]);

type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;

describe("batch 10-28 before its migrations", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let guest: SeedUser;
  let approver: SeedUser;
  let file: string;
  const routes = {} as Record<string, Record<string, Handler>>;

  async function call(route: string, method: string, who: SeedUser, url: string, body?: unknown, ctx?: Record<string, string>) {
    harness.signInAs(who);
    setRequestPath(url.split("?")[0]);
    const res = await routes[route][method](jsonRequest(url, method, body), ctx ? params(ctx) : undefined);
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    harness.dropAfter();
    return { status: res.status, json };
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_batch_oct28_pre");
    await applyMigrations(db.adminUrl, migrationFiles().filter((name) => !NEW.has(name)));
    admin = new Pool({ connectionString: db.adminUrl });
    guest = await seedUser(admin, "guest@vendor.example", "guest");
    approver = await seedUser(admin, "approver@autumnhc.net", "approver");
    for (const person of [guest, approver]) await admin.query(`update asset_library.app_users set display_name = 'Someone' where id = $1`, [person.id]);
    file = await seedAsset(admin, { filename: "pre-one.jpg" });
    harness = installRouteHarness(db.appUrl);
    routes.guestAccess = load("app/api/requests/guest-access/route.ts");
    routes.link = load("app/api/assets/[id]/link/route.ts");
    routes.library = load("app/api/library/route.ts");
    routes.collections = load("app/api/collections/route.ts");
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

  test("asking for access and the file link say to apply the migration; nothing else breaks", async () => {
    const ask = await call("guestAccess", "POST", guest, "/api/requests/guest-access", { asset_ids: [file], level: "viewer" });
    assert.equal(ask.status, 409);
    assert.match(String(ask.json.error), /20261101120000_guest_access_requests\.sql/);
    const state = await call("link", "GET", approver, `/api/assets/${file}/link`, undefined, { id: file });
    assert.equal(state.status, 200);
    assert.equal(state.json.ready, false);
    const turnOn = await call("link", "POST", approver, `/api/assets/${file}/link`, { mode: "full" }, { id: file });
    assert.equal(turnOn.status, 409);
    assert.match(String(turnOn.json.error), /20261101120100_file_share_links\.sql/);
    const library = await call("library", "GET", guest, "/api/library?usable=1");
    assert.equal(library.status, 200);
    assert.equal(library.json.total, 0, "nothing shared with the guest yet");
    assert.equal((await call("collections", "GET", approver, "/api/collections")).status, 200);
  });
});
