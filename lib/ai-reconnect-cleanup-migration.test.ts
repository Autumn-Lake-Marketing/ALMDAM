/**
 * AI connection migrations of Oct 26, 2026 on a real Postgres (lib/test-support/pg-harness.ts).
 *
 *   20261029120000_ai_connection_revoke_reason.sql   additive: one nullable column (and a length
 *       check); no row changes; safe to run twice.
 *   20261029120100_ai_connection_reconnect_cleanup.sql   item 13C, the one-time cleanup: among live
 *       OAuth connections (not revoked, refresh token not expired), every one but the newest for each
 *       person and client_id is revoked with reason "replaced by reconnect". Nothing else changes:
 *       not the newest, not personal keys, not rows already revoked or expired, not people with one
 *       live connection per app, not any other column or table. Running it again changes nothing.
 *
 * Also: before 20261029120000 is applied, the app still revokes the earlier connection on reconnect
 * and still disconnects everyone (only without the reason).
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres.
 */

import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, load, type RouteHarness } from "./test-support/route-harness";
import { seedUser } from "./test-support/seed";

const COLUMN = "20261029120000_ai_connection_revoke_reason.sql";
const CLEANUP = "20261029120100_ai_connection_reconnect_cleanup.sql";
const skip = dbSkipReason();

/** Every row of every table in the schema, as JSON text, so "nothing else changed" is exact. */
async function snapshot(url: string): Promise<Record<string, string[]>> {
  const tables = await adminQuery<{ table_name: string }>(
    url,
    `select table_name from information_schema.tables where table_schema = 'asset_library' and table_type = 'BASE TABLE' order by 1`,
  );
  const out: Record<string, string[]> = {};
  for (const { table_name } of tables) {
    const rows = await adminQuery<{ j: string }>(url, `select to_jsonb(t)::text as j from asset_library."${table_name}" t order by 1`);
    out[table_name] = rows.map((row) => row.j);
  }
  return out;
}

type Seeded = { id: string; label: string; expect: "revoked" | "same" };

