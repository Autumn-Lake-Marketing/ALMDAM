/**
 * Speed rest B (Nov 12, 2026), item 16 on a database built from every migration: the file page's
 * view is counted by More like this's own request (`view=1`), once, and only when the person may
 * open the file. Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres.
 */
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedUser, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();
type Handler = (request: Request, context?: unknown) => Promise<Response>;

describe("speed rest B: views ride on More like this", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let viewer: SeedUser;
  let similar: Record<string, Handler>;
  const ids = { approved: "", pending: "" };

  before(async () => {
    db = await createTestDatabase("almdam_t_speed_rest_b");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    viewer = await seedUser(admin, "vic.viewer@autumnhc.net", "viewer");
    ids.approved = await seedAsset(admin, { filename: "porch.jpg" });
    ids.pending = await seedAsset(admin, { filename: "waiting.jpg", status: "pending" });
    harness = installRouteHarness(db.appUrl);
    similar = load("app/api/assets/[id]/similar/route.ts");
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

  async function views(id: string): Promise<number> {
    return Number((await admin.query<{ n: number }>(`select view_count as n from asset_library.assets where id = $1`, [id])).rows[0].n);
  }

  async function open(id: string, query: string): Promise<number> {
    harness.signInAs(viewer);
    setRequestPath(`/api/assets/${id}/similar`);
    const res = await similar.GET(jsonRequest(`/api/assets/${id}/similar${query}`, "GET"), params({ id }));
    await res.body?.cancel().catch(() => undefined);
    await harness.flushAfter();
    return res.status;
  }

  test("view=1 counts one view of a file the person may open; without it nothing is counted", async () => {
    const start = await views(ids.approved);
    assert.equal(await open(ids.approved, "?view=1"), 200);
    assert.equal(await views(ids.approved), start + 1);
    assert.equal(await open(ids.approved, ""), 200);
    assert.equal(await views(ids.approved), start + 1);
  });

  test("a file the person may not open is not counted", async () => {
    const start = await views(ids.pending);
    assert.equal(await open(ids.pending, "?view=1"), 404);
    assert.equal(await views(ids.pending), start);
  });
});
