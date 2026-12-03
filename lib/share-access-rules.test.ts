import assert from "node:assert/strict";
import test from "node:test";
import type { AppRole } from "./auth-rules";
import {
  SHARE_ATTEMPT_HOUR_MS,
  SHARE_ATTEMPT_WINDOW_MS,
  decideShareAccess,
  galleryGate,
  loginAllows,
  parseShareAccessBody,
  passwordCookieGrants,
  shareAttemptsLimited,
  shareGatePaused,
  shareLoginPath,
  shareOpenSummary,
  sharePasswordError,
  storedGalleryMode,
  type ShareAccessCookie,
  type ShareAccessFlags,
  type ShareAccessLink,
  type ShareAccessSession,
} from "./share-access-rules";

const NOW = Date.parse("2026-10-06T15:00:00.000Z");

const FLAGS_ON: ShareAccessFlags = {
  shareLinksEnabled: true,
  passwordEnabled: true,
  loginEnabled: true,
};

function link(partial: Partial<ShareAccessLink> = {}): ShareAccessLink {
  return {
    id: "11111111-1111-1111-1111-111111111111",
    token: "tok_abc",
    gate: "link",
    passwordVersion: 1,
    allowedEmails: [],
    allowedMinRole: null,
    ...partial,
  };
}

function decide(partial: {
  link?: Partial<ShareAccessLink>;
  flags?: Partial<ShareAccessFlags>;
  session?: ShareAccessSession;
  cookie?: ShareAccessCookie;
}) {
  return decideShareAccess({
    link: link(partial.link),
    flags: { ...FLAGS_ON, ...partial.flags },
    session: partial.session === undefined ? null : partial.session,
    cookie: partial.cookie === undefined ? null : partial.cookie,
    now: NOW,
  });
}

function session(role: AppRole, email = "ada@autumnhc.net", active = true): ShareAccessSession {
  return { email, role, active };
}

function cookie(partial: Partial<NonNullable<ShareAccessCookie>> = {}): ShareAccessCookie {
  return {
    token: "tok_abc",
    linkId: "11111111-1111-1111-1111-111111111111",
    passwordVersion: 1,
    ...partial,
  };
}

test("link-only stays open and master off closes every mode", () => {
  assert.equal(decide({ link: { gate: "link" } }), "allow");
  assert.equal(decide({ link: { gate: "link" }, flags: { shareLinksEnabled: false } }), "unavailable");
  assert.equal(decide({ link: { gate: "password" }, flags: { shareLinksEnabled: false }, cookie: cookie() }), "unavailable");
  assert.equal(
    decide({ link: { gate: "login" }, flags: { shareLinksEnabled: false }, session: session("admin") }),
    "unavailable",
  );
});

test("password and login flags fail closed", () => {
  assert.equal(decide({ link: { gate: "password" }, flags: { passwordEnabled: false }, cookie: cookie() }), "unavailable");
  assert.equal(decide({ link: { gate: "login" }, flags: { loginEnabled: false }, session: session("admin") }), "unavailable");
  assert.equal(shareGatePaused("password", { ...FLAGS_ON, passwordEnabled: false }), true);
  assert.equal(shareGatePaused("login", { ...FLAGS_ON, loginEnabled: false }), true);
  assert.equal(shareGatePaused("link", FLAGS_ON), false);
});

test("password cookies match the link id and password version", () => {
  const cases: { name: string; cookie: ShareAccessCookie; version?: number; expect: "allow" | "need_password" }[] = [
    { name: "no cookie", cookie: null, expect: "need_password" },
    { name: "current cookie", cookie: cookie(), expect: "allow" },
    { name: "legacy cookie at version 1", cookie: cookie({ linkId: null }), expect: "allow" },
    { name: "wrong version", cookie: cookie({ passwordVersion: 1 }), version: 2, expect: "need_password" },
    { name: "legacy cookie after reset", cookie: cookie({ linkId: null, passwordVersion: 1 }), version: 2, expect: "need_password" },
    { name: "other link id", cookie: cookie({ linkId: "22222222-2222-2222-2222-222222222222" }), expect: "need_password" },
    { name: "other token", cookie: cookie({ token: "other" }), expect: "need_password" },
  ];
  for (const row of cases) {
    const decision = decide({
      link: { gate: "password", passwordVersion: row.version ?? 1 },
      cookie: row.cookie,
    });
    assert.equal(decision, row.expect, row.name);
  }
  assert.equal(passwordCookieGrants(link({ passwordVersion: 2 }), cookie({ passwordVersion: 2 })), true);
});