describe("AI connection migrations: revoke_reason and the reconnect cleanup", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  const rows: Seeded[] = [];

  async function connection(input: {
    label: string;
    userId: string;
    kind: "oauth" | "pat";
    clientId: string | null;
    createdDaysAgo: number;
    revoked?: boolean;
    refreshExpired?: boolean;
    expect: Seeded["expect"];
  }): Promise<string> {
    const { rows: inserted } = await admin.query<{ id: string }>(
      `insert into asset_library.ai_connections
         (user_id, kind, client_id, name, levels, token_hash, token_expires_at, refresh_hash, refresh_expires_at, created_at,
          revoked_at, revoked_by_email)
       values ($1, $2, $3, $4, array['read'], $5,
               case when $2 = 'oauth' then now() + interval '1 hour' else null end,
               case when $2 = 'oauth' then $6 else null end,
               case when $2 = 'oauth' then now() + case when $8 then interval '-1 day' else interval '20 days' end else null end,
               now() - make_interval(days => $7),
               case when $9 then now() - interval '3 days' else null end,
               case when $9 then 'someone@autumnhc.net' else null end)
       returning id::text as id`,
      [
        input.userId,
        input.kind,
        input.clientId,
        input.label,
        randomBytes(16).toString("hex"),
        randomBytes(16).toString("hex"),
        input.createdDaysAgo,
        input.refreshExpired === true,
        input.revoked === true,
      ],
    );
    rows.push({ id: inserted[0].id, label: input.label, expect: input.expect });
    return inserted[0].id;
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_ai_reconnect_cleanup");
    const files = migrationFiles();
    const at = files.indexOf(CLEANUP);
    assert.ok(at > 0 && files[at - 1] === COLUMN, "the cleanup comes right after the column");
    await applyMigrations(db.adminUrl, files.slice(0, at));
    admin = new Pool({ connectionString: db.adminUrl });
    for (const [id, name] of [
      ["almdam_client_x", "Claude"],
      ["almdam_client_y", "Cursor"],
    ]) {
      await admin.query(
        `insert into asset_library.ai_oauth_clients (client_id, client_name, redirect_uris, token_endpoint_auth_method) values ($1, $2, array['https://x.test/cb'], 'none')`,
        [id, name],
      );
    }
    const a = await seedUser(admin, "cleanup.a@autumnhc.net", "approver");
    const b = await seedUser(admin, "cleanup.b@autumnhc.net", "viewer");
    const c = await seedUser(admin, "cleanup.c@autumnhc.net", "admin");
    // Person A, app X: three live, plus one already revoked and one whose refresh token expired.
    await connection({ label: "A X oldest live", userId: a.id, kind: "oauth", clientId: "almdam_client_x", createdDaysAgo: 9, expect: "revoked" });
    await connection({ label: "A X older live", userId: a.id, kind: "oauth", clientId: "almdam_client_x", createdDaysAgo: 5, expect: "revoked" });
    await connection({ label: "A X newest live", userId: a.id, kind: "oauth", clientId: "almdam_client_x", createdDaysAgo: 1, expect: "same" });
    await connection({ label: "A X revoked", userId: a.id, kind: "oauth", clientId: "almdam_client_x", createdDaysAgo: 20, revoked: true, expect: "same" });
    await connection({ label: "A X expired", userId: a.id, kind: "oauth", clientId: "almdam_client_x", createdDaysAgo: 0, refreshExpired: true, expect: "same" });
    // Person A, app Y: one live.
    await connection({ label: "A Y only", userId: a.id, kind: "oauth", clientId: "almdam_client_y", createdDaysAgo: 4, expect: "same" });
    // Person B, app X: two live; two personal keys.
    await connection({ label: "B X older", userId: b.id, kind: "oauth", clientId: "almdam_client_x", createdDaysAgo: 3, expect: "revoked" });
    await connection({ label: "B X newer", userId: b.id, kind: "oauth", clientId: "almdam_client_x", createdDaysAgo: 2, expect: "same" });
    await connection({ label: "B key 1", userId: b.id, kind: "pat", clientId: null, createdDaysAgo: 8, expect: "same" });
    await connection({ label: "B key 2", userId: b.id, kind: "pat", clientId: null, createdDaysAgo: 1, expect: "same" });
    // Person C, app X: one live.
    await connection({ label: "C X only", userId: c.id, kind: "oauth", clientId: "almdam_client_x", createdDaysAgo: 6, expect: "same" });
  });

  after(async () => {
    if (admin) await admin.end();
    if (db) await dropTestDatabase(db.name);
  });

  test("the column migration is additive and safe to run twice", async () => {
    const cols = await adminQuery<{ data_type: string; is_nullable: string }>(
      db.adminUrl,
      `select data_type, is_nullable from information_schema.columns
        where table_schema = 'asset_library' and table_name = 'ai_connections' and column_name = 'revoke_reason'`,
    );
    assert.deepEqual(cols, [{ data_type: "text", is_nullable: "YES" }]);
    const before = await snapshot(db.adminUrl);
    await applyMigrations(db.adminUrl, [COLUMN]);
    assert.deepEqual(await snapshot(db.adminUrl), before);
    const { rows: none } = await admin.query(`select 1 from asset_library.ai_connections where revoke_reason is not null`);
    assert.equal(none.length, 0, "no row was given a reason");
  });

  test("the cleanup revokes only the older duplicate live connections, and nothing else changes", async () => {
    const before = await snapshot(db.adminUrl);
    await applyMigrations(db.adminUrl, [CLEANUP]);
    const afterSnap = await snapshot(db.adminUrl);

    for (const table of Object.keys(before)) {
      if (table === "ai_connections") continue;
      assert.deepEqual(afterSnap[table], before[table], `${table} is untouched`);
    }
    const byId = (list: string[]) => new Map(list.map((j) => [JSON.parse(j).id as string, JSON.parse(j) as Record<string, unknown>]));
    const was = byId(before.ai_connections);
    const now = byId(afterSnap.ai_connections);
    assert.equal(now.size, was.size, "no row added or deleted");
    for (const row of rows) {
      const old = was.get(row.id)!;
      const cur = now.get(row.id)!;
      if (row.expect === "same") {
        assert.deepEqual(cur, old, `${row.label} is untouched`);
        continue;
      }
      assert.ok(cur.revoked_at, `${row.label} is revoked`);
      assert.equal(cur.revoke_reason, "replaced by reconnect", row.label);
      assert.equal(cur.revoked_by_email, "system:reconnect-cleanup", row.label);
      const changed = new Set(["revoked_at", "revoke_reason", "revoked_by_email"]);
      const rest = (value: Record<string, unknown>) => Object.fromEntries(Object.entries(value).filter(([key]) => !changed.has(key)));
      assert.deepEqual(rest(cur), rest(old), `${row.label}: no other column changed`);
    }
    const dupes = await adminQuery<{ n: number }>(
      db.adminUrl,
      `select count(*)::int as n from (
         select user_id, client_id from asset_library.ai_connections
          where kind = 'oauth' and revoked_at is null and refresh_expires_at > now()
          group by user_id, client_id having count(*) > 1) d`,
    );
    assert.equal(dupes[0].n, 0, "no person has two live connections for one app");
  });

  test("running the cleanup again changes nothing", async () => {
    const before = await snapshot(db.adminUrl);
    await applyMigrations(db.adminUrl, [CLEANUP]);
    assert.deepEqual(await snapshot(db.adminUrl), before);
  });
});

