import "server-only";

import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { db } from "./db";
import { isAiLevel, normalizeLevels, type AiLevel } from "./ai-levels";
import {
  ACCESS_TOKEN_TTL_S,
  AUTH_CODE_TTL_S,
  REFRESH_TOKEN_TTL_S,
  hashToken,
  newToken,
  safeEqual,
  tokenHint,
  verifyPkceS256,
} from "./ai-tokens";
import type { ClientRegistration, TokenEndpointAuthMethod } from "./ai-oauth-rules";
import { normalizeAiAppName, normalizeAiAppNameSql } from "./ai-pause-rules";
import { isMissingRelation, pgErrorCode } from "./pg-errors";

/**
 * Database side of the AI connector: registered apps, one-time codes, connections, and
 * personal keys. Only sha256 hashes of secrets are stored. Nothing here is ever deleted:
 * revoking sets revoked_at (and, once 20261029120000_ai_connection_revoke_reason.sql is applied,
 * why in revoke_reason), and codes are marked used.
 */

/** Why an older connection was revoked when the same person connected the same app again. */
export const REPLACED_BY_RECONNECT = "replaced by reconnect";
/** Why every connection was revoked by an admin's Disconnect everyone. */
export const DISCONNECT_EVERYONE_REASON = "disconnect everyone";

export type AiConnectionKind = "oauth" | "pat";

export type AiConnectionRow = {
  id: string;
  user_id: string;
  kind: AiConnectionKind;
  client_id: string | null;
  name: string;
  levels: AiLevel[];
  token_hint: string | null;
  token_expires_at: string | null;
  refresh_expires_at: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
  revoked_by_email: string | null;
  /** Why it was revoked ("replaced by reconnect", "disconnect everyone"); null before the column exists. */
  revoke_reason?: string | null;
  /** First redirect URI the app registered (apps only), to show where it lives. */
  redirect_uri?: string | null;
};

export type AiConnectionListRow = AiConnectionRow & { email: string; role: string; active: boolean };

const CONNECTION_COLUMNS = `c.id::text as id, c.user_id::text as user_id, c.kind, c.client_id, c.name, c.levels,
       c.token_hint, c.token_expires_at::text as token_expires_at,
       c.refresh_expires_at::text as refresh_expires_at, c.created_at::text as created_at,
       c.last_used_at::text as last_used_at, c.revoked_at::text as revoked_at, c.revoked_by_email,
       (to_jsonb(c)->>'revoke_reason') as revoke_reason`;

/**
 * Runs a revoking UPDATE that also records why, inside a savepoint. Before the revoke_reason column
 * exists (20261029120000 not applied yet) the same UPDATE runs without it, so revoking never fails
 * for want of the reason. `sql(withReason)` builds the statement; the reason is always `$1`.
 */
async function revokeUpdate<T extends Record<string, unknown>>(
  client: PoolClient,
  sql: (withReason: boolean) => string,
  params: unknown[],
): Promise<T[]> {
  await client.query("savepoint ai_revoke_reason");
  try {
    const { rows } = await client.query<T>(sql(true), params);
    await client.query("release savepoint ai_revoke_reason");
    return rows;
  } catch (error) {
    if (pgErrorCode(error) !== "42703") throw error;
    await client.query("rollback to savepoint ai_revoke_reason");
    const { rows } = await client.query<T>(sql(false), params);
    return rows;
  }
}

/** `, revoke_reason = $1` when the column exists. */
function reasonSet(withReason: boolean): string {
  return withReason ? ", revoke_reason = $1" : "";
}

/** Without the column `$1` is still referenced (always true), so Postgres knows its type. */
function reasonWhere(withReason: boolean): string {
  return withReason ? "" : "\n          and $1::text is not null";
}

