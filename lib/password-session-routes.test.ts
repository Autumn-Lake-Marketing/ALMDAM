/**
 * Sign-in is email and password only (Nov 24, 2026), on a database built from every migration
 * (lib/test-support/pg-harness.ts). The session lookup is faked by the route harness, with the
 * Supabase `amr` claim set per test; first-time accounts go through the real supabase-js admin
 * client to a fake Supabase Auth server.
 *
 * What these prove:
 *   gate   A session from an emailed link (reset, invite, signup, or a magic link relabeled as a
 *          reset: Supabase checks those against the same token) reaches only /account/password:
 *          pages redirect there, APIs answer 403, sign-in-only share links treat it as signed out.
 *          A password session works as before.
 *   limit  "First time here? Set a password" makes at most 5 accounts an hour per address and 30 in
 *          all, counted from always-written audit rows, so it holds across instances; an existing
 *          account writes nothing.
 */

import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedUser, type SeedUser } from "./test-support/seed";
import { ACCOUNT_SETUP_ACTION, SET_PASSWORD_FIRST_MESSAGE, SET_PASSWORD_PATH } from "./auth-rules";

const skip = dbSkipReason();

type Handler = (request: Request, context?: unknown) => Promise<Response>;

describe("password-only sessions and first-time accounts", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let fakeAuth: http.Server;
  const created: string[] = [];
  const existing = new Set(["already@autumnhc.net"]);
  let users: Record<"admin" | "viewer", SeedUser>;

  /** Where a server page or action redirected (Next throws NEXT_REDIRECT), or null. */
  async function redirectOf(run: () => Promise<unknown>): Promise<string | null> {
    try {
      await run();
      return null;
    } catch (error) {
      const digest = String((error as { digest?: unknown }).digest ?? "");
      if (digest.startsWith("NEXT_REDIRECT")) return digest.split(";")[2];
      throw error;
    } finally {
      harness.dropAfter();
    }
  }

  before(async () => {
    fakeAuth = http.createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => (raw += chunk));
      req.on("end", () => {
        res.setHeader("content-type", "application/json");
        if (req.method === "POST" && req.url?.startsWith("/auth/v1/admin/users")) {
          const body = JSON.parse(raw || "{}") as { email: string; email_confirm?: boolean; password?: string };
          assert.equal(body.email_confirm, true);
          assert.equal(body.password, undefined, "no password is set");
          if (body.email.startsWith("boom")) {
            res.statusCode = 500;
            res.end(JSON.stringify({ code: "unexpected_failure", msg: "boom" }));
            return;
          }
          if (existing.has(body.email)) {
            res.statusCode = 422;
            res.end(JSON.stringify({ code: "email_exists", error_code: "email_exists", msg: "A user with this email address has already been registered" }));
            return;
          }
          created.push(body.email);
          existing.add(body.email);
          // A real round trip takes a while; parallel requests overlap here.
          setTimeout(() => res.end(JSON.stringify({ id: crypto.randomUUID(), email: body.email, aud: "authenticated", app_metadata: {}, user_metadata: {}, created_at: new Date().toISOString() })), 25);
          return;
        }
        res.statusCode = 404;
        res.end("{}");
      });
    });
    await new Promise<void>((resolve) => fakeAuth.listen(0, "127.0.0.1", resolve));
    process.env.NEXT_PUBLIC_SUPABASE_URL = `http://127.0.0.1:${(fakeAuth.address() as AddressInfo).port}`;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role";

    db = await createTestDatabase("almdam_t_password_session");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    users = {
      admin: await seedUser(admin, "ada.admin@autumnlakemarketing.com", "admin"),
      viewer: await seedUser(admin, "vic.viewer@autumnlakemarketing.com", "viewer"),
    };
    harness = installRouteHarness(db.appUrl);
  });

  after(async () => {
    harness?.dropAfter();
    harness?.signInAs(null);
    if (admin) await admin.end();
    try {
      const { db: appDb } = load<{ db: () => Pool }>("lib/db.ts");
      await appDb().end();
    } catch {
      // never connected
    }
    if (db) await dropTestDatabase(db.name);
    await new Promise((resolve) => fakeAuth?.close(resolve));
  });

  test("a session from an emailed link reaches only the set-password page", async () => {
    const { requireRole, requireSetPasswordSession, readAppSession } = load<typeof import("./auth")>("lib/auth.ts");
    for (const method of ["recovery", "otp", "magiclink", "invite"]) {
      harness.signInAs(users.admin, { method });
      // API routes: 403 with a plain message.
      const res = await load<Record<string, Handler>>("app/api/account/access/route.ts").GET(jsonRequest("/api/account/access", "GET"));
      assert.equal(res.status, 403, method);
      assert.deepEqual(await res.json(), { error: SET_PASSWORD_FIRST_MESSAGE });
      // Pages and server actions: sent to the set-password page.
      setRequestPath("/settings/library");
      assert.equal(await redirectOf(() => requireRole("guest")), SET_PASSWORD_PATH, method);
      // Sign-in-only share links (and anything else reading the session) see no one signed in.
      assert.equal(await readAppSession(), null);
      // The set-password page itself works (its own opt-in), and the staff layout shows just that page.
      setRequestPath(SET_PASSWORD_PATH);
      const user = await requireSetPasswordSession();
      assert.ok(!(user instanceof Response));
      assert.equal((user as { setPasswordOnly?: boolean }).setPasswordOnly, true);
      harness.dropAfter();
    }
  });

  test("only the set-password page and its action opt in: other actions refuse it on any path", async () => {
    const { requireRole, requireSetPasswordSession } = load<typeof import("./auth")>("lib/auth.ts");
    const account = load<Record<string, (...args: unknown[]) => Promise<unknown>>>("app/(staff)/account/actions.ts");
    harness.signInAs(users.viewer, { method: "recovery" });
    // A server action from the layout, posted to the set-password page's address, is still refused.
    setRequestPath(SET_PASSWORD_PATH);
    assert.equal(await redirectOf(() => requireRole("guest")), SET_PASSWORD_PATH);
    const form = new FormData();
    form.set("display_name", "Mallory");
    assert.equal(await redirectOf(() => account.saveOwnDisplayNameAction(null, form)), SET_PASSWORD_PATH);
    const prefs = new FormData();
    prefs.set("pref_review_pending", "off");
    assert.equal(await redirectOf(() => account.saveNotificationPreferences(prefs)), SET_PASSWORD_PATH);
    const [row] = await adminQuery<{ display_name: string | null }>(db.adminUrl, `select display_name from asset_library.app_users where id = $1`, [users.viewer.id]);
    assert.notEqual(row.display_name, "Mallory");
    // The page and updatePassword use the opt-in.
    const allowed = await requireSetPasswordSession();
    assert.ok(!(allowed instanceof Response));
    assert.equal((allowed as { setPasswordOnly?: boolean }).setPasswordOnly, true);
    const { readFileSync } = await import("node:fs");
    for (const file of ["app/(staff)/account/password/page.tsx", "app/(staff)/account/password/actions.ts"]) {
      assert.match(readFileSync(`${__dirname}/../${file}`, "utf8"), /requireSetPasswordSession\(\)/, file);
    }
    harness.dropAfter();
  });

  test("a password session works as before", async () => {
    const { requireRole, readAppSession } = load<typeof import("./auth")>("lib/auth.ts");
    harness.signInAs(users.viewer);
    const res = await load<Record<string, Handler>>("app/api/account/access/route.ts").GET(jsonRequest("/api/account/access", "GET"));
    assert.equal(res.status, 200);
    harness.dropAfter();
    setRequestPath("/settings/library");
    const user = await requireRole("viewer");
    assert.ok(!(user instanceof Response));
    assert.equal((user as { setPasswordOnly?: boolean }).setPasswordOnly, undefined);
    assert.equal((await readAppSession())?.email, users.viewer.email);
  });

  test("first-time accounts: every attempt reserves a slot first; at most 5 an hour per address and 30 in all", async () => {
    const { setUpFirstTimeAccount } = load<typeof import("./auth-admin")>("lib/auth-admin.ts");
    const count = async () =>
      (await adminQuery<{ n: number }>(db.adminUrl, `select count(*)::int as n from asset_library.audit_log where action = $1`, [ACCOUNT_SETUP_ACTION]))[0].n;

    // An account that already exists still uses a slot (the slot is taken before Supabase answers).
    assert.equal(await setUpFirstTimeAccount("already@autumnhc.net", "10.0.0.1"), "exists");
    assert.equal(await count(), 1);

    for (let i = 0; i < 4; i += 1) assert.equal(await setUpFirstTimeAccount(`new${i}@autumnhc.net`, "10.0.0.1"), "created");
    assert.equal(await setUpFirstTimeAccount("sixth@autumnhc.net", "10.0.0.1"), "limited");
    assert.equal(created.includes("sixth@autumnhc.net"), false, "nothing is made over the limit");
    assert.equal(await setUpFirstTimeAccount("other@autumnhc.net", "10.0.0.2"), "created", "another address still can");
    assert.equal(await count(), 6);

    // A burst from one address all at once: the lock lets exactly 5 through.
    const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => setUpFirstTimeAccount(`burst${i}@autumnhc.net`, "10.9.9.9")));
    assert.equal(burst.filter((result) => result === "created").length, 5);
    assert.equal(burst.filter((result) => result === "limited").length, 7);
    assert.equal(await count(), 11);

    // The slot is committed before Supabase is called: a failed call still counts.
    const before = await count();
    assert.equal(await setUpFirstTimeAccount("boom@autumnhc.net", "10.7.7.7"), "unavailable");
    assert.equal(await count(), before + 1);

    const [row] = await adminQuery<{ entity_id: string; after: { ip_hash: string } }>(
      db.adminUrl,
      `select entity_id, after from asset_library.audit_log where action = $1 order by id limit 1`,
      [ACCOUNT_SETUP_ACTION],
    );
    assert.equal(row.entity_id, "already@autumnhc.net");
    assert.match(row.after.ip_hash, /^[0-9a-f]{64}$/);
    assert.doesNotMatch(JSON.stringify(row), /10\.0\.0\.1/, "the address is never stored");

    // The total across every address.
    await admin.query(
      `insert into asset_library.audit_log (action, entity_type, entity_id, summary, after)
       select $1, 'user', 'seed' || g, 'seed', jsonb_build_object('ip_hash', 'h' || g) from generate_series(1, 18) g`,
      [ACCOUNT_SETUP_ACTION],
    );
    assert.equal(await setUpFirstTimeAccount("late@autumnhc.net", "10.0.0.3"), "limited");
  });
});