test("login mode: sign-in, either restriction, or any active user", () => {
  const restricted = { gate: "login" as const, allowedEmails: ["ada@autumnhc.net"], allowedMinRole: "approver" as const };
  const rows: { name: string; link?: Partial<ShareAccessLink>; session: ShareAccessSession; expect: string }[] = [
    { name: "signed out", session: null, link: { gate: "login" }, expect: "need_login" },
    { name: "deactivated", session: session("admin", "ada@autumnhc.net", false), link: { gate: "login" }, expect: "forbidden_user" },
    { name: "any active user", session: session("viewer", "new@autumnhc.net"), link: { gate: "login" }, expect: "allow" },
    { name: "email match below role", session: session("viewer"), link: restricted, expect: "allow" },
    { name: "role match off the list", session: session("approver", "other@autumnhc.net"), link: restricted, expect: "allow" },
    { name: "neither match", session: session("contributor", "other@autumnhc.net"), link: restricted, expect: "forbidden_user" },
    {
      name: "email list only refuses another domain user",
      session: session("admin", "other@autumnhc.net"),
      link: { gate: "login", allowedEmails: ["ada@autumnhc.net"] },
      expect: "forbidden_user",
    },
    {
      name: "email list matches case-insensitively",
      session: session("viewer", "Ada@AutumnHC.net"),
      link: { gate: "login", allowedEmails: ["ada@autumnhc.net"] },
      expect: "allow",
    },
    {
      name: "role only",
      session: session("contributor"),
      link: { gate: "login", allowedMinRole: "approver" },
      expect: "forbidden_user",
    },
  ];
  for (const row of rows) {
    assert.equal(decide({ link: row.link, session: row.session }), row.expect, row.name);
  }
  assert.equal(loginAllows(link({ allowedEmails: [], allowedMinRole: null }), { email: "a@b.co", role: "viewer" }), true);
});

test("rate limit is five failures in 15 minutes per IP or 50 in an hour per link", () => {
  const recent = [0, 1, 2, 3].map((n) => NOW - n * 1000);
  const cases: Array<[string, number[], number[], boolean]> = [
    ["four recent from this IP", recent, recent, false],
    ["five recent from this IP", [...recent, NOW - 1000], [...recent, NOW - 1000], true],
    [
      "five from this IP, older than 15 minutes",
      Array.from({ length: 5 }, () => NOW - SHARE_ATTEMPT_WINDOW_MS - 1000),
      Array.from({ length: 5 }, () => NOW - SHARE_ATTEMPT_WINDOW_MS - 1000),
      false,
    ],
    [
      "49 on the link across many IPs this hour",
      [],
      Array.from({ length: 49 }, (_, n) => NOW - n * 1000),
      false,
    ],
    [
      "50 on the link across many IPs this hour, none from this IP",
      [],
      Array.from({ length: 50 }, (_, n) => NOW - n * 1000),
      true,
    ],
    [
      "50 on the link, all older than an hour",
      [],
      Array.from({ length: 50 }, (_, n) => NOW - SHARE_ATTEMPT_HOUR_MS - 1 - n),
      false,
    ],
    ["future timestamps are ignored", [NOW + 5000, NOW + 6000, NOW + 7000, NOW + 8000, NOW + 9000], [], false],
  ];
  for (const [name, ip, all, expected] of cases) {
    assert.equal(shareAttemptsLimited(ip, NOW, all), expected, name);
  }
});

test("access body parsing and gallery mode names", () => {
  assert.equal(galleryGate("open"), "link");
  assert.equal(galleryGate("password"), "password");
  assert.equal(storedGalleryMode("link"), "open");
  const created = parseShareAccessBody(
    { viewer_access: "password", password: "correct horse", allowed_emails: ["Ada@AutumnHC.net", "ada@autumnhc.net"] },
    { passwordEnabled: true, loginEnabled: true, requirePassword: true, defaultGate: "link" },
  );
  assert.deepEqual(created, {
    input: {
      gate: "password",
      password: "correct horse",
      allowedEmails: ["ada@autumnhc.net"],
      allowedMinRole: null,
    },
  });
  assert.equal(sharePasswordError("short"), "Password must be at least 8 characters.");
  const turnedOff = parseShareAccessBody(
    { viewer_access: "login" },
    { passwordEnabled: true, loginEnabled: false, requirePassword: false, defaultGate: "link" },
  );
  assert.deepEqual(turnedOff, { error: "Sign-in access is turned off." });
  const legacy = parseShareAccessBody(
    { access_mode: "open" },
    { passwordEnabled: true, loginEnabled: true, requirePassword: false, defaultGate: "password" },
  );
  assert.equal("input" in legacy && legacy.input.gate, "link");
  const delivery = parseShareAccessBody(
    { access_mode: "watermarked", viewer_access: "link" },
    { passwordEnabled: true, loginEnabled: true, requirePassword: false, defaultGate: "link" },
  );
  assert.equal("input" in delivery && delivery.input.gate, "link");
});

test("login return path and open summary stay free of filenames", () => {
  assert.equal(shareLoginPath("library", "abc"), "/login?next=%2Fs%2Fabc");
  assert.equal(shareLoginPath("gallery", "abc"), "/login?next=%2Fc%2Fabc");
  const line = shareOpenSummary({
    count: 2,
    lastOpenedAt: "2026-10-06T15:00:00.000Z",
    lastViewerEmail: null,
    formatWhen: () => "Oct 6",
  });
  assert.equal(line, "Opened 2 times · last Oct 6 by anonymous");
  assert.equal(line?.toLowerCase().includes(".jpg"), false);
});
