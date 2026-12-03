/**
 * Sign-in is email and password only (Nov 24, 2026). Calls the real /login page, its server
 * actions, /auth/confirm, and /auth/callback with Supabase faked (every call recorded) and the
 * app_users lookups faked. No database.
 *
 * What these prove:
 *   no sign-in link  The login page offers no emailed sign-in link (old `?view=link` shows the
 *                    password form), the actions module has no link action, and no app code calls
 *                    signInWithOtp. /auth/confirm refuses the magic-link types (`email`,
 *                    `magiclink`) before verifying anything; /auth/callback exchanges no code.
 *   kept             Reset (`recovery`), invite, and signup links are verified and land on
 *                    /account/password; an email change goes to a sanitized `next` (no open
 *                    redirect). Forgot password and First time here send the reset email only for an
 *                    allowed or invited, active email, give a first-timer a Supabase account first,
 *                    and always answer the same.
 *   errors           A wrong password reads "Wrong email or password."
 */

import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { before, describe, test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { fakeModule, load } from "./test-support/route-harness";
import { INVALID_LOGIN_MESSAGE, SIGN_IN_LINKS_OFF_MESSAGE } from "./auth-rules";

const ROOT = path.join(__dirname, "..");

type Call = { name: string; args: unknown[] };
const calls: Call[] = [];
const record = (name: string) => async (...args: unknown[]) => {
  calls.push({ name, args });
  if (name === "verifyOtp") {
    const input = args[0] as { token_hash: string };
    return input.token_hash === "bad"
      ? { data: { user: null }, error: { code: "otp_expired" } }
      : { data: { user: { id: "u1", email: "new@autumnhc.net" } }, error: null };
  }
  if (name === "signInWithPassword") {
    const input = args[0] as { password: string };
    return input.password === "right-password-123"
      ? { data: { user: { id: "u1", email: "a@autumnhc.net" } }, error: null }
      : { data: { user: null }, error: { code: "invalid_credentials" } };
  }
  return { data: {}, error: null };
};

const supabase = {
  auth: {
    verifyOtp: record("verifyOtp"),
    exchangeCodeForSession: record("exchangeCodeForSession"),
    signInWithOtp: record("signInWithOtp"),
    signInWithPassword: record("signInWithPassword"),
    resetPasswordForEmail: record("resetPasswordForEmail"),
    signOut: record("signOut"),
  },
};

const appUsers = new Map<string, { id: string; email: string; role: "viewer"; active: boolean }>([
  ["known@autumnhc.net", { id: "u-known", email: "known@autumnhc.net", role: "viewer", active: true }],
  ["gone@autumnhc.net", { id: "u-gone", email: "gone@autumnhc.net", role: "viewer", active: false }],
]);

type Handler = (request: Request) => Promise<Response>;
let confirm: { GET: Handler };
let callback: { GET: Handler };
let actions: Record<string, (form: FormData) => Promise<void>>;
let loginPage: { default: (props: { searchParams: Promise<Record<string, string>> }) => Promise<ReactElement> };

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

/** Runs a server action and returns where it redirected (Next throws NEXT_REDIRECT). */
async function redirectOf(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const digest = String((error as { digest?: unknown }).digest ?? "");
    if (digest.startsWith("NEXT_REDIRECT")) return digest.split(";")[2];
    throw error;
  }
  throw new Error("expected a redirect");
}

function names(): string[] {
  return calls.map((call) => call.name);
}

async function get(handler: Handler, url: string): Promise<URL> {
  const res = await handler(new Request(`https://almdam.test${url}`));
  assert.ok(res.status >= 300 && res.status < 400, `redirects (${res.status})`);
  return new URL(res.headers.get("location") ?? "", "https://almdam.test");
}

