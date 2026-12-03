/**
 * The decisions batch of Oct 25, 2026 migrations on a real Postgres (lib/test-support/pg-harness.ts).
 * The database is built from every earlier migration, filled with people, files, searches, and
 * saved searches, then the three migrations are applied in order:
 *
 *   20261025120000_delete_saved_searches_data.sql   the one deliberate deletion (item 2): it deletes
 *       every saved search (and, through the existing foreign key, every "hidden" mark on one) and
 *       nothing else; no table or column changes; running it again deletes nothing. The test prints
 *       how many rows it deleted on this copy.
 *   20261025120100_user_profile_facility.sql        additive (item 3): one nullable column, nobody's
 *       data changes, safe to run twice.
 *   20261025120200_review_requests.sql              additive (item 9): two new tables, the app role
 *       gets exactly what it needs, comments are append-only, nothing existing changes, safe to run
 *       twice.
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

const DELETE = "20261025120000_delete_saved_searches_data.sql";
const FACILITY = "20261025120100_user_profile_facility.sql";
const REVIEW = "20261025120200_review_requests.sql";
const skip = dbSkipReason();

const SHAPE_SQL = `select table_name, column_name, data_type, is_nullable, column_default
                     from information_schema.columns
                    where table_schema = 'asset_library'
                    order by table_name, column_name`;

function sqlOf(file: string): string {
  return readFileSync(path.join(MIGRATIONS_DIR, file), "utf8")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n")
    .toLowerCase();
}

/** Row count of every table in the schema. */
async function rowCounts(url: string): Promise<Record<string, number>> {
  const tables = await adminQuery<{ table_name: string }>(
    url,
    `select table_name from information_schema.tables where table_schema = 'asset_library' and table_type = 'BASE TABLE' order by 1`,
  );
  const out: Record<string, number> = {};
  for (const { table_name } of tables) {
    const [row] = await adminQuery<{ n: number }>(url, `select count(*)::int as n from asset_library."${table_name}"`);
    out[table_name] = row.n;
  }
  return out;
}

