/**
 * Throwaway Postgres databases for tests that need real SQL (migrations, grants, triggers, and
 * route handlers called directly). Test-only: nothing in the app imports this.
 *
 * Set `ALMDAM_TEST_ADMIN_URL` to a superuser connection string on a local, disposable server
 * (for example `postgres://postgres@localhost:5432/postgres`). Tests that need a database skip
 * themselves when it is not set, so the plain unit suite still runs anywhere.
 *
 * A database is built the way production was: every file in supabase/migrations, in name order,
 * on top of the few Supabase pieces those files assume (the extensions/auth schemas, the anon,
 * authenticated, and service_role roles, `auth.uid()`). pg_net is not shipped with plain
 * Postgres, so when it is missing its one `create extension` line is swapped for a stub with the
 * same two objects the relay functions call. The app then connects as `asset_library_app`, with
 * exactly the grants and RLS policies the migrations give it.
 */

import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Client } from "pg";

export const MIGRATIONS_DIR = path.join(__dirname, "..", "..", "supabase", "migrations");
export const APP_ROLE_PASSWORD = "almdam_test_only";

export function testAdminUrl(): string | null {
  const url = process.env.ALMDAM_TEST_ADMIN_URL?.trim();
  return url ? url : null;
}

/** Skip reason for `test(name, { skip }, fn)` when no test server is configured. */
export function dbSkipReason(): string | false {
  return testAdminUrl() ? false : "set ALMDAM_TEST_ADMIN_URL to a disposable Postgres superuser URL to run this";
}

export function migrationFiles(): string[] {
  return readdirSync(MIGRATIONS_DIR)
    .filter((name) => name.endsWith(".sql"))
    .sort();
}

function withDatabase(url: string, database: string): string {
  const parsed = new URL(url);
  parsed.pathname = `/${database}`;
  return parsed.toString();
}

function withUser(url: string, user: string, password: string): string {
  const parsed = new URL(url);
  parsed.username = user;
  parsed.password = password;
  return parsed.toString();
}

async function withClient<T>(url: string, run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/**
 * Roles are shared by every database on the server, so two test files setting up at once (node
 * --test runs files in parallel) can collide on the same role row ("tuple concurrently updated").
 * Setup that touches roles holds one advisory lock on the admin database, so it runs one at a time.
 */
const SETUP_LOCK_KEY = 4_177_365;

async function withSetupLock<T>(run: () => Promise<T>): Promise<T> {
  const admin = testAdminUrl();
  if (!admin) return run();
  return withClient(admin, async (client) => {
    await client.query(`select pg_advisory_lock($1)`, [SETUP_LOCK_KEY]);
    try {
      return await run();
    } finally {
      await client.query(`select pg_advisory_unlock($1)`, [SETUP_LOCK_KEY]);
    }
  });
}

const SUPABASE_STUBS = `
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;
create schema if not exists extensions;
create schema if not exists auth;
create table if not exists auth.users (id uuid primary key, email text);
create or replace function auth.uid() returns uuid language sql stable as 'select null::uuid';
`;

const PG_NET_LINE = /create extension if not exists pg_net with schema extensions;/i;
const PG_NET_STUB = `
create schema if not exists net;
create table if not exists net._http_response (id bigint primary key, status_code integer);
create sequence if not exists net.request_seq;
create or replace function net.http_post(url text, body jsonb default '{}'::jsonb, params jsonb default '{}'::jsonb,
  headers jsonb default '{}'::jsonb, timeout_milliseconds integer default 5000)
returns bigint language sql as 'select nextval(''net.request_seq'')';
`;

export type TestDatabase = {
  name: string;
  /** Superuser connection to this database (migrations, seeding legacy rows). */
  adminUrl: string;
  /** The app's own role, as production connects. */
  appUrl: string;
};

/** Drops and recreates `name`, then adds the Supabase pieces the migrations expect. */
export async function createTestDatabase(name: string): Promise<TestDatabase> {
  const admin = testAdminUrl();
  if (!admin) throw new Error("ALMDAM_TEST_ADMIN_URL is not set.");
  if (!/^[a-z0-9_]+$/.test(name)) throw new Error(`Bad test database name: ${name}`);
  await withClient(admin, async (client) => {
    await client.query(
      `select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`,
      [name],
    );
    await client.query(`drop database if exists ${name}`);
    await client.query(`create database ${name}`);
  });
  const adminUrl = withDatabase(admin, name);
  await withSetupLock(() => withClient(adminUrl, (client) => client.query(SUPABASE_STUBS)));
  return { name, adminUrl, appUrl: withUser(adminUrl, "asset_library_app", APP_ROLE_PASSWORD) };
}

/** Applies migration files in order (each one as a single multi-statement batch, like psql -f). */
export async function applyMigrations(adminUrl: string, files: readonly string[]): Promise<void> {
  await withSetupLock(() => applyMigrationsNow(adminUrl, files));
}

async function applyMigrationsNow(adminUrl: string, files: readonly string[]): Promise<void> {
  await withClient(adminUrl, async (client) => {
    const { rows } = await client.query<{ n: number }>(
      `select count(*)::int as n from pg_available_extensions where name = 'pg_net'`,
    );
    const hasPgNet = (rows[0]?.n ?? 0) > 0;
    for (const file of files) {
      let sql = readFileSync(path.join(MIGRATIONS_DIR, file), "utf8");
      if (!hasPgNet && PG_NET_LINE.test(sql)) sql = sql.replace(PG_NET_LINE, PG_NET_STUB);
      try {
        await client.query(sql);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`Migration ${file} failed: ${message}`);
      }
    }
    // The first migration creates the role with LOGIN and no password (set out-of-band in production).
    await client.query(`alter role asset_library_app password '${APP_ROLE_PASSWORD}'`);
  });
}

/** Runs one ad-hoc statement batch as the superuser (seeding legacy rows, verification queries). */
export async function adminQuery<T extends Record<string, unknown>>(
  adminUrl: string,
  sql: string,
  params: unknown[] = [],
): Promise<T[]> {
  return withClient(adminUrl, async (client) => (await client.query<T>(sql, params)).rows);
}

export async function dropTestDatabase(name: string): Promise<void> {
  const admin = testAdminUrl();
  if (!admin) return;
  await withClient(admin, async (client) => {
    await client.query(
      `select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()`,
      [name],
    );
    await client.query(`drop database if exists ${name}`);
  });
}
