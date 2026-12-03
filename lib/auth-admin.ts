import "server-only";
import { createHash } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { insertAuditRows } from "./audit";
import { ACCOUNT_SETUP_ACTION, accountSetupLimited } from "./auth-rules";
import { db } from "./db";

/**
 * Supabase Auth admin calls, server only (SUPABASE_SERVICE_ROLE_KEY, never sent to a browser).
 *
 * Sign-in is email and password only, so a person who has no Supabase account yet (a new
 * allowed-domain address, or a pre-approved email) needs one before a set-password email can
 * reach them: `resetPasswordForEmail` sends nothing to an address Supabase does not know. The
 * removed sign-in link created that account (`signInWithOtp` with `shouldCreateUser`); this does
 * the same, only after the caller's allow / invite / active check, and with no password and no
 * session, so nobody is signed in by it.
 */

let client: SupabaseClient | null | undefined;

function adminClient(): SupabaseClient | null {
  if (client !== undefined) return client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  client = url && key
    ? createClient(url, key, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
        // A stalled Supabase call must not hold up the sign-in page.
        global: { fetch: (input, init) => fetch(input, { ...init, signal: AbortSignal.timeout(8000) }) },
      })
    : null;
  return client;
}

export type EnsureAuthUser = "created" | "exists" | "unavailable";

/**
 * Makes sure Supabase Auth has an account for this email (already checked by the caller). An
 * existing account is left exactly as it is. Errors are logged by code only, never the email.
 */
export async function ensureAuthAccount(email: string): Promise<EnsureAuthUser> {
  const admin = adminClient();
  if (!admin) return "unavailable";
  const { error } = await admin.auth.admin.createUser({ email, email_confirm: true });
  if (!error) return "created";
  const code = String((error as { code?: string }).code ?? "");
  if (code === "email_exists" || code === "user_already_exists") return "exists";
  console.error("[auth] could not create the account for a set-password email", code || error.name);
  return "unavailable";
}

/** Keyed hash of the caller's address (never stored raw), as the share-link limiter does. */
function ipHash(ip: string): string {
  return createHash("sha256").update(ip).update(process.env.DATABASE_URL ?? "").digest("hex");
}

/** One lock for every first-time setup, so two requests never take the same free slot. */
const ACCOUNT_SETUP_LOCK = 4_177_366;

/**
 * First time here: makes the Supabase account, at most ACCOUNT_SETUP_PER_IP_HOUR attempts per
 * address and ACCOUNT_SETUP_TOTAL_HOUR in all per hour. Each attempt first reserves its slot: an
 * always-written audit row (`user.account_setup`, the email and the address hash), counted and
 * inserted under a transaction-scoped advisory lock and committed before Supabase is called. So a
 * burst cannot pass the same count, no connection or lock is held during the Supabase call, and an
 * account whose creation outcome is unknown is still counted. Over the limit, or when the slot
 * cannot be reserved, nothing is created ("limited" / "unavailable"); the caller answers with the
 * same neutral message either way.
 */
export async function setUpFirstTimeAccount(email: string, ip: string): Promise<EnsureAuthUser | "limited"> {
  const hash = ipHash(ip);
  let client;
  try {
    client = await db().connect();
  } catch {
    console.error("[auth] first-time account: database unavailable; nothing created");
    return "unavailable";
  }
  try {
    await client.query("begin");
    await client.query("set local lock_timeout = '5s'");
    await client.query("select pg_advisory_xact_lock($1)", [ACCOUNT_SETUP_LOCK]);
    const { rows } = await client.query<{ ip: number; total: number }>(
      `select count(*) filter (where after->>'ip_hash' = $2)::int as ip, count(*)::int as total
         from asset_library.audit_log
        where action = $1 and occurred_at > now() - interval '1 hour'`,
      [ACCOUNT_SETUP_ACTION, hash],
    );
    if (accountSetupLimited(rows[0] ?? { ip: 0, total: 0 })) {
      await client.query("rollback");
      console.warn("[auth] first-time account limit reached; nothing created");
      return "limited";
    }
    await insertAuditRows(client, {
      action: ACCOUNT_SETUP_ACTION,
      entityType: "user",
      entityId: email,
      summary: "First-time sign-in account requested (“First time here? Set a password”)",
      after: { ip_hash: hash },
    });
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    console.error("[auth] first-time account: could not reserve a slot; nothing created", (error as { code?: string }).code ?? "");
    return "unavailable";
  } finally {
    client.release();
  }
  return ensureAuthAccount(email);
}