async function page(searchParams: Record<string, string>): Promise<string> {
  return renderToStaticMarkup(await loginPage.default({ searchParams: Promise.resolve(searchParams) }));
}

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "node_modules" || name.startsWith(".")) continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) out.push(...filesUnder(full));
    else if (/\.(ts|tsx)$/.test(name) && !name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

describe("sign-in is email and password only", () => {
  before(() => {
    process.env.NEXT_PUBLIC_SUPABASE_URL ||= "http://supabase.test";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= "test-anon-key";
    fakeModule("lib/supabase/server.ts", { createSupabaseServerClient: async () => supabase });
    // Next's request headers need a running server; the action reads the caller's address.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    (require("next/headers") as Record<string, unknown>).headers = async () => new Headers({ "x-forwarded-for": "6.6.6.6, 10.0.0.9", "x-real-ip": "10.1.1.1" });
    fakeModule("lib/auth.ts", {
      completeSignIn: async (user: unknown, source: string) => {
        calls.push({ name: "completeSignIn", args: [user, source] });
        return { ok: true, role: "viewer" };
      },
      findAppUserByEmail: async (email: string) => appUsers.get(email) ?? null,
      listAllowedDomains: async () => ["autumnhc.net"],
      listInviteEmails: async () => ["guest@studio.example"],
      bootstrapEmails: () => [],
      requestOrigin: async () => "https://almdam.test/",
    });
    fakeModule("lib/auth-admin.ts", {
      setUpFirstTimeAccount: async (email: string, ip: string) => {
        calls.push({ name: "ensureAuthAccount", args: [email, ip] });
        return "created";
      },
    });
    confirm = load("app/auth/confirm/route.ts");
    callback = load("app/auth/callback/route.ts");
    actions = load("app/login/actions.ts");
    loginPage = load("app/login/page.tsx");
  });

  test("the login page offers email and password only", async () => {
    const html = await page({});
    assert.match(html, /type="password"/);
    assert.match(html, /First time here\? Set a password/);
    assert.match(html, /Forgot password\?/);
    assert.doesNotMatch(html, /sign-in link/i);
    // An old bookmark of the removed link form shows the password form.
    const old = await page({ view: "link" });
    assert.match(old, /type="password"/);
    assert.doesNotMatch(old, /sign-in link/i);
    assert.match(await page({ view: "setup" }), /Set your password/);
    assert.match(await page({ view: "forgot" }), /Reset your password/);
    assert.match(await page({ error: "invalid_login" }), new RegExp(INVALID_LOGIN_MESSAGE));
    assert.ok((await page({ error: "sign_in_links_off" })).includes("Sign-in links are no longer used."));
  });

  test("no app code can send an emailed sign-in link", () => {
    assert.equal("sendSignInLink" in actions, false);
    const offenders = [...filesUnder(path.join(ROOT, "app")), ...filesUnder(path.join(ROOT, "lib")), path.join(ROOT, "proxy.ts")]
      .filter((file) => /signInWithOtp\s*\(/.test(readFileSync(file, "utf8")));
    assert.deepEqual(offenders, []);
  });

  test("/auth/confirm refuses magic-link types before verifying anything", async () => {
    for (const type of ["email", "magiclink"]) {
      calls.length = 0;
      const to = await get(confirm.GET, `/auth/confirm?token_hash=abc&type=${type}&next=/`);
      assert.equal(to.pathname, "/login");
      assert.equal(to.searchParams.get("error"), "sign_in_links_off");
      assert.deepEqual(names(), [], "the token is never used and no session is made");
    }
    assert.equal(SIGN_IN_LINKS_OFF_MESSAGE.includes("password"), true);
  });

  test("reset, invite, and signup links still work and land on setting a password", async () => {
    for (const type of ["recovery", "invite", "signup"]) {
      calls.length = 0;
      const to = await get(confirm.GET, `/auth/confirm?token_hash=abc&type=${type}&next=/review`);
      assert.equal(to.pathname, "/account/password", type);
      assert.deepEqual(names(), ["verifyOtp", "completeSignIn"]);
      assert.deepEqual(calls[0].args[0], { type, token_hash: "abc" });
      assert.equal(calls[1].args[1], "confirm");
    }
  });

  test("an email change goes to a same-site next only (no open redirect)", async () => {
    assert.equal((await get(confirm.GET, "/auth/confirm?token_hash=abc&type=email_change&next=/account")).pathname, "/account");
    for (const bad of ["//evil.example/x", "https://evil.example/", "/\\evil.example", "javascript:alert(1)"]) {
      const to = await get(confirm.GET, `/auth/confirm?token_hash=abc&type=email_change&next=${encodeURIComponent(bad)}`);
      assert.equal(to.host, "almdam.test", bad);
      assert.equal(to.pathname, "/", bad);
    }
  });

  test("an expired link and a missing token go back to sign in with a plain message", async () => {
    calls.length = 0;
    const expired = await get(confirm.GET, "/auth/confirm?token_hash=bad&type=recovery");
    assert.equal(expired.searchParams.get("error"), "link_expired");
    assert.deepEqual(names(), ["verifyOtp", "signOut"]);
    assert.equal((await get(confirm.GET, "/auth/confirm?type=recovery")).searchParams.get("error"), "link_expired");
  });

  test("/auth/callback exchanges no code and makes no session", async () => {
    calls.length = 0;
    const to = await get(callback.GET, "/auth/callback?code=abc123&next=//evil.example");
    assert.equal(to.host, "almdam.test");
    assert.equal(to.pathname, "/login");
    assert.equal(to.searchParams.get("error"), "sign_in_links_off");
    assert.equal(to.searchParams.get("next"), "/");
    assert.deepEqual(names(), []);
  });

  test("forgot password and first time here: same answer, email only to allowed people", async () => {
    calls.length = 0;
    // A first-timer on an allowed domain: a Supabase account first, then the reset email.
    const firstTime = await redirectOf(() => actions.sendPasswordReset(form({ email: "New@Autumnhc.net", view: "setup", next: "/" })));
    assert.equal(firstTime, "/login?view=setup&reset=1&next=%2F");
    assert.deepEqual(names(), ["ensureAuthAccount", "resetPasswordForEmail"]);
    assert.deepEqual(calls[0].args, ["new@autumnhc.net", "10.1.1.1"], "limited by the caller's address");
    assert.deepEqual(calls[1].args, ["new@autumnhc.net", { redirectTo: "https://almdam.test" }]);

    // Someone who already has an account: no account call.
    calls.length = 0;
    await redirectOf(() => actions.sendPasswordReset(form({ email: "known@autumnhc.net" })));
    assert.deepEqual(names(), ["resetPasswordForEmail"]);

    // Pre-approved (invited) email: allowed too.
    calls.length = 0;
    await redirectOf(() => actions.sendPasswordReset(form({ email: "guest@studio.example", view: "setup" })));
    assert.deepEqual(names(), ["ensureAuthAccount", "resetPasswordForEmail"]);

    // Not allowed, or deactivated: nothing is sent, and the answer is the same.
    for (const email of ["someone@gmail.com", "gone@autumnhc.net", "not an email"]) {
      calls.length = 0;
      const to = await redirectOf(() => actions.sendPasswordReset(form({ email, view: "forgot" })));
      assert.equal(to, "/login?view=forgot&reset=1&next=%2F");
      assert.deepEqual(names(), [], email);
    }
  });

  test("password sign-in: a wrong password reads plainly, a right one goes to next", async () => {
    calls.length = 0;
    const wrong = await redirectOf(() => actions.signInWithPassword(form({ email: "a@autumnhc.net", password: "nope", next: "/review" })));
    assert.equal(wrong, "/login?error=invalid_login&next=%2Freview");
    assert.deepEqual(names(), ["signInWithPassword", "signOut"]);
    calls.length = 0;
    const right = await redirectOf(() => actions.signInWithPassword(form({ email: "a@autumnhc.net", password: "right-password-123", next: "//evil.example" })));
    assert.equal(right, "/");
    assert.deepEqual(names(), ["signInWithPassword", "completeSignIn"]);
    assert.equal(calls[1].args[1], "password");
    const gone = await redirectOf(() => actions.signInWithPassword(form({ email: "gone@autumnhc.net", password: "x" })));
    assert.equal(gone, "/login?error=deactivated&next=%2F");
  });
});
