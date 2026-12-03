/**
 * Access grants phase 4 before its migration (20261024120000_access_grants.sql) is applied: the
 * app must work exactly as before, on role defaults, and saving a grant must say to apply the
 * migration instead of failing. A database built from every other migration; direct calls only.
 * Its own file, so it gets its own process and database connection.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedUser, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();
const MIGRATION = "20261024120000_access_grants.sql";

type Handler = (request: Request) => Promise<Response>;

/** The text in a rendered element tree (strings and numbers only). */
function textOf(node: unknown, seen = new WeakSet<object>()): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (typeof node !== "object" || seen.has(node)) return "";
  seen.add(node);
  if (Array.isArray(node)) return node.map((child) => textOf(child, seen)).join(" ");
  const props = (node as { props?: { children?: unknown } }).props;
  return props ? textOf(props.children, seen) : "";
}

describe("access grants phase 4: before the migration is applied", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const users = {} as Record<"viewer" | "approver" | "admin", SeedUser>;

  before(async () => {
    assert.ok(migrationFiles().includes(MIGRATION));
    db = await createTestDatabase("almdam_t_phase4_premigration");
    await applyMigrations(db.adminUrl, migrationFiles().filter((file) => file !== MIGRATION));
    admin = new Pool({ connectionString: db.adminUrl });
    users.viewer = await seedUser(admin, "pre.viewer@autumnhc.net", "viewer");
    users.approver = await seedUser(admin, "pre.approver@autumnhc.net", "approver");
    users.admin = await seedUser(admin, "pre.admin@autumnhc.net", "admin");
    await seedAsset(admin, { filename: "pre-file.jpg" });
    harness = installRouteHarness(db.appUrl);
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

  test("the grant tables are not there", async () => {
    const { rows } = await admin.query(`select to_regclass('asset_library.user_access_grants')::text as t`);
    assert.equal(rows[0].t, null);
  });

  test("permission checks run on role defaults", async () => {
    const collections = load<{ GET: Handler }>("app/api/collections/route.ts");
    const access = load<{ GET: Handler }>("app/api/account/access/route.ts");
    harness.signInAs(users.viewer);
    assert.equal((await collections.GET(jsonRequest("/api/collections", "GET"))).status, 403);
    harness.signInAs(users.approver);
    assert.equal((await collections.GET(jsonRequest("/api/collections", "GET"))).status, 200);
    const stamp = await access.GET(jsonRequest("/api/account/access", "GET"));
    assert.equal(stamp.status, 200);
    const body = (await stamp.json()) as { capabilities: string[] };
    // An Approver's defaults; See AI descriptions is one of them since Oct 27, 2026 (item 3).
    assert.deepEqual(body.capabilities, ["upload", "collections", "review_queue", "approve_uploads", "requests", "edit_tags", "ai_description"]);
    harness.dropAfter();
  });

  test("the Access pages open and say to apply the migration; saving refuses with that message", async () => {
    const page = load<{ default: (props: Record<string, unknown>) => Promise<unknown> }>("app/(staff)/admin/access/page.tsx");
    const actions = load<{ saveAccessGrantsAction: (prev: unknown, form: FormData) => Promise<{ ok: boolean; message: string }> }>(
      "app/(staff)/admin/access/actions.ts",
    );
    harness.signInAs(users.admin);
    setRequestPath("/admin/access");
    const element = await page.default({ searchParams: Promise.resolve({}) });
    assert.match(textOf(element), /not in the database yet/);
    const form = new FormData();
    form.set("user_id", users.viewer.id);
    form.append("cap", "collections");
    form.append("on", "collections");
    setRequestPath(`/admin/access/${users.viewer.id}`);
    const out = await actions.saveAccessGrantsAction(null, form);
    assert.equal(out.ok, false);
    assert.match(out.message, /Apply the access grants migration/);
    harness.dropAfter();
  });

  test("Settings → Users can still demote an admin (the full-admin check needs the tables, and skips without them)", async () => {
    const second = await seedUser(admin, "pre.admin2@autumnhc.net", "admin");
    const actions = load<{ updateUser: (prev: unknown, form: FormData) => Promise<{ ok: boolean; message: string }> }>("app/(staff)/settings/actions.ts");
    harness.signInAs(users.admin);
    setRequestPath("/settings/users");
    const form = new FormData();
    form.set("id", second.id);
    form.set("role", "approver");
    form.set("active", "true");
    const out = await actions.updateUser(null, form);
    assert.equal(out.ok, true, out.message);
    harness.dropAfter();
  });
});
