/**
 * 20261122120000_staff_auth_tables_rls.sql on a real Postgres (lib/test-support/pg-harness.ts).
 *
 * RLS is on for app_users, allowed_domains and user_invites. The app role (asset_library_app)
 * can still do exactly what its grants allow: upsert and update users, add and remove allowed
 * domains, and save (including a repeat invite), read and delete invites. It still cannot
 * delete users. anon and authenticated have no privileges on the three tables. Running the
 * migration again changes nothing.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";

const MIGRATION = "20261122120000_staff_auth_tables_rls.sql";
const TABLES = ["app_users", "allowed_domains", "user_invites"] as const;
const skip = dbSkipReason();

describe("staff sign-in tables: RLS on, app role unchanged", { skip }, () => {
  let db: TestDatabase;
  let app: Pool;

  before(async () => {
    db = await createTestDatabase("almdam_test_staff_auth_rls");
    await applyMigrations(db.adminUrl, migrationFiles());
    app = new Pool({ connectionString: db.appUrl });
  });

  after(async () => {
    await app?.end();
    if (db) await dropTestDatabase(db.name);
  });

  test("RLS is enabled on all three tables", async () => {
    const rows = await adminQuery<{ relname: string; on: boolean }>(
      db.adminUrl,
      `select c.relname, c.relrowsecurity as on from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'asset_library' and c.relname = any($1) order by 1`,
      [TABLES],
    );
    assert.deepEqual(rows.map((r) => [r.relname, r.on]), [["allowed_domains", true], ["app_users", true], ["user_invites", true]]);
  });

  test("app role can still upsert, read and update users, but not delete them", async () => {
    const id = randomUUID();
    const email = `rls-${id.slice(0, 8)}@example.com`;
    await app.query(`insert into asset_library.app_users (id, email, role) values ($1, $2, 'viewer')`, [id, email]);
    await app.query(
      `insert into asset_library.app_users (id, email, role) values ($1, $2, 'viewer')
       on conflict (id) do update set last_sign_in_at = now()`,
      [id, email],
    );
    await app.query(`update asset_library.app_users set role = 'contributor' where id = $1`, [id]);
    const { rows } = await app.query(`select role::text from asset_library.app_users where id = $1`, [id]);
    assert.equal(rows[0]?.role, "contributor");
    await assert.rejects(app.query(`delete from asset_library.app_users where id = $1`, [id]), /permission denied/);
  });

  test("app role can add, read and remove allowed domains", async () => {
    await app.query(`insert into asset_library.allowed_domains (domain) values ('rls-test.example')`);
    const before = await app.query(`select count(*)::int as n from asset_library.allowed_domains where domain = 'rls-test.example'`);
    assert.equal(before.rows[0]?.n, 1);
    const removed = await app.query(`delete from asset_library.allowed_domains where domain = 'rls-test.example'`);
    assert.equal(removed.rowCount, 1);
  });

  test("app role can save, re-save, read and delete invites", async () => {
    const email = "rls-invite@example.com";
    const save = `insert into asset_library.user_invites (email, role, invited_by) values ($1, $2::asset_library.app_user_role, 'test')
                  on conflict (email) do update set role = excluded.role, invited_by = excluded.invited_by`;
    await app.query(save, [email, "viewer"]);
    await app.query(save, [email, "approver"]);
    const { rows } = await app.query(`select role::text from asset_library.user_invites where email = $1`, [email]);
    assert.equal(rows[0]?.role, "approver");
    const removed = await app.query(`delete from asset_library.user_invites where email = $1`, [email]);
    assert.equal(removed.rowCount, 1);
  });

  test("anon and authenticated have no privileges on the three tables", async () => {
    const rows = await adminQuery<{ n: number }>(
      db.adminUrl,
      `select count(*)::int as n from information_schema.role_table_grants
        where table_schema = 'asset_library' and table_name = any($1) and grantee in ('anon', 'authenticated')`,
      [TABLES],
    );
    assert.equal(rows[0]?.n, 0);
  });

  test("running the migration again changes nothing", async () => {
    const policies = `select tablename, policyname, cmd, roles::text from pg_policies
                       where schemaname = 'asset_library' and tablename = any($1) order by 1, 2`;
    const first = await adminQuery(db.adminUrl, policies, [TABLES]);
    assert.equal(first.length, 10);
    await applyMigrations(db.adminUrl, [MIGRATION]);
    assert.deepEqual(await adminQuery(db.adminUrl, policies, [TABLES]), first);
  });
});