describe("before 20261029120000: the app revokes on reconnect and disconnects everyone without the reason", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;

  before(async () => {
    db = await createTestDatabase("almdam_t_ai_reconnect_premig");
    const files = migrationFiles();
    await applyMigrations(db.adminUrl, files.slice(0, files.indexOf(COLUMN)));
    admin = new Pool({ connectionString: db.adminUrl });
    harness = installRouteHarness(db.appUrl);
    await admin.query(
      `insert into asset_library.ai_oauth_clients (client_id, client_name, redirect_uris, token_endpoint_auth_method) values ('almdam_client_pre', 'Claude', array['https://x.test/cb'], 'none')`,
    );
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

  test("reconnect and Disconnect everyone still work", async () => {
    const person = await seedUser(admin, `pre.${randomUUID().slice(0, 6)}@autumnhc.net`, "viewer");
    const conn = load<{
      createOAuthConnection: (input: { userId: string; clientId: string; name: string; levels: string[] }) => Promise<{ connectionId: string; replaced: { id: string }[] }>;
      createPersonalKey: (input: { userId: string; name: string; levels: string[]; expiresAt: Date | null }) => Promise<{ connectionId: string }>;
      revokeAllLiveConnections: (byEmail: string) => Promise<{ apps: number; keys: number }>;
      listUserConnections: (userId: string) => Promise<{ id: string; revoked_at: string | null; revoke_reason?: string | null }[]>;
    }>("lib/ai-connections.ts");
    const first = await conn.createOAuthConnection({ userId: person.id, clientId: "almdam_client_pre", name: "Claude", levels: ["read"] });
    const second = await conn.createOAuthConnection({ userId: person.id, clientId: "almdam_client_pre", name: "Claude", levels: ["read"] });
    assert.deepEqual(second.replaced.map((row) => row.id), [first.connectionId]);
    const list = await conn.listUserConnections(person.id);
    const old = list.find((row) => row.id === first.connectionId)!;
    assert.ok(old.revoked_at);
    assert.equal(old.revoke_reason ?? null, null, "no column yet, so no reason");

    await conn.createPersonalKey({ userId: person.id, name: "key", levels: ["read"], expiresAt: null });
    const everyone = await conn.revokeAllLiveConnections("admin@autumnhc.net");
    assert.deepEqual({ apps: everyone.apps, keys: everyone.keys }, { apps: 1, keys: 1 });
  });
});

const BY_NAME = "20261030120000_ai_connection_reconnect_by_name_cleanup.sql";

describe("20261030120000: the reconnect cleanup by app name (Oct 27, 2026, item 14)", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  const seeded: Seeded[] = [];

  async function connection(input: {
    label: string;
    userId: string;
    kind: "oauth" | "pat";
    name: string;
    createdDaysAgo: number;
    revoked?: boolean;
    expect: Seeded["expect"];
  }): Promise<void> {
    const clientId = input.kind === "oauth" ? `almdam_client_${randomUUID().slice(0, 8)}` : null;
    if (clientId) {
      await admin.query(
        `insert into asset_library.ai_oauth_clients (client_id, client_name, redirect_uris, token_endpoint_auth_method) values ($1, $2, array['https://x.test/cb'], 'none')`,
        [clientId, input.name || "unnamed"],
      );
    }
    const { rows: inserted } = await admin.query<{ id: string }>(
      `insert into asset_library.ai_connections
         (user_id, kind, client_id, name, levels, token_hash, token_expires_at, refresh_hash, refresh_expires_at, created_at,
          revoked_at, revoked_by_email)
       values ($1, $2, $3, $4, array['read'], $5,
               case when $2 = 'oauth' then now() + interval '1 hour' else null end,
               case when $2 = 'oauth' then $6 else null end,
               case when $2 = 'oauth' then now() + interval '20 days' else null end,
               now() - make_interval(days => $7),
               case when $8 then now() - interval '3 days' else null end,
               case when $8 then 'someone@autumnhc.net' else null end)
       returning id::text as id`,
      [
        input.userId,
        input.kind,
        clientId,
        input.name,
        randomBytes(16).toString("hex"),
        randomBytes(16).toString("hex"),
        input.createdDaysAgo,
        input.revoked === true,
      ],
    );
    seeded.push({ id: inserted[0].id, label: input.label, expect: input.expect });
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_ai_reconnect_by_name");
    const files = migrationFiles();
    const at = files.indexOf(BY_NAME);
    assert.ok(at > files.indexOf(CLEANUP), "it comes after the client_id cleanup");
    await applyMigrations(db.adminUrl, files.slice(0, at));
    admin = new Pool({ connectionString: db.adminUrl });
    const a = await seedUser(admin, "byname.a@autumnhc.net", "approver");
    const b = await seedUser(admin, "byname.b@autumnhc.net", "viewer");
    // Person A: three live Cursor connections under different client_ids and spellings.
    await connection({ label: "A Cursor oldest", userId: a.id, kind: "oauth", name: "Cursor", createdDaysAgo: 9, expect: "revoked" });
    await connection({ label: "A cursor older", userId: a.id, kind: "oauth", name: "  cursor ", createdDaysAgo: 5, expect: "revoked" });
    await connection({ label: "A CURSOR newest", userId: a.id, kind: "oauth", name: "CURSOR", createdDaysAgo: 1, expect: "same" });
    await connection({ label: "A Cursor revoked", userId: a.id, kind: "oauth", name: "Cursor", createdDaysAgo: 20, revoked: true, expect: "same" });
    await connection({ label: "A Claude", userId: a.id, kind: "oauth", name: "Claude", createdDaysAgo: 7, expect: "same" });
    await connection({ label: "A Claude Desktop", userId: a.id, kind: "oauth", name: "Claude  Desktop", createdDaysAgo: 6, expect: "same" });
    await connection({ label: "A key named Cursor", userId: a.id, kind: "pat", name: "Cursor", createdDaysAgo: 8, expect: "same" });
    await connection({ label: "A unnamed 1", userId: a.id, kind: "oauth", name: "  ", createdDaysAgo: 4, expect: "same" });
    await connection({ label: "A unnamed 2", userId: a.id, kind: "oauth", name: " ", createdDaysAgo: 3, expect: "same" });
    // Person B: one live Cursor.
    await connection({ label: "B Cursor", userId: b.id, kind: "oauth", name: "Cursor", createdDaysAgo: 10, expect: "same" });
  });

  after(async () => {
    if (admin) await admin.end();
    if (db) await dropTestDatabase(db.name);
  });

  test("only the same person's older live connections with the same app name are revoked", async () => {
    const before = await snapshot(db.adminUrl);
    await applyMigrations(db.adminUrl, [BY_NAME]);
    const afterSnap = await snapshot(db.adminUrl);
    for (const table of Object.keys(before)) {
      if (table === "ai_connections") continue;
      assert.deepEqual(afterSnap[table], before[table], `${table} is untouched`);
    }
    const byId = (list: string[]) => new Map(list.map((j) => [JSON.parse(j).id as string, JSON.parse(j) as Record<string, unknown>]));
    const was = byId(before.ai_connections);
    const now = byId(afterSnap.ai_connections);
    assert.equal(now.size, was.size, "no row added or deleted");
    for (const row of seeded) {
      const old = was.get(row.id)!;
      const cur = now.get(row.id)!;
      if (row.expect === "same") {
        assert.deepEqual(cur, old, `${row.label} is untouched`);
        continue;
      }
      assert.ok(cur.revoked_at, `${row.label} is revoked`);
      assert.equal(cur.revoke_reason, "replaced by reconnect", row.label);
      assert.equal(cur.revoked_by_email, "system:reconnect-cleanup", row.label);
    }
  });

  test("running it again changes nothing", async () => {
    const before = await snapshot(db.adminUrl);
    await applyMigrations(db.adminUrl, [BY_NAME]);
    assert.deepEqual(await snapshot(db.adminUrl), before);
  });
});
