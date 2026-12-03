import "server-only";
import { Pool } from "pg";

/**
 * Server-side Postgres client. Connects directly to the shared
 * "shared-internal-tools" Supabase project as asset_library_app — a dedicated
 * role with grants scoped to the asset_library schema only (no DELETE/TRUNCATE,
 * nothing in public). Same pattern as copy_library: bypasses PostgREST, so the
 * schema is not reachable through the project's anon/service_role keys.
 */
let pool: Pool | undefined;

export function db(): Pool {
  if (pool) return pool;

  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error(
      "Missing DATABASE_URL. Copy .env.example to .env.local and fill in the asset_library_app connection string.",
    );
  }

  pool = new Pool({
    connectionString,
    ssl: process.env.DATABASE_SSL === "false" ? undefined : { rejectUnauthorized: false },
  });
  // An idle connection the server ends (a restart, a timeout) must not crash the process.
  pool.on("error", (error) => console.error("[db] idle connection error", error.name));
  return pool;
}
