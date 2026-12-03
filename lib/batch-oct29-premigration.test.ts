/**
 * Batch of Oct 29, 2026, item 5, on a database built from every migration except
 * 20261102120000_access_expiry.sql: a share with no end saves as before, and choosing an end date
 * answers 409 "apply the migration" and saves nothing.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedUser, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();
const MIGRATION = "20261102120000_access_expiry.sql";

type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;

describe("batch Oct 29, item 5, before 20261102120000_access_expiry.sql is applied", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let approver: SeedUser;
  let guest: SeedUser;
  let file: string;
  let guestShares: Record<string, Handler>;

  before(async () => {
    db = await createTestDatabase("almdam_t_batch_oct29_pre");
    await applyMigrations(db.adminUrl, migrationFiles().filter((name) => name !== MIGRATION));
    admin = new Pool({ connectionString: db.adminUrl });
    approver = await seedUser(admin, "april@autumnhc.net", "approver");
    guest = await seedUser(admin, "gus@vendor.example", "guest");
    file = await seedAsset(admin, { filename: "pre-photo.jpg" });
    harness = installRouteHarness(db.appUrl);
    guestShares = load("app/api/assets/[id]/guest-shares/route.ts");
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

  async function share(body: Record<string, unknown>) {
    harness.signInAs(approver);
    setRequestPath(`/api/assets/${file}/guest-shares`);
    const res = await guestShares.POST(jsonRequest(`/api/assets/${file}/guest-shares`, "POST", { user_id: guest.id, ...body }), params({ id: file }));
    harness.dropAfter();
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  }

  test("sharing with no end still works; an end date says to apply the migration and saves nothing", async () => {
    const dated = await share({ level: "viewer", expires: "1d" });
    assert.equal(dated.status, 409);
    assert.match(String(dated.json.error), /20261102120000_access_expiry\.sql/);
    assert.equal((await adminQuery(db.adminUrl, `select 1 from asset_library.asset_guest_shares where asset_id = $1`, [file])).length, 0);
    const plain = await share({ level: "viewer" });
    assert.equal(plain.status, 200, JSON.stringify(plain.json));
    const never = await share({ level: "full", expires: "never" });
    assert.equal(never.status, 200, JSON.stringify(never.json));
    const [row] = await adminQuery<{ level: string }>(db.adminUrl, `select level from asset_library.asset_guest_shares where asset_id = $1`, [file]);
    assert.equal(row.level, "full");
  });
});