describe("decisions batch Oct 25 migrations", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;

  before(async () => {
    db = await createTestDatabase("almdam_t_oct25_migrations");
    const files = migrationFiles();
    const index = files.indexOf(DELETE);
    assert.ok(index >= 0, "the deletion migration is present");
    assert.deepEqual(files.slice(index, index + 3), [DELETE, FACILITY, REVIEW], "applied in this order");
    await applyMigrations(db.adminUrl, files.slice(0, index));
    admin = new Pool({ connectionString: db.adminUrl });
    const owner = await seedUser(admin, "saver@autumnhc.net", "approver");
    const other = await seedUser(admin, "other@autumnhc.net", "viewer");
    await seedAsset(admin, { filename: "kept.jpg" });
    for (const name of ["Logos", "Garden", "Lobby"]) {
      await admin.query(
        `insert into asset_library.saved_searches (owner_user_id, owner_email, name, query_string, shared)
         values ($1, $2, $3, $4, true)`,
        [owner.id, owner.email, name, `q=${name.toLowerCase()}`],
      );
    }
    await admin.query(
      `insert into asset_library.saved_search_hidden (user_id, saved_search_id)
       select $1, id from asset_library.saved_searches where name = 'Logos'`,
      [other.id],
    );
    for (const q of ["garden", "logo", "lobby"]) {
      await admin.query(
        `insert into asset_library.search_events (user_id, user_email, query, filters, query_string, result_count)
         values ($1, $2, $3, '{}'::jsonb, $4, 2)`,
        [other.id, other.email, q, `q=${q}`],
      );
    }
  });

  after(async () => {
    if (admin) await admin.end();
    if (db) await dropTestDatabase(db.name);
  });

  describe("item 2: the saved-search deletion", () => {
    test("deletes every saved search and nothing else; tables and columns stay", async () => {
      const shapeBefore = await adminQuery(db.adminUrl, SHAPE_SQL);
      const before = await rowCounts(db.adminUrl);
      await applyMigrations(db.adminUrl, [DELETE]);
      const afterCounts = await rowCounts(db.adminUrl);
      console.log(
        `[oct25] deletion migration on this test copy deleted ${before.saved_searches} saved_searches rows and ` +
          `${before.saved_search_hidden} saved_search_hidden rows (by its foreign key)`,
      );
      assert.equal(before.saved_searches, 3);
      assert.equal(before.saved_search_hidden, 1);
      assert.equal(afterCounts.saved_searches, 0);
      assert.equal(afterCounts.saved_search_hidden, 0);
      for (const [table, n] of Object.entries(before)) {
        if (table === "saved_searches" || table === "saved_search_hidden") continue;
        assert.equal(afterCounts[table], n, `${table} is untouched`);
      }
      assert.equal(afterCounts.search_events, 3, "recorded searches stay");
      assert.deepEqual(await adminQuery(db.adminUrl, SHAPE_SQL), shapeBefore, "no table or column changes");
    });

    test("it is its own file, says it deletes data on the owner's decision of Oct 25, 2026, and has one statement", () => {
      const raw = readFileSync(path.join(MIGRATIONS_DIR, DELETE), "utf8");
      assert.match(raw, /PERMANENT DATA DELETION/);
      assert.match(raw, /permanently deletes data/i);
      assert.match(raw, /product owner on\s+-- Oct 25, 2026/);
      const sql = sqlOf(DELETE);
      const statements = sql
        .split(";")
        .map((part) => part.trim())
        .filter((part) => part && part !== "begin" && part !== "commit");
      assert.deepEqual(statements, ["delete from asset_library.saved_searches"]);
    });

    test("running it a second time deletes nothing", async () => {
      const before = await rowCounts(db.adminUrl);
      await applyMigrations(db.adminUrl, [DELETE]);
      assert.deepEqual(await rowCounts(db.adminUrl), before);
    });
  });

  describe("item 3: profile facility", () => {
    test("adds one nullable column to app_users and changes nobody", async () => {
      const shapeBefore = await adminQuery(db.adminUrl, SHAPE_SQL);
      const usersBefore = await adminQuery(db.adminUrl, `select id, email, role::text, active from asset_library.app_users order by email`);
      const countsBefore = await rowCounts(db.adminUrl);
      await applyMigrations(db.adminUrl, [FACILITY]);
      const shapeAfter = await adminQuery<{ table_name: string; column_name: string; is_nullable: string }>(db.adminUrl, SHAPE_SQL);
      const added = shapeAfter.filter((row) => !shapeBefore.some((old) => JSON.stringify(old) === JSON.stringify(row)));
      assert.deepEqual(
        added.map((row) => `${row.table_name}.${row.column_name} ${row.is_nullable}`),
        ["app_users.facility_id YES"],
      );
      assert.deepEqual(await adminQuery(db.adminUrl, `select id, email, role::text, active from asset_library.app_users order by email`), usersBefore);
      const [set] = await adminQuery<{ n: number }>(db.adminUrl, `select count(*)::int as n from asset_library.app_users where facility_id is not null`);
      assert.equal(set.n, 0);
      assert.deepEqual(await rowCounts(db.adminUrl), countsBefore);
      for (const pattern of [/\bdrop\s/, /\bdelete\s+from\b/, /^\s*update\s/m, /\binsert\s+into\b/, /\brename\b/]) {
        assert.ok(!pattern.test(sqlOf(FACILITY)), String(pattern));
      }
    });

    test("running it a second time changes nothing", async () => {
      const shape = await adminQuery(db.adminUrl, SHAPE_SQL);
      await applyMigrations(db.adminUrl, [FACILITY]);
      assert.deepEqual(await adminQuery(db.adminUrl, SHAPE_SQL), shape);
    });
  });

  describe("item 9: review requests", () => {
    test("adds two tables and changes nothing that exists", async () => {
      const shapeBefore = await adminQuery(db.adminUrl, SHAPE_SQL);
      const countsBefore = await rowCounts(db.adminUrl);
      await applyMigrations(db.adminUrl, [REVIEW]);
      const shapeAfter = await adminQuery<{ table_name: string }>(db.adminUrl, SHAPE_SQL);
      const added = new Set(
        shapeAfter.filter((row) => !shapeBefore.some((old) => JSON.stringify(old) === JSON.stringify(row))).map((row) => row.table_name),
      );
      assert.deepEqual([...added].sort(), ["review_request_comments", "review_requests"]);
      const countsAfter = await rowCounts(db.adminUrl);
      for (const [table, n] of Object.entries(countsBefore)) assert.equal(countsAfter[table], n, table);
      assert.equal(countsAfter.review_requests, 0);
      assert.equal(countsAfter.review_request_comments, 0);
      for (const pattern of [/\bdrop\s+(table|column|schema)\b/, /\bdelete\s+from\b/, /^\s*update\s/m, /\binsert\s+into\b/, /\brename\b/]) {
        assert.ok(!pattern.test(sqlOf(REVIEW)), String(pattern));
      }
    });

    test("grants: the app role reads, opens, and closes requests and only reads and adds comments; nobody else gets anything", async () => {
      const privileges = await adminQuery<{ grantee: string; table_name: string; privilege_type: string }>(
        db.adminUrl,
        `select grantee, table_name, privilege_type from information_schema.role_table_grants
          where table_schema = 'asset_library' and table_name in ('review_requests', 'review_request_comments')
            and grantee in ('asset_library_app', 'anon', 'authenticated', 'PUBLIC')
          order by 1, 2, 3`,
      );
      assert.deepEqual(
        privileges.map((row) => `${row.grantee} ${row.table_name} ${row.privilege_type}`),
        [
          "asset_library_app review_request_comments INSERT",
          "asset_library_app review_request_comments SELECT",
          "asset_library_app review_requests INSERT",
          "asset_library_app review_requests SELECT",
          "asset_library_app review_requests UPDATE",
        ],
      );
      const rls = await adminQuery<{ relrowsecurity: boolean }>(
        db.adminUrl,
        `select relrowsecurity from pg_class where relname in ('review_requests', 'review_request_comments') order by relname`,
      );
      assert.deepEqual(rls.map((row) => row.relrowsecurity), [true, true]);
    });

    test("as the app role: one open request per file and person, comments cannot be changed or deleted", async () => {
      const app = new Pool({ connectionString: db.appUrl });
      try {
        const [{ id: userId }] = (await app.query<{ id: string }>(`select id::text as id from asset_library.app_users where email = 'other@autumnhc.net'`)).rows;
        const [{ id: assetId }] = (await app.query<{ id: string }>(`select id::text as id from asset_library.assets limit 1`)).rows;
        const insert = () =>
          app.query<{ id: string }>(
            `insert into asset_library.review_requests (asset_id, reviewer_user_id, reviewer_email, requested_by_email)
             values ($1, $2, 'other@autumnhc.net', 'saver@autumnhc.net') returning id::text as id`,
            [assetId, userId],
          );
        const [{ id }] = (await insert()).rows;
        await assert.rejects(insert(), /duplicate key/);
        await app.query(`insert into asset_library.review_request_comments (request_id, author_email, body) values ($1, 'other@autumnhc.net', 'Looks fine')`, [id]);
        await assert.rejects(app.query(`update asset_library.review_request_comments set body = 'x'`), /permission denied/);
        await assert.rejects(app.query(`delete from asset_library.review_request_comments`), /permission denied/);
        await assert.rejects(app.query(`delete from asset_library.review_requests`), /permission denied/);
        await assert.rejects(app.query(`update asset_library.review_requests set status = 'done' where id = $1`, [id]), /check constraint/, "closing needs closed_at");
        await app.query(`update asset_library.review_requests set status = 'done', outcome = 'marked_done', closed_at = now() where id = $1`, [id]);
        assert.equal((await insert()).rows.length, 1, "a new open request after the first closed");
      } finally {
        await app.end();
      }
      await assert.rejects(admin.query(`update asset_library.review_request_comments set body = 'x'`), /append-only/);
    });

    test("running it a second time changes nothing", async () => {
      const shape = await adminQuery(db.adminUrl, SHAPE_SQL);
      const policies = await adminQuery(db.adminUrl, `select tablename, policyname from pg_policies where schemaname = 'asset_library' order by 1, 2`);
      await applyMigrations(db.adminUrl, [REVIEW]);
      assert.deepEqual(await adminQuery(db.adminUrl, SHAPE_SQL), shape);
      assert.deepEqual(await adminQuery(db.adminUrl, `select tablename, policyname from pg_policies where schemaname = 'asset_library' order by 1, 2`), policies);
    });
  });
});
