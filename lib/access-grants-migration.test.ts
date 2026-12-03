/**
 * The access grants migration (20261024120000_access_grants.sql) on a real Postgres (see
 * lib/test-support/pg-harness.ts). Builds the database from every earlier migration, adds people
 * and data, applies it, and checks: it only adds (no existing table, column, or row changes), it
 * writes no grant rows (so nobody's access changes on its own), running it a second time changes
 * nothing, and the grants and policies are what the app role needs and no more (no delete, the log
 * cannot be updated or deleted even by the table owner, anon and authenticated get nothing).
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres.
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, MIGRATIONS_DIR, type TestDatabase } from "./test-support/pg-harness";
import { seedAsset, seedUser } from "./test-support/seed";

const MIGRATION = "20261024120000_access_grants.sql";
const skip = dbSkipReason();

/** Every column of every table in the schema, and every row count, to prove nothing existing changed. */
const SHAPE_SQL = `select table_name, column_name, data_type, is_nullable, column_default
                     from information_schema.columns
                    where table_schema = 'asset_library'
                      and table_name not in ('user_access_grants', 'access_grant_events')
                    order by table_name, column_name`;

describe("access grants migration", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let shapeBefore: unknown[];
  let usersBefore: unknown[];

  before(async () => {
    db = await createTestDatabase("almdam_t_phase4_migration");
    // Every migration before it, as the Director applies them in order (later ones come after).
    const index = migrationFiles().indexOf(MIGRATION);
    assert.ok(index >= 0, "the migration is present");
    const earlier = migrationFiles().slice(0, index);
    await applyMigrations(db.adminUrl, earlier);
    admin = new Pool({ connectionString: db.adminUrl });
    await seedUser(admin, "one.admin@autumnlakemarketing.com", "admin");
    await seedUser(admin, "two.viewer@autumnhc.net", "viewer");
    await seedAsset(admin, { filename: "before.jpg" });
    shapeBefore = await adminQuery(db.adminUrl, SHAPE_SQL);
    usersBefore = await adminQuery(db.adminUrl, `select id, email, role::text, active from asset_library.app_users order by email`);
    await applyMigrations(db.adminUrl, [MIGRATION]);
  });

  after(async () => {
    if (admin) await admin.end();
    if (db) await dropTestDatabase(db.name);
  });

  test("only adds: no existing column or row changes, and no grant rows are written", async () => {
    assert.deepEqual(await adminQuery(db.adminUrl, SHAPE_SQL), shapeBefore);
    assert.deepEqual(await adminQuery(db.adminUrl, `select id, email, role::text, active from asset_library.app_users order by email`), usersBefore);
    const [grants] = await adminQuery<{ n: number }>(db.adminUrl, `select count(*)::int as n from asset_library.user_access_grants`);
    const [events] = await adminQuery<{ n: number }>(db.adminUrl, `select count(*)::int as n from asset_library.access_grant_events`);
    assert.equal(grants.n, 0);
    assert.equal(events.n, 0);
  });

  test("the file has no destructive statement", () => {
    const sql = readFileSync(path.join(MIGRATIONS_DIR, MIGRATION), "utf8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .toLowerCase();
    for (const pattern of [/\bdrop\s+(table|column|type|schema|function|policy|trigger)\b/, /\balter\s+column\b/, /\brename\b/, /^\s*truncate\b/m, /\bdelete\s+from\b/, /^\s*update\s/m, /\binsert\s+into\b/]) {
      assert.ok(!pattern.test(sql), String(pattern));
    }
  });

  test("running it a second time changes nothing", async () => {
    const shape = await adminQuery(db.adminUrl, `select table_name, column_name from information_schema.columns where table_schema = 'asset_library' order by 1, 2`);
    const policies = await adminQuery(db.adminUrl, `select tablename, policyname from pg_policies where schemaname = 'asset_library' order by 1, 2`);
    await applyMigrations(db.adminUrl, [MIGRATION]);
    assert.deepEqual(await adminQuery(db.adminUrl, `select table_name, column_name from information_schema.columns where table_schema = 'asset_library' order by 1, 2`), shape);
    assert.deepEqual(await adminQuery(db.adminUrl, `select tablename, policyname from pg_policies where schemaname = 'asset_library' order by 1, 2`), policies);
    const triggers = await adminQuery(db.adminUrl, `select tgname from pg_trigger where tgrelid = 'asset_library.access_grant_events'::regclass and not tgisinternal`);
    assert.deepEqual(triggers, [{ tgname: "access_grant_events_append_only" }]);
  });

  test("grants: the app role may read, add, and update grants and only read and add to the log; nobody else gets anything", async () => {
    const privileges = await adminQuery<{ grantee: string; table_name: string; privilege_type: string }>(
      db.adminUrl,
      `select grantee, table_name, privilege_type from information_schema.role_table_grants
        where table_schema = 'asset_library' and table_name in ('user_access_grants', 'access_grant_events')
          and grantee in ('asset_library_app', 'anon', 'authenticated', 'PUBLIC')
        order by 1, 2, 3`,
    );
    assert.deepEqual(
      privileges.map((row) => `${row.grantee} ${row.table_name} ${row.privilege_type}`),
      [
        "asset_library_app access_grant_events INSERT",
        "asset_library_app access_grant_events SELECT",
        "asset_library_app user_access_grants INSERT",
        "asset_library_app user_access_grants SELECT",
        "asset_library_app user_access_grants UPDATE",
      ],
    );
    const rls = await adminQuery<{ relname: string; relrowsecurity: boolean }>(
      db.adminUrl,
      `select relname, relrowsecurity from pg_class where relname in ('user_access_grants', 'access_grant_events') order by 1`,
    );
    assert.deepEqual(rls.map((row) => row.relrowsecurity), [true, true]);
  });

  test("as the app role: a grant can be saved and changed, the log can be added to but never changed", async () => {
    const app = new Pool({ connectionString: db.appUrl });
    try {
      const [{ id }] = (await app.query<{ id: string }>(`select id::text as id from asset_library.app_users where email = 'two.viewer@autumnhc.net'`)).rows;
      await app.query(
        `insert into asset_library.user_access_grants (user_id, capability, effect, updated_by_email) values ($1, 'collections', 'add', 'one.admin@autumnlakemarketing.com')`,
        [id],
      );
      await app.query(`update asset_library.user_access_grants set effect = 'default' where user_id = $1`, [id]);
      await app.query(
        `insert into asset_library.access_grant_events (actor_email, target_user_id, target_email, target_role, capability, previous_effect, effect)
         values ('one.admin@autumnlakemarketing.com', $1, 'two.viewer@autumnhc.net', 'viewer', 'collections', 'default', 'add')`,
        [id],
      );
      await assert.rejects(app.query(`delete from asset_library.user_access_grants`), /permission denied/);
      await assert.rejects(app.query(`update asset_library.access_grant_events set effect = 'remove'`), /permission denied/);
      await assert.rejects(app.query(`delete from asset_library.access_grant_events`), /permission denied/);
      await assert.rejects(
        app.query(`insert into asset_library.user_access_grants (user_id, capability, effect, updated_by_email) values ($1, 'x', 'maybe', 'a')`, [id]),
        /check constraint/,
      );
    } finally {
      await app.end();
    }
    await assert.rejects(admin.query(`update asset_library.access_grant_events set effect = 'remove'`), /append-only/);
    await assert.rejects(admin.query(`delete from asset_library.access_grant_events`), /append-only/);
  });
});
