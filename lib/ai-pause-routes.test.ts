/**
 * AI connection fixes (Oct 26, 2026, items 13A, 13B, 13D), called directly: the MCP endpoint
 * (POST /api/mcp), the OAuth token endpoint, the download-link route, and the admin's Disconnect
 * everyone action, with real tokens and real SQL on a database built from every migration
 * (lib/test-support/pg-harness.ts). Faked: only sign-in plumbing and Next's request helpers
 * (lib/test-support/route-harness.ts).
 *
 *   13A  AI apps off: MCP calls and token refreshes answer 503 temporarily unavailable with
 *        Retry-After, no WWW-Authenticate and never invalid_grant, and the refresh token is not
 *        consumed or rotated, so the app carries on when AI apps are back on. A temporary role block
 *        (a guest, or a role or person with no AI level) answers 403 with no WWW-Authenticate and
 *        keeps the refresh token. Only revoked, expired, unknown, or deactivated answers 401
 *        invalid_token (with WWW-Authenticate) or invalid_grant.
 *   13B  Connecting the same app again (same person, same client_id) revokes the earlier live
 *        connection in the same transaction with revoke reason "replaced by reconnect"; other apps,
 *        other people, and personal keys are untouched.
 *   13D  Disconnect everyone (admins only, confirm required) revokes every live connection and
 *        personal key with reason "disconnect everyone", leaves rows already revoked as they were,
 *        and writes one Activity row.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedUser, setSetting, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();

type Handler = (request: Request) => Promise<Response>;
type TicketHandler = (request: Request, context: { params: Promise<{ ticket: string }> }) => Promise<Response>;
type Levels = ("read" | "contribute" | "review" | "admin")[];
type Notice = { ok: boolean; message: string };

const ORIGIN = "http://localhost:3000";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("AI connection fixes: pause, role block, reconnect, disconnect everyone", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let mcp: { POST: Handler };
  let token: { POST: Handler };
  let download: { GET: TicketHandler };
  let conn: {
    createPersonalKey: (input: { userId: string; name: string; levels: Levels; expiresAt: Date | null }) => Promise<{ connectionId: string; token: string }>;
    createOAuthConnection: (input: { userId: string; clientId: string; name: string; levels: Levels }) => Promise<{
      connectionId: string;
      accessToken: string;
      refreshToken: string;
      replaced: { id: string }[];
    }>;
    registerAiClient: (input: { client_name: string; redirect_uris: string[]; token_endpoint_auth_method: "none" }) => Promise<{ client: { client_id: string } }>;
    createAuthorizationCode: (input: {
      clientId: string;
      userId: string;
      levels: Levels;
      redirectUri: string;
      codeChallenge: string;
      resource: string | null;
    }) => Promise<string>;
  };
  let tickets: {
    downloadTicketKey: (secret: string) => Buffer | null;
    signDownloadTicket: (payload: unknown, key: Buffer) => string;
    ticketExpiry: () => number;
  };
  let actions: { disconnectEveryoneAction: (prev: unknown, form: FormData) => Promise<Notice> };
  const people = {} as Record<"viewer" | "approver" | "admin" | "other", SeedUser>;
  let clientId = "";
  let otherClientId = "";

  async function aiOn(on: boolean) {
    await setSetting(admin, "ai_connector_enabled", on);
  }

  async function rpc(bearer: string | null, method = "tools/list", rpcParams: Record<string, unknown> = {}) {
    const res = await mcp.POST(
      jsonRequest("/api/mcp", "POST", { jsonrpc: "2.0", id: 1, method, params: rpcParams }, {
        ...(bearer ? { authorization: `Bearer ${bearer}` } : {}),
        accept: "application/json, text/event-stream",
      }),
    );
    const raw = await res.text();
    harness.dropAfter();
    return { status: res.status, headers: res.headers, raw };
  }

  async function tokenCall(body: Record<string, string>) {
    const res = await token.POST(
      new Request(`${ORIGIN}/api/mcp/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(body).toString(),
      }),
    );
    const json = (await res.json()) as Record<string, unknown>;
    // Connect and disconnect rows are written after the response; keep them.
    await settle();
    return { status: res.status, headers: res.headers, json };
  }

  /** Activity rows are written after the response, through a dynamic import: let them land. */
  async function settle() {
    await sleep(30);
    await harness.flushAfter();
    await sleep(60);
  }

  async function connectionRow(id: string) {
    const { rows } = await admin.query<{
      revoked_at: Date | null;
      revoked_by_email: string | null;
      revoke_reason: string | null;
      refresh_hash: string | null;
      token_hash: string;
    }>(`select revoked_at, revoked_by_email, revoke_reason, refresh_hash, token_hash from asset_library.ai_connections where id = $1`, [id]);
    return rows[0];
  }

  async function oauthConnection(user: SeedUser, client = clientId, levels: Levels = ["read"]) {
    return conn.createOAuthConnection({ userId: user.id, clientId: client, name: "Test app", levels });
  }

  /** Connects through the real token endpoint (authorization_code + PKCE S256). */
  async function connectViaCode(user: SeedUser, client = clientId) {
    const verifier = randomBytes(40).toString("base64url");
    const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
    const code = await conn.createAuthorizationCode({
      clientId: client,
      userId: user.id,
      levels: ["read"],
      redirectUri: "https://app.example.test/callback",
      codeChallenge: challenge,
      resource: null,
    });
    return { code, verifier, call: () => tokenCall({ grant_type: "authorization_code", client_id: client, code, code_verifier: verifier, redirect_uri: "https://app.example.test/callback" }) };
  }

  before(async () => {
    process.env.CRON_SECRET = "test-cron-secret-for-ai-pause";
    db = await createTestDatabase("almdam_t_ai_pause");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    harness = installRouteHarness(db.appUrl);
    people.viewer = await seedUser(admin, "pause.viewer@autumnhc.net", "viewer");
    people.approver = await seedUser(admin, "pause.approver@autumnhc.net", "approver");
    people.admin = await seedUser(admin, "pause.admin@autumnhc.net", "admin");
    people.other = await seedUser(admin, "pause.other@autumnhc.net", "approver");
    // Everyone may use Read, so the role-limit cases below change only what they mean to.
    await setSetting(admin, "ai_max_level_viewer", "read");
    conn = load("lib/ai-connections.ts");
    tickets = load("lib/ai-download-ticket.ts");
    mcp = load<{ POST: Handler }>("app/api/mcp/route.ts");
    token = load<{ POST: Handler }>("app/api/mcp/oauth/token/route.ts");
    download = load<{ GET: TicketHandler }>("app/api/mcp/download/[ticket]/route.ts");
    actions = load("app/(staff)/settings/ai-connector-actions.ts");
    clientId = (await conn.registerAiClient({ client_name: "Claude", redirect_uris: ["https://app.example.test/callback"], token_endpoint_auth_method: "none" })).client.client_id;
    otherClientId = (await conn.registerAiClient({ client_name: "Cursor", redirect_uris: ["https://app.example.test/callback"], token_endpoint_auth_method: "none" })).client.client_id;
    await aiOn(true);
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

  // ---------------------------------------------------------------------------------------------
  // 13A: paused, not allowed right now, dead
  // ---------------------------------------------------------------------------------------------

  describe("13A: MCP calls", () => {
    test("AI apps off: 503 with Retry-After and no WWW-Authenticate, for a good token and a bad one", async () => {
      const key = await conn.createPersonalKey({ userId: people.viewer.id, name: "pause key", levels: ["read"], expiresAt: null });
      assert.equal((await rpc(key.token)).status, 200, "works while on");
      await aiOn(false);
      try {
        for (const bearer of [key.token, "almdam_pat_not-a-real-token-at-all-000000000000000", null]) {
          const res = await rpc(bearer);
          assert.equal(res.status, 503, `paused for ${bearer ? "a token" : "no token"}`);
          assert.equal(res.headers.get("retry-after"), "300");
          assert.equal(res.headers.get("www-authenticate"), null, "never sends the app back through sign-in");
          assert.match(res.raw, /paused/i);
          assert.doesNotMatch(res.raw, /invalid_token|invalid_grant/);
        }
      } finally {
        await aiOn(true);
      }
      assert.equal((await rpc(key.token)).status, 200, "the same key works again once AI apps are on");
    });

    test("a guest, or a role or person with no AI level: 403 without WWW-Authenticate; works again when allowed", async () => {
      const person = await seedUser(admin, `pause.block.${randomUUID().slice(0, 6)}@autumnhc.net`, "viewer");
      const key = await conn.createPersonalKey({ userId: person.id, name: "block key", levels: ["read"], expiresAt: null });
      assert.equal((await rpc(key.token)).status, 200);

      await admin.query(`update asset_library.app_users set role = 'guest' where id = $1`, [person.id]);
      let res = await rpc(key.token);
      assert.equal(res.status, 403, "guest");
      assert.equal(res.headers.get("www-authenticate"), null);
      assert.equal(res.headers.get("retry-after"), null);
      assert.match(res.raw, /not allowed to use an AI app right now/);

      await admin.query(`update asset_library.app_users set role = 'viewer' where id = $1`, [person.id]);
      await setSetting(admin, "ai_max_level_viewer", "none");
      res = await rpc(key.token);
      assert.equal(res.status, 403, "role limit none");
      assert.equal(res.headers.get("www-authenticate"), null);

      await setSetting(admin, "ai_max_level_viewer", "read");
      await admin.query(`insert into asset_library.ai_user_overrides (user_id, max_level) values ($1, 'none')`, [person.id]);
      res = await rpc(key.token);
      assert.equal(res.status, 403, "person limit none");
      assert.equal(res.headers.get("www-authenticate"), null);

      await admin.query(`delete from asset_library.ai_user_overrides where user_id = $1`, [person.id]);
      assert.equal((await rpc(key.token)).status, 200, "the connection was kept the whole time");
    });

    test("only revoked, expired, unknown, missing, or deactivated answer 401 with WWW-Authenticate", async () => {
      const revoked = await conn.createPersonalKey({ userId: people.viewer.id, name: "revoked", levels: ["read"], expiresAt: null });
      await admin.query(`update asset_library.ai_connections set revoked_at = now() where id = $1`, [revoked.connectionId]);
      const expired = await conn.createPersonalKey({ userId: people.viewer.id, name: "expired", levels: ["read"], expiresAt: new Date(Date.now() + 60_000) });
      await admin.query(`update asset_library.ai_connections set token_expires_at = now() - interval '1 minute' where id = $1`, [expired.connectionId]);
      const gone = await seedUser(admin, `pause.gone.${randomUUID().slice(0, 6)}@autumnhc.net`, "viewer");
      const goneKey = await conn.createPersonalKey({ userId: gone.id, name: "gone", levels: ["read"], expiresAt: null });
      await admin.query(`update asset_library.app_users set active = false where id = $1`, [gone.id]);
      const app = await oauthConnection(people.approver, otherClientId);
      await admin.query(`update asset_library.ai_connections set token_expires_at = now() - interval '1 minute' where id = $1`, [app.connectionId]);

      const cases: [string, string | null][] = [
        ["revoked key", revoked.token],
        ["expired key", expired.token],
        ["expired access token", app.accessToken],
        ["deactivated account", goneKey.token],
        ["unknown token", "almdam_pat_unknownunknownunknownunknownunknown000"],
        ["no token", null],
      ];
      for (const [label, bearer] of cases) {
        const res = await rpc(bearer);
        assert.equal(res.status, 401, label);
        assert.match(res.headers.get("www-authenticate") ?? "", /^Bearer resource_metadata=.*error="invalid_token"/, label);
        assert.equal(res.headers.get("retry-after"), null, label);
      }
    });

    test("download links made earlier answer 503 with Retry-After while paused", async () => {
      const key = await conn.createPersonalKey({ userId: people.viewer.id, name: "dl key", levels: ["read"], expiresAt: null });
      const k = tickets.downloadTicketKey(process.env.CRON_SECRET!)!;
      const ticket = tickets.signDownloadTicket({ v: 1, k: "asset", c: key.connectionId, a: randomUUID(), e: tickets.ticketExpiry() }, k);
      await aiOn(false);
      try {
        const res = await download.GET(jsonRequest(`/api/mcp/download/${ticket}`, "GET"), params({ ticket }));
        assert.equal(res.status, 503);
        assert.equal(res.headers.get("retry-after"), "300");
      } finally {
        await aiOn(true);
      }
    });
  });

  describe("13A: token endpoint", () => {
    test("refresh while paused: 503 temporarily_unavailable with Retry-After; nothing rotated; works after", async () => {
      const app = await oauthConnection(people.viewer);
      const before = await connectionRow(app.connectionId);
      await aiOn(false);
      try {
        const res = await tokenCall({ grant_type: "refresh_token", client_id: clientId, refresh_token: app.refreshToken });
        assert.equal(res.status, 503);
        assert.equal(res.json.error, "temporarily_unavailable");
        assert.notEqual(res.json.error, "invalid_grant");
        assert.equal(res.headers.get("retry-after"), "300");
        assert.equal(res.headers.get("www-authenticate"), null);
      } finally {
        await aiOn(true);
      }
      const during = await connectionRow(app.connectionId);
      assert.equal(during.refresh_hash, before.refresh_hash, "the refresh token was not consumed");
      assert.equal(during.token_hash, before.token_hash);
      assert.equal(during.revoked_at, null);

      const back = await tokenCall({ grant_type: "refresh_token", client_id: clientId, refresh_token: app.refreshToken });
      assert.equal(back.status, 200, "the same refresh token works once AI apps are back on");
      assert.equal(typeof back.json.access_token, "string");
      assert.equal((await rpc(String(back.json.access_token))).status, 200);
      const again = await tokenCall({ grant_type: "refresh_token", client_id: clientId, refresh_token: app.refreshToken });
      assert.equal(again.status, 400, "a used refresh token is dead after a real rotation");
      assert.equal(again.json.error, "invalid_grant");
    });

    test("a code exchange while paused is 503 and leaves the code unused", async () => {
      const person = await seedUser(admin, `pause.code.${randomUUID().slice(0, 6)}@autumnhc.net`, "viewer");
      const flow = await connectViaCode(person);
      await aiOn(false);
      try {
        const res = await flow.call();
        assert.equal(res.status, 503);
        assert.equal(res.json.error, "temporarily_unavailable");
        assert.equal(res.headers.get("retry-after"), "300");
      } finally {
        await aiOn(true);
      }
      const { rows } = await admin.query(`select used_at from asset_library.ai_oauth_codes where user_id = $1`, [person.id]);
      assert.equal(rows[0].used_at, null);
      assert.equal((await flow.call()).status, 200, "the code still works once AI apps are on");
    });

    test("role block on refresh: 403 access_denied, not invalid_grant, and the refresh token is kept", async () => {
      const person = await seedUser(admin, `pause.rblock.${randomUUID().slice(0, 6)}@autumnhc.net`, "viewer");
      const app = await oauthConnection(person);
      const before = await connectionRow(app.connectionId);
      await admin.query(`update asset_library.app_users set role = 'guest' where id = $1`, [person.id]);
      let res = await tokenCall({ grant_type: "refresh_token", client_id: clientId, refresh_token: app.refreshToken });
      assert.equal(res.status, 403);
      assert.equal(res.json.error, "access_denied");
      assert.match(String(res.json.error_description), /right now/);
      await admin.query(`update asset_library.app_users set role = 'viewer' where id = $1`, [person.id]);
      await setSetting(admin, "ai_max_level_viewer", "none");
      res = await tokenCall({ grant_type: "refresh_token", client_id: clientId, refresh_token: app.refreshToken });
      assert.equal(res.status, 403, "role limit none");
      await setSetting(admin, "ai_max_level_viewer", "read");
      assert.equal((await connectionRow(app.connectionId)).refresh_hash, before.refresh_hash, "not rotated while blocked");
      res = await tokenCall({ grant_type: "refresh_token", client_id: clientId, refresh_token: app.refreshToken });
      assert.equal(res.status, 200, "works again once allowed");
    });

    test("role block on a code exchange: 403, and the code is not used up", async () => {
      const person = await seedUser(admin, `pause.cblock.${randomUUID().slice(0, 6)}@autumnhc.net`, "viewer");
      const flow = await connectViaCode(person);
      await admin.query(`update asset_library.app_users set role = 'guest' where id = $1`, [person.id]);
      const blocked = await flow.call();
      assert.equal(blocked.status, 403);
      assert.equal(blocked.json.error, "access_denied");
      const { rows } = await admin.query(`select used_at from asset_library.ai_oauth_codes where user_id = $1`, [person.id]);
      assert.equal(rows[0].used_at, null, "the code still works once allowed");
      await admin.query(`update asset_library.app_users set role = 'viewer' where id = $1`, [person.id]);
      assert.equal((await flow.call()).status, 200);
    });

    test("revoked, expired, or deactivated: invalid_grant", async () => {
      const revoked = await oauthConnection(people.approver, otherClientId);
      await admin.query(`update asset_library.ai_connections set revoked_at = now() where id = $1`, [revoked.connectionId]);
      const expired = await oauthConnection(people.other, otherClientId);
      await admin.query(`update asset_library.ai_connections set refresh_expires_at = now() - interval '1 minute' where id = $1`, [expired.connectionId]);
      const gone = await seedUser(admin, `pause.gone2.${randomUUID().slice(0, 6)}@autumnhc.net`, "viewer");
      const goneApp = await oauthConnection(gone, otherClientId);
      await admin.query(`update asset_library.app_users set active = false where id = $1`, [gone.id]);
      for (const [label, refresh] of [
        ["revoked", revoked.refreshToken],
        ["expired", expired.refreshToken],
        ["deactivated", goneApp.refreshToken],
      ] as const) {
        const res = await tokenCall({ grant_type: "refresh_token", client_id: otherClientId, refresh_token: refresh });
        assert.equal(res.status, 400, label);
        assert.equal(res.json.error, "invalid_grant", label);
      }
    });
  });

  // ---------------------------------------------------------------------------------------------
  // 13B: reconnect replaces the earlier connection
  // ---------------------------------------------------------------------------------------------

  describe("13B: reconnect", () => {
    test("connecting the same app again revokes the earlier live connection with reason 'replaced by reconnect'", async () => {
      const person = await seedUser(admin, `reconnect.${randomUUID().slice(0, 6)}@autumnhc.net`, "approver");
      const someoneElse = await oauthConnection(people.other); // same app, another person
      const otherApp = await oauthConnection(person, otherClientId); // same person, another app
      const key = await conn.createPersonalKey({ userId: person.id, name: "script", levels: ["read"], expiresAt: null });

      const first = await connectViaCode(person);
      const firstRes = await first.call();
      assert.equal(firstRes.status, 200);
      const firstToken = String(firstRes.json.access_token);
      const { rows: firstRows } = await admin.query<{ id: string }>(
        `select id::text as id from asset_library.ai_connections where user_id = $1 and client_id = $2 and revoked_at is null`,
        [person.id, clientId],
      );
      assert.equal(firstRows.length, 1);

      const second = await connectViaCode(person);
      const secondRes = await second.call();
      assert.equal(secondRes.status, 200);

      const { rows } = await admin.query<{ id: string; revoked_at: Date | null; revoke_reason: string | null; revoked_by_email: string | null }>(
        `select id::text as id, revoked_at, revoke_reason, revoked_by_email
           from asset_library.ai_connections where user_id = $1 and client_id = $2 order by created_at`,
        [person.id, clientId],
      );
      assert.equal(rows.length, 2);
      assert.equal(rows[0].id, firstRows[0].id);
      assert.ok(rows[0].revoked_at, "the earlier connection is revoked");
      assert.equal(rows[0].revoke_reason, "replaced by reconnect");
      assert.equal(rows[0].revoked_by_email, person.email);
      assert.equal(rows[1].revoked_at, null, "the new one is live");
      assert.equal((await rpc(firstToken)).status, 401, "the old token is dead");
      assert.equal((await rpc(String(secondRes.json.access_token))).status, 200);

      for (const [label, id] of [
        ["another person, same app", someoneElse.connectionId],
        ["same person, another app", otherApp.connectionId],
        ["personal key", key.connectionId],
      ] as const) {
        const row = await connectionRow(id);
        assert.equal(row.revoked_at, null, label);
        assert.equal(row.revoke_reason, null, label);
      }

      await settle();
      const { rows: audit } = await admin.query<{ action: string; summary: string }>(
        `select action, summary from asset_library.audit_log where entity_id = $1 and action = 'ai.revoke'`,
        [rows[0].id],
      );
      assert.equal(audit.length, 1, "Activity records the replaced connection");
      assert.match(audit[0].summary, /replaced by reconnect/);
    });

    test("reconnecting an app that registers a new client_id each time replaces it by app name (Oct 27, item 14)", async () => {
      const person = await seedUser(admin, `reconnect.name.${randomUUID().slice(0, 6)}@autumnhc.net`, "approver");
      const someone = await seedUser(admin, `reconnect.name.other.${randomUUID().slice(0, 6)}@autumnhc.net`, "approver");
      const register = async (name: string) =>
        (await conn.registerAiClient({ client_name: name, redirect_uris: ["https://app.example.test/callback"], token_endpoint_auth_method: "none" })).client.client_id;
      // Two live "Cursor" rows for one person, each under its own client_id (as Cursor does), plus a
      // "Claude" connection of the same person and another person's "Cursor".
      const cursorA = await register("Cursor");
      const cursorB = await register("  cursor ");
      const olderA = await conn.createOAuthConnection({ userId: person.id, clientId: cursorA, name: "Cursor", levels: ["read"] });
      await admin.query(`update asset_library.ai_connections set created_at = now() - interval '3 days' where id = $1`, [olderA.connectionId]);
      // Insert the second one behind the app's back, as the bug left it (both live).
      const { rows: legacy } = await admin.query<{ id: string }>(
        `insert into asset_library.ai_connections (user_id, kind, client_id, name, levels, token_hash, token_expires_at, refresh_hash, refresh_expires_at, created_at)
         values ($1, 'oauth', $2, '  cursor ', array['read'], $3, now() + interval '1 hour', $4, now() + interval '20 days', now() - interval '1 day')
         returning id::text as id`,
        [person.id, cursorB, randomBytes(16).toString("hex"), randomBytes(16).toString("hex")],
      );
      const claude = await conn.createOAuthConnection({ userId: person.id, clientId, name: "Claude", levels: ["read"] });
      const othersCursor = await conn.createOAuthConnection({ userId: someone.id, clientId: cursorA, name: "Cursor", levels: ["read"] });
      const key = await conn.createPersonalKey({ userId: person.id, name: "Cursor", levels: ["read"], expiresAt: null });

      // Cursor connects again under a brand new client_id, through the real token endpoint.
      const cursorC = await register("CURSOR");
      const again = await connectViaCode(person, cursorC);
      const res = await again.call();
      assert.equal(res.status, 200);

      const { rows } = await admin.query<{ id: string; client_id: string; revoked_at: Date | null; revoke_reason: string | null; revoked_by_email: string | null }>(
        `select id::text as id, client_id, revoked_at, revoke_reason, revoked_by_email
           from asset_library.ai_connections
          where user_id = $1 and kind = 'oauth' and lower(btrim(name)) = 'cursor'
          order by created_at`,
        [person.id],
      );
      assert.equal(rows.length, 3);
      assert.deepEqual(rows.filter((row) => row.revoked_at === null).map((row) => row.client_id), [cursorC], "one live Cursor: the newest");
      for (const id of [olderA.connectionId, legacy[0].id]) {
        const row = rows.find((r) => r.id === id)!;
        assert.ok(row.revoked_at, "the older Cursor is revoked");
        assert.equal(row.revoke_reason, "replaced by reconnect");
        assert.equal(row.revoked_by_email, person.email);
      }
      for (const [label, id] of [
        ["same person, Claude", claude.connectionId],
        ["another person's Cursor", othersCursor.connectionId],
        ["personal key named Cursor", key.connectionId],
      ] as const) {
        const row = await connectionRow(id);
        assert.equal(row.revoked_at, null, label);
        assert.equal(row.revoke_reason, null, label);
      }
      await settle();
      const { rows: audit } = await admin.query<{ entity_id: string }>(
        `select entity_id::text as entity_id from asset_library.audit_log where action = 'ai.revoke' and entity_id = any($1::text[])`,
        [[olderA.connectionId, legacy[0].id]],
      );
      assert.equal(audit.length, 2, "Activity records both replaced connections");
    });

    test("the library function does the same in one transaction and reports what it replaced", async () => {
      const person = await seedUser(admin, `reconnect.fn.${randomUUID().slice(0, 6)}@autumnhc.net`, "viewer");
      const a = await oauthConnection(person);
      const b = await oauthConnection(person);
      assert.deepEqual(b.replaced.map((row) => row.id), [a.connectionId]);
      const c = await oauthConnection(person);
      assert.deepEqual(c.replaced.map((row) => row.id), [b.connectionId], "only live ones are replaced; a is already revoked");
      const { rows } = await admin.query<{ n: number }>(
        `select count(*)::int as n from asset_library.ai_connections where user_id = $1 and revoked_at is null`,
        [person.id],
      );
      assert.equal(rows[0].n, 1);
    });
  });

  // ---------------------------------------------------------------------------------------------
  // 13D: Disconnect everyone
  // ---------------------------------------------------------------------------------------------

  describe("13D: Disconnect everyone", () => {
    function form(confirm: string | null): FormData {
      const data = new FormData();
      if (confirm) data.set("confirm", confirm);
      return data;
    }

    test("only admins, only with the confirm field; then every live app and key is revoked and logged once", async () => {
      setRequestPath("/api/settings/test");
      const live = [
        await oauthConnection(people.viewer, otherClientId),
        await conn.createPersonalKey({ userId: people.approver.id, name: "approver key", levels: ["read"], expiresAt: null }),
        await conn.createPersonalKey({ userId: people.admin.id, name: "admin key", levels: ["read"], expiresAt: null }),
      ];
      // A consent code not exchanged yet must not turn into a live connection afterwards.
      const pendingCode = await connectViaCode(people.approver);
      const earlier = await conn.createPersonalKey({ userId: people.viewer.id, name: "old", levels: ["read"], expiresAt: null });
      await admin.query(`update asset_library.ai_connections set revoked_at = now() - interval '2 days', revoked_by_email = 'x@autumnhc.net' where id = $1`, [earlier.connectionId]);
      const earlierBefore = await connectionRow(earlier.connectionId);

      harness.signInAs({ id: people.approver.id, email: people.approver.email });
      const refused = await actions.disconnectEveryoneAction(null, form("disconnect-everyone"));
      assert.equal(refused.ok, false, "an approver cannot");
      harness.signInAs({ id: people.admin.id, email: people.admin.email });
      const unconfirmed = await actions.disconnectEveryoneAction(null, form(null));
      assert.equal(unconfirmed.ok, false, "a post without the confirm field does nothing");
      for (const row of live) assert.equal((await connectionRow(row.connectionId)).revoked_at, null);

      const { rows: liveBefore } = await admin.query<{ n: number }>(
        `select count(*)::int as n from asset_library.ai_connections c
          where c.revoked_at is null
            and (c.kind = 'oauth' or c.token_expires_at is null or c.token_expires_at > now())
            and (c.kind = 'pat' or c.refresh_expires_at > now())`,
      );
      const done = await actions.disconnectEveryoneAction(null, form("disconnect-everyone"));
      assert.equal(done.ok, true, done.message);
      await settle();
      for (const row of live) {
        const after = await connectionRow(row.connectionId);
        assert.ok(after.revoked_at);
        assert.equal(after.revoke_reason, "disconnect everyone");
        assert.equal(after.revoked_by_email, people.admin.email);
      }
      const earlierAfter = await connectionRow(earlier.connectionId);
      assert.deepEqual(earlierAfter, earlierBefore, "rows already revoked are left as they were");
      const { rows: liveAfter } = await admin.query<{ n: number }>(
        `select count(*)::int as n from asset_library.ai_connections c
          where c.revoked_at is null
            and (c.kind = 'oauth' or c.token_expires_at is null or c.token_expires_at > now())
            and (c.kind = 'pat' or c.refresh_expires_at > now())`,
      );
      assert.ok(liveBefore[0].n >= 3);
      assert.equal(liveAfter[0].n, 0);

      const key = live[1] as { token: string };
      assert.equal((await rpc(key.token)).status, 401, "permanent: the key answers 401 and must be made again");
      const late = await pendingCode.call();
      assert.equal(late.status, 400, "a consent code from before the click no longer works");
      assert.equal(late.json.error, "invalid_grant");

      const { rows: audit } = await admin.query<{ actor_email: string; after: { apps: number; keys: number } }>(
        `select actor_email, after from asset_library.audit_log where action = 'ai.revoke_all'`,
      );
      assert.equal(audit.length, 1);
      assert.equal(audit[0].actor_email, people.admin.email);
      assert.equal(audit[0].after.apps + audit[0].after.keys, liveBefore[0].n);
      harness.signInAs(null);
    });
  });
});