async function inTransaction<T>(work: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await db().connect();
  try {
    await client.query("begin");
    const result = await work(client);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

function cleanLevels(raw: unknown): AiLevel[] {
  return Array.isArray(raw) ? normalizeLevels(raw.filter(isAiLevel)) : [];
}

function mapConnection<T extends { levels: unknown }>(row: T): T & { levels: AiLevel[] } {
  return { ...row, levels: cleanLevels(row.levels) };
}

// ---------------------------------------------------------------------------
// Registered apps (RFC 7591)
// ---------------------------------------------------------------------------

export type AiOAuthClient = {
  client_id: string;
  client_name: string;
  redirect_uris: string[];
  token_endpoint_auth_method: TokenEndpointAuthMethod;
  client_secret_hash: string | null;
  created_at: string;
};

export async function registerAiClient(
  input: ClientRegistration,
): Promise<{ client: AiOAuthClient; clientSecret: string | null }> {
  const clientId = `almdam_client_${randomBytes(16).toString("hex")}`;
  const clientSecret = input.token_endpoint_auth_method === "none" ? null : newToken("clientSecret");
  const { rows } = await db().query<AiOAuthClient>(
    `insert into asset_library.ai_oauth_clients
       (client_id, client_name, redirect_uris, token_endpoint_auth_method, client_secret_hash)
     values ($1, $2, $3::text[], $4, $5)
     returning client_id, client_name, redirect_uris, token_endpoint_auth_method, client_secret_hash,
               created_at::text as created_at`,
    [clientId, input.client_name, input.redirect_uris, input.token_endpoint_auth_method, clientSecret ? hashToken(clientSecret) : null],
  );
  return { client: rows[0], clientSecret };
}

export async function getAiClient(clientId: string): Promise<AiOAuthClient | null> {
  if (!clientId || clientId.length > 200) return null;
  try {
    const { rows } = await db().query<AiOAuthClient>(
      `select client_id, client_name, redirect_uris, token_endpoint_auth_method, client_secret_hash,
              created_at::text as created_at
         from asset_library.ai_oauth_clients
        where client_id = $1`,
      [clientId],
    );
    return rows[0] ?? null;
  } catch (error) {
    if (isMissingRelation(error)) return null;
    throw error;
  }
}

/** Public clients (PKCE only) need no secret. Confidential clients must send the one they were given. */
export function clientSecretOk(client: AiOAuthClient, secret: string | null): boolean {
  if (client.token_endpoint_auth_method === "none") return true;
  if (!secret || !client.client_secret_hash) return false;
  return safeEqual(hashToken(secret), client.client_secret_hash);
}

// ---------------------------------------------------------------------------
// Authorization codes
// ---------------------------------------------------------------------------

export async function createAuthorizationCode(input: {
  clientId: string;
  userId: string;
  levels: AiLevel[];
  redirectUri: string;
  codeChallenge: string;
  resource: string | null;
}): Promise<string> {
  const code = newToken("code");
  await db().query(
    `insert into asset_library.ai_oauth_codes
       (code_hash, client_id, user_id, levels, redirect_uri, code_challenge, resource, expires_at)
     values ($1, $2, $3::uuid, $4::text[], $5, $6, $7, now() + make_interval(secs => $8))`,
    [hashToken(code), input.clientId, input.userId, input.levels, input.redirectUri, input.codeChallenge, input.resource, AUTH_CODE_TTL_S],
  );
  return code;
}

/**
 * Who an unused, unexpired code belongs to, without using it up. The token endpoint checks the
 * person first, so a role with no AI level right now answers "not allowed right now" and the code
 * still works once the admin allows it again (within its 5 minutes).
 */
export async function peekAuthorizationCode(code: string, clientId: string): Promise<{ userId: string; levels: AiLevel[] } | null> {
  const { rows } = await db().query<{ user_id: string; levels: unknown }>(
    `select user_id::text as user_id, levels
       from asset_library.ai_oauth_codes
      where code_hash = $1 and client_id = $2 and used_at is null and expires_at > now()`,
    [hashToken(code), clientId],
  );
  return rows[0] ? { userId: rows[0].user_id, levels: cleanLevels(rows[0].levels) } : null;
}

export type CodeExchange =
  | { ok: true; userId: string; levels: AiLevel[]; clientId: string }
  | { ok: false; error: "invalid_grant"; description: string };

/**
 * Marks the code used in the same statement that reads it, so a code works once even when two
 * requests race. Then checks the app, redirect URI, PKCE verifier, and resource.
 */
export async function consumeAuthorizationCode(input: {
  code: string;
  clientId: string;
  redirectUri: string | null;
  codeVerifier: string;
}): Promise<CodeExchange> {
  const { rows } = await db().query<{
    client_id: string;
    user_id: string;
    levels: string[];
    redirect_uri: string;
    code_challenge: string;
  }>(
    `update asset_library.ai_oauth_codes
        set used_at = now()
      where code_hash = $1 and used_at is null and expires_at > now()
      returning client_id, user_id::text as user_id, levels, redirect_uri, code_challenge`,
    [hashToken(input.code)],
  );
  const row = rows[0];
  const invalid = (description: string): CodeExchange => ({ ok: false, error: "invalid_grant", description });
  if (!row) return invalid("That code is not valid, was already used, or expired. Connect again.");
  if (row.client_id !== input.clientId) return invalid("That code was issued to a different app.");
  if (input.redirectUri && input.redirectUri !== row.redirect_uri) return invalid("redirect_uri does not match.");
  if (!verifyPkceS256(input.codeVerifier, row.code_challenge)) return invalid("The PKCE code_verifier does not match.");
  const levels = cleanLevels(row.levels);
  if (levels.length === 0) return invalid("Nothing was granted.");
  return { ok: true, userId: row.user_id, levels, clientId: row.client_id };
}

// ---------------------------------------------------------------------------
// Connections and tokens
// ---------------------------------------------------------------------------

export type IssuedTokens = {
  connectionId: string;
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  levels: AiLevel[];
};

/** A connection that connecting again replaced. */
export type ReplacedConnection = { id: string; name: string; levels: AiLevel[] };

/**
 * A new OAuth connection for one person and one app. Connecting the same app again replaces the
 * earlier connection: in the same transaction, every live OAuth connection this person already has
 * for this client_id, or under the same app name (case and spaces ignored, `normalizeAiAppName`;
 * Cursor registers a new client_id on every reconnect, Oct 27, 2026, item 14), is revoked with
 * reason "replaced by reconnect" (revoked_by_email is the person), so a person never piles up
 * duplicate live connections for one app. Other people's connections, other app names, and
 * personal keys are never touched. Two exchanges racing for the same person take turns on an
 * advisory lock.
 */
export async function createOAuthConnection(input: {
  userId: string;
  clientId: string;
  name: string;
  levels: AiLevel[];
}): Promise<IssuedTokens & { replaced: ReplacedConnection[] }> {
  const accessToken = newToken("access");
  const refreshToken = newToken("refresh");
  const { id, replaced } = await inTransaction(async (client) => {
    // Per person, not per client_id: the same app can come back under a new client_id.
    await client.query(`select pg_advisory_xact_lock(hashtext('ai_connect:' || $1::text))`, [input.userId]);
    const appName = normalizeAiAppName(input.name);
    const old = await revokeUpdate<{ id: string; name: string; levels: unknown }>(
      client,
      (withReason) => `update asset_library.ai_connections c
          set revoked_at = now(),
              revoked_by_email = (select u.email from asset_library.app_users u where u.id = c.user_id)${reasonSet(withReason)}
        where c.user_id = $2::uuid
          and (c.client_id = $3 or ($4 <> '' and ${normalizeAiAppNameSql("c.name")} = $4))
          and c.kind = 'oauth'
          and c.revoked_at is null
          and c.refresh_expires_at > now()${reasonWhere(withReason)}
        returning c.id::text as id, c.name, c.levels`,
      [REPLACED_BY_RECONNECT, input.userId, input.clientId, appName],
    );
    const { rows } = await client.query<{ id: string }>(
      `insert into asset_library.ai_connections
         (user_id, kind, client_id, name, levels, token_hash, token_expires_at, refresh_hash, refresh_expires_at, last_used_at)
       values ($1::uuid, 'oauth', $2, $3, $4::text[], $5, now() + make_interval(secs => $6), $7,
               now() + make_interval(secs => $8), now())
       returning id::text as id`,
      [
        input.userId,
        input.clientId,
        input.name.slice(0, 100),
        input.levels,
        hashToken(accessToken),
        ACCESS_TOKEN_TTL_S,
        hashToken(refreshToken),
        REFRESH_TOKEN_TTL_S,
      ],
    );
    return { id: rows[0].id, replaced: old.map((row) => ({ id: row.id, name: row.name, levels: cleanLevels(row.levels) })) };
  });
  await db()
    .query(`update asset_library.ai_oauth_clients set last_used_at = now() where client_id = $1`, [input.clientId])
    .catch(() => undefined);
  return { connectionId: id, accessToken, refreshToken, expiresIn: ACCESS_TOKEN_TTL_S, levels: input.levels, replaced };
}

export type RefreshResult =
  | { ok: true; tokens: IssuedTokens; userId: string }
  | { ok: false; error: "invalid_grant"; description: string };

/**
 * Swaps a refresh token for a new access and refresh token on the same connection. The old
 * refresh token stops working in the same statement.
 */
export async function rotateRefreshToken(input: { refreshToken: string; clientId: string }): Promise<RefreshResult> {
  const accessToken = newToken("access");
  const refreshToken = newToken("refresh");
  const { rows } = await db().query<{ id: string; user_id: string; levels: string[] }>(
    `update asset_library.ai_connections
        set token_hash = $3,
            token_expires_at = now() + make_interval(secs => $4),
            refresh_hash = $5,
            refresh_expires_at = now() + make_interval(secs => $6),
            last_used_at = now()
      where refresh_hash = $1
        and client_id = $2
        and kind = 'oauth'
        and revoked_at is null
        and refresh_expires_at > now()
      returning id::text as id, user_id::text as user_id, levels`,
    [hashToken(input.refreshToken), input.clientId, hashToken(accessToken), ACCESS_TOKEN_TTL_S, hashToken(refreshToken), REFRESH_TOKEN_TTL_S],
  );
  const row = rows[0];
  if (!row) {
    return { ok: false, error: "invalid_grant", description: "That refresh token is not valid, was revoked, or expired. Connect again." };
  }
  return {
    ok: true,
    userId: row.user_id,
    tokens: { connectionId: row.id, accessToken, refreshToken, expiresIn: ACCESS_TOKEN_TTL_S, levels: cleanLevels(row.levels) },
  };
}

export async function createPersonalKey(input: {
  userId: string;
  name: string;
  levels: AiLevel[];
  expiresAt: Date | null;
}): Promise<{ connectionId: string; token: string; hint: string }> {
  const token = newToken("pat");
  const hint = tokenHint(token);
  const { rows } = await db().query<{ id: string }>(
    `insert into asset_library.ai_connections (user_id, kind, name, levels, token_hash, token_hint, token_expires_at)
     values ($1::uuid, 'pat', $2, $3::text[], $4, $5, $6::timestamptz)
     returning id::text as id`,
    [input.userId, input.name.slice(0, 100), input.levels, hashToken(token), hint, input.expiresAt?.toISOString() ?? null],
  );
  return { connectionId: rows[0].id, token, hint };
}

export type TokenLookup = AiConnectionRow & {
  email: string;
  role: string;
  active: boolean;
};

/** Live connection for an access token or personal key: not revoked and not expired. */
export async function findConnectionByToken(token: string): Promise<TokenLookup | null> {
  const { rows } = await db().query<TokenLookup>(
    `select ${CONNECTION_COLUMNS}, u.email, u.role::text as role, u.active
       from asset_library.ai_connections c
       join asset_library.app_users u on u.id = c.user_id
      where c.token_hash = $1
        and c.revoked_at is null
        and (c.token_expires_at is null or c.token_expires_at > now())`,
    [hashToken(token)],
  );
  return rows[0] ? mapConnection(rows[0]) : null;
}

/** Connection by id, for download links: live and not revoked. Personal keys past expiry are refused. */
export async function findLiveConnection(id: string): Promise<TokenLookup | null> {
  const { rows } = await db().query<TokenLookup>(
    `select ${CONNECTION_COLUMNS}, u.email, u.role::text as role, u.active
       from asset_library.ai_connections c
       join asset_library.app_users u on u.id = c.user_id
      where c.id = $1::uuid
        and c.revoked_at is null
        and (c.kind = 'oauth' or c.token_expires_at is null or c.token_expires_at > now())
        and (c.kind = 'pat' or c.refresh_expires_at > now())`,
    [id],
  );
  return rows[0] ? mapConnection(rows[0]) : null;
}

/** At most once a minute per connection, so busy AI apps do not write on every call. */
export async function touchConnection(id: string): Promise<void> {
  await db().query(
    `update asset_library.ai_connections
        set last_used_at = now()
      where id = $1::uuid and (last_used_at is null or last_used_at < now() - interval '1 minute')`,
    [id],
  );
}

export async function listUserConnections(userId: string): Promise<AiConnectionRow[]> {
  try {
    const { rows } = await db().query<AiConnectionRow>(
      `select ${CONNECTION_COLUMNS},
              (select k.redirect_uris[1] from asset_library.ai_oauth_clients k where k.client_id = c.client_id) as redirect_uri
         from asset_library.ai_connections c
        where c.user_id = $1::uuid
          and (c.revoked_at is null or c.revoked_at > now() - interval '30 days')
        order by c.revoked_at is not null, c.created_at desc
        limit 100`,
      [userId],
    );
    return rows.map(mapConnection);
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

/** How many live connected apps and personal keys there are (the same "live" as listAllLiveConnections). */
export async function countLiveConnections(): Promise<{ apps: number; keys: number }> {
  try {
    const { rows } = await db().query<{ apps: number; keys: number }>(
      `select count(*) filter (where c.kind = 'oauth')::int as apps, count(*) filter (where c.kind = 'pat')::int as keys
         from asset_library.ai_connections c
        where c.revoked_at is null
          and (c.kind = 'oauth' or c.token_expires_at is null or c.token_expires_at > now())
          and (c.kind = 'pat' or c.refresh_expires_at > now())`,
    );
    return { apps: Number(rows[0]?.apps) || 0, keys: Number(rows[0]?.keys) || 0 };
  } catch (error) {
    if (isMissingRelation(error)) return { apps: 0, keys: 0 };
    throw error;
  }
}

/** Every live connection, newest first. Admin view. */
export async function listAllLiveConnections(limit = 200): Promise<AiConnectionListRow[]> {
  try {
    const { rows } = await db().query<AiConnectionListRow>(
      `select ${CONNECTION_COLUMNS}, u.email, u.role::text as role, u.active
         from asset_library.ai_connections c
         join asset_library.app_users u on u.id = c.user_id
        where c.revoked_at is null
          and (c.kind = 'oauth' or c.token_expires_at is null or c.token_expires_at > now())
          and (c.kind = 'pat' or c.refresh_expires_at > now())
        order by c.last_used_at desc nulls last, c.created_at desc
        limit $1`,
      [limit],
    );
    return rows.map(mapConnection);
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

export async function getConnection(id: string): Promise<AiConnectionListRow | null> {
  const { rows } = await db().query<AiConnectionListRow>(
    `select ${CONNECTION_COLUMNS}, u.email, u.role::text as role, u.active
       from asset_library.ai_connections c
       join asset_library.app_users u on u.id = c.user_id
      where c.id = $1::uuid`,
    [id],
  );
  return rows[0] ? mapConnection(rows[0]) : null;
}

/** Revoke one connection. `ownerId` limits it to that person's own; admins pass null. */
export async function revokeConnection(input: {
  id: string;
  ownerId: string | null;
  byEmail: string;
}): Promise<AiConnectionRow | null> {
  const { rows } = await db().query<AiConnectionRow>(
    `update asset_library.ai_connections c
        set revoked_at = now(), revoked_by_email = $3
      where c.id = $1::uuid
        and c.revoked_at is null
        and ($2::uuid is null or c.user_id = $2::uuid)
      returning ${CONNECTION_COLUMNS}`,
    [input.id, input.ownerId, input.byEmail],
  );
  return rows[0] ? mapConnection(rows[0]) : null;
}

export type RevokedEveryone = {
  /** Connected apps (OAuth) that were live. */
  apps: number;
  /** Personal keys that were live. */
  keys: number;
  /** Different people whose apps or keys were disconnected. */
  people: number;
  ids: string[];
};

/**
 * Disconnect everyone (Settings → Integrations → AI apps): revokes every live connection and
 * personal key at once, in one statement, with reason "disconnect everyone", and marks every
 * unexchanged consent code used in the same transaction. Live means what
 * listAllLiveConnections lists: not revoked, an app whose refresh token has not expired, or a key
 * that has not expired. Permanent: every app has to connect again and every key has to be made
 * again. Rows are kept (revoked_at), never deleted.
 */
export async function revokeAllLiveConnections(byEmail: string): Promise<RevokedEveryone> {
  const rows = await inTransaction(async (client) => {
    // Codes from the consent screen that were not exchanged yet would otherwise make a new live
    // connection right after; they are marked used in the same transaction.
    await client.query(`update asset_library.ai_oauth_codes set used_at = now() where used_at is null and expires_at > now()`);
    return revokeUpdate<{ id: string; kind: AiConnectionKind; user_id: string }>(
      client,
      (withReason) => `update asset_library.ai_connections c
          set revoked_at = now(), revoked_by_email = $2${reasonSet(withReason)}
        where c.revoked_at is null
          and (c.kind = 'oauth' or c.token_expires_at is null or c.token_expires_at > now())
          and (c.kind = 'pat' or c.refresh_expires_at > now())${reasonWhere(withReason)}
        returning c.id::text as id, c.kind, c.user_id::text as user_id`,
      [DISCONNECT_EVERYONE_REASON, byEmail],
    );
  });
  return {
    apps: rows.filter((row) => row.kind === "oauth").length,
    keys: rows.filter((row) => row.kind === "pat").length,
    people: new Set(rows.map((row) => row.user_id)).size,
    ids: rows.map((row) => row.id),
  };
}

/** RFC 7009: revoke the connection behind an access or refresh token. Unknown tokens are fine. */
export async function revokeByToken(token: string, clientId: string | null): Promise<AiConnectionRow | null> {
  const hash = hashToken(token);
  const { rows } = await db().query<AiConnectionRow>(
    `update asset_library.ai_connections c
        set revoked_at = now(), revoked_by_email = 'ai-app'
      where (c.token_hash = $1 or c.refresh_hash = $1)
        and c.revoked_at is null
        and ($2::text is null or c.client_id = $2)
      returning ${CONNECTION_COLUMNS}`,
    [hash, clientId],
  );
  return rows[0] ? mapConnection(rows[0]) : null;
}

/** The app_users row behind a code or refresh token: re-checked before any token is issued. */
export async function getPersonForAi(userId: string): Promise<{ id: string; email: string; role: string; active: boolean } | null> {
  const { rows } = await db().query<{ id: string; email: string; role: string; active: boolean }>(
    `select id::text as id, email, role::text as role, active from asset_library.app_users where id = $1::uuid`,
    [userId],
  );
  return rows[0] ?? null;
}

/** Owner of a live refresh token, so the person can be re-checked before it is swapped. */
export async function findConnectionByRefresh(refreshToken: string, clientId: string): Promise<{ id: string; user_id: string; levels: AiLevel[] } | null> {
  const { rows } = await db().query<{ id: string; user_id: string; levels: unknown }>(
    `select id::text as id, user_id::text as user_id, levels
       from asset_library.ai_connections
      where refresh_hash = $1 and client_id = $2 and kind = 'oauth'
        and revoked_at is null and refresh_expires_at > now()`,
    [hashToken(refreshToken), clientId],
  );
  return rows[0] ? { ...rows[0], levels: cleanLevels(rows[0].levels) } : null;
}
