import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import Module from "node:module";
import path from "node:path";
import test from "node:test";

// `tsx --test` does not load scripts/register-server-only.mjs. Stub the marker
// and give the HMAC a test secret before link-access is imported.
const moduleWithResolve = Module as unknown as {
  _resolveFilename: (
    request: string,
    parent: NodeJS.Module | null | undefined,
    isMain: boolean,
    options?: object,
  ) => string;
};
const previousResolve = moduleWithResolve._resolveFilename;
moduleWithResolve._resolveFilename = function (request, parent, isMain, options) {
  if (request === "server-only") return path.join(process.cwd(), "scripts/server-only-stub.cjs");
  return previousResolve.call(this, request, parent, isMain, options);
};
const SECRET = "postgres://test-secret-only";
process.env.DATABASE_URL ??= SECRET;

type LinkAccess = typeof import("./link-access");
const load = (): Promise<LinkAccess> => import("./link-access");

/** Signs an arbitrary payload the way link-access does, to build legacy and odd cookies. */
function signRaw(body: unknown): string {
  const payload = Buffer.from(JSON.stringify(body)).toString("base64url");
  const sig = createHmac("sha256", process.env.DATABASE_URL as string).update(payload).digest("base64url");
  return `${payload}.${sig}`;
}

const PASSWORD_LINK = { token: "tok123", access_mode: "password" as const, invite_emails: [], password_version: 2 };
const INVITE_LINK = {
  token: "tok123",
  access_mode: "invite_only" as const,
  invite_emails: ["ada@example.com"],
  password_version: 1,
};

test("password cookie round-trips with its version", async () => {
  const { parseAccessCookie, signAccessCookie } = await load();
  const value = signAccessCookie({ token: "tok123", mode: "password", email: null, passwordVersion: 2 });
  assert.deepEqual(parseAccessCookie(value), {
    token: "tok123",
    mode: "password",
    email: null,
    passwordVersion: 2,
  });
});

test("a password cookie cannot be signed without a version", async () => {
  const { signAccessCookie } = await load();
  assert.throws(() => signAccessCookie({ token: "tok123", mode: "password", email: null }));
  assert.throws(() => signAccessCookie({ token: "tok123", mode: "password", email: null, passwordVersion: 0 }));
});

test("readAccessSession: password version and legacy cookies", async () => {
  const { readAccessSession, signAccessCookie } = await load();
  const cases: Array<[string, string | undefined, boolean]> = [
    ["current version", signAccessCookie({ token: "tok123", mode: "password", email: null, passwordVersion: 2 }), true],
    ["old version after a password change", signAccessCookie({ token: "tok123", mode: "password", email: null, passwordVersion: 1 }), false],
    ["newer version than the link", signAccessCookie({ token: "tok123", mode: "password", email: null, passwordVersion: 3 }), false],
    ["legacy cookie with no version", signRaw({ t: "tok123", m: "password", e: null }), false],
    ["version is a string", signRaw({ t: "tok123", m: "password", e: null, v: "2" }), false],
    ["version is fractional", signRaw({ t: "tok123", m: "password", e: null, v: 2.5 }), false],
    ["other link's token", signAccessCookie({ token: "other", mode: "password", email: null, passwordVersion: 2 }), false],
    ["invite cookie on a password link", signAccessCookie({ token: "tok123", mode: "invite_only", email: "ada@example.com" }), false],
    ["tampered signature", signAccessCookie({ token: "tok123", mode: "password", email: null, passwordVersion: 2 }).replace(/.$/, "A"), false],
    ["payload is JSON null", signRaw(null), false],
    ["payload is not JSON", `${Buffer.from("nope").toString("base64url")}.${createHmac("sha256", process.env.DATABASE_URL as string).update(Buffer.from("nope").toString("base64url")).digest("base64url")}`, false],
    ["no dot", "abc", false],
    ["empty", "", false],
    ["missing", undefined, false],
  ];
  for (const [name, cookie, granted] of cases) {
    assert.equal(readAccessSession(PASSWORD_LINK, cookie).granted, granted, name);
  }
});

test("readAccessSession: invite cookies ignore the password version", async () => {
  const { readAccessSession, signAccessCookie } = await load();
  const ok = signAccessCookie({ token: "tok123", mode: "invite_only", email: "Ada@Example.com" });
  assert.deepEqual(readAccessSession(INVITE_LINK, ok), { granted: true, email: "ada@example.com" });
  const legacy = signRaw({ t: "tok123", m: "invite_only", e: "ada@example.com" });
  assert.deepEqual(readAccessSession(INVITE_LINK, legacy), { granted: true, email: "ada@example.com" });
  const removed = signAccessCookie({ token: "tok123", mode: "invite_only", email: "bob@example.com" });
  assert.equal(readAccessSession(INVITE_LINK, removed).granted, false);
});

test("open links never need a cookie", async () => {
  const { readAccessSession } = await load();
  const open = { token: "tok123", access_mode: "open" as const, invite_emails: [], password_version: 5 };
  assert.deepEqual(readAccessSession(open, undefined), { granted: true, email: null });
  assert.deepEqual(readAccessSession(open, "garbage"), { granted: true, email: null });
});

test("wrong password and unknown invite email use the same message", async () => {
  const { ACCESS_DENIED, ACCESS_DENIED_EMAIL, ACCESS_DENIED_PASSWORD } = await load();
  assert.equal(ACCESS_DENIED_PASSWORD, ACCESS_DENIED);
  assert.equal(ACCESS_DENIED_EMAIL, ACCESS_DENIED);
  assert.doesNotMatch(ACCESS_DENIED, /list|invite|password/i);
});

test("share password cookie: version, link id, and legacy gallery cookies", async () => {
  const { parseSharePasswordCookie, signSharePasswordCookie } = await load();
  const value = signSharePasswordCookie({ token: "tok", linkId: "link-1", passwordVersion: 3 });
  assert.deepEqual(parseSharePasswordCookie(value), { token: "tok", linkId: "link-1", passwordVersion: 3 });
  assert.deepEqual(parseSharePasswordCookie(signRaw({ t: "tok", m: "password" })), {
    token: "tok",
    linkId: null,
    passwordVersion: 1,
  });
  assert.equal(parseSharePasswordCookie(signRaw({ t: "tok", id: "link-1", m: "password" })), null);
  assert.equal(parseSharePasswordCookie(signRaw({ t: "tok", m: "invite_only" })), null);
  assert.equal(parseSharePasswordCookie(value.replace(/^./, "x")), null);
});
