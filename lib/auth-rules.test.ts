import assert from "node:assert/strict";
import test from "node:test";
import {
  canDownload,
  canUsePasswordSignIn,
  confirmLinkDestination,
  confirmLinkType,
  isSignInLinkType,
  INVALID_LOGIN_MESSAGE,
  accountSetupLimited,
  jwtPayload,
  signedInWithPassword,
  decidePostSignIn,
  hasRole,
  preapproveHelp,
  rolesForAssignment,
  isEmailAllowed,
  isPublicPath,
  lastAdminChangeBlocked,
  mapAuthError,
  resolveRoleOnSignIn,
  safeNextPath,
  validatePassword,
  type SignInSource,
} from "./auth-rules";

const DOMAINS = ["autumnlakemarketing.com", "autumnhc.net"];

test("hasRole follows guest < viewer < contributor < approver < admin", () => {
  const order = ["guest", "viewer", "contributor", "approver", "admin"] as const;
  for (const user of order) {
    for (const min of order) {
      assert.equal(hasRole(user, min), order.indexOf(user) >= order.indexOf(min), `${user} vs ${min}`);
    }
  }
  assert.equal(hasRole("viewer", "viewer"), true);
  assert.equal(hasRole("viewer", "contributor"), false);
  assert.equal(hasRole("contributor", "viewer"), true);
  assert.equal(hasRole("contributor", "contributor"), true);
  assert.equal(hasRole("contributor", "approver"), false);
  assert.equal(hasRole("approver", "contributor"), true);
  assert.equal(hasRole("approver", "admin"), false);
  assert.equal(hasRole("admin", "viewer"), true);
  assert.equal(hasRole("admin", "approver"), true);
  assert.equal(hasRole("admin", "admin"), true);
});

test("canDownload is false only for guest", () => {
  const cases = [
    ["guest", false],
    ["viewer", true],
    ["contributor", true],
    ["approver", true],
    ["admin", true],
  ] as const;
  for (const [role, allowed] of cases) {
    assert.equal(canDownload(role), allowed, role);
  }
});

test("guest stays hidden for new assignments when the toggle is off", () => {
  assert.equal(rolesForAssignment({ guestEnabled: false }).includes("guest"), false);
  assert.equal(rolesForAssignment({ guestEnabled: false, current: "guest" }).includes("guest"), true);
  assert.equal(rolesForAssignment({ guestEnabled: true }).includes("guest"), true);
  assert.match(preapproveHelp(["autumnlakemarketing.com", "autumnhc.net"]), /@autumnlakemarketing.com or @autumnhc.net/);
});

test("isEmailAllowed matches the domain exactly and ignores case", () => {
  assert.equal(isEmailAllowed("A@AutumnLakeMarketing.com", DOMAINS, []), true);
  assert.equal(isEmailAllowed("person@autumnhc.net", DOMAINS, []), true);
  assert.equal(isEmailAllowed("person@mail.autumnlakemarketing.com", DOMAINS, []), false);
  assert.equal(isEmailAllowed("person@gmail.com", DOMAINS, []), false);
  assert.equal(isEmailAllowed("person@notautumnlakemarketing.com", DOMAINS, []), false);
  assert.equal(
    isEmailAllowed("person@mail.autumnlakemarketing.com", ["mail.autumnlakemarketing.com"], []),
    true,
  );
});

test("an invite allows an outside email and its role is applied", () => {
  assert.equal(isEmailAllowed("Guest@Vendor.com", DOMAINS, ["guest@vendor.com"]), true);
  assert.deepEqual(
    resolveRoleOnSignIn("guest@vendor.com", null, { role: "contributor" }, [], DOMAINS),
    { ok: true, role: "contributor" },
  );
  assert.deepEqual(
    resolveRoleOnSignIn("a@autumnlakemarketing.com", null, { role: "approver" }, [], DOMAINS),
    { ok: true, role: "approver" },
  );
});

test("an allowed domain with no invite becomes viewer", () => {
  assert.deepEqual(
    resolveRoleOnSignIn("new@autumnhc.net", null, null, [], DOMAINS),
    { ok: true, role: "viewer" },
  );
  assert.deepEqual(resolveRoleOnSignIn("new@gmail.com", null, null, [], DOMAINS), {
    ok: false,
    reason: "not_allowed",
  });
});

test("a bootstrap email becomes admin", () => {
  assert.deepEqual(
    resolveRoleOnSignIn("boss@gmail.com", null, null, ["Boss@gmail.com"], DOMAINS),
    { ok: true, role: "admin" },
  );
  assert.deepEqual(
    resolveRoleOnSignIn(
      "boss@gmail.com",
      { role: "viewer", active: true },
      null,
      ["boss@gmail.com"],
      DOMAINS,
    ),
    { ok: true, role: "admin" },
  );
});

test("an existing user keeps their role unless they are on the bootstrap list", () => {
  assert.deepEqual(
    resolveRoleOnSignIn(
      "a@autumnlakemarketing.com",
      { role: "contributor", active: true },
      { role: "admin" },
      [],
      DOMAINS,
    ),
    { ok: true, role: "contributor" },
  );
});

test("a deactivated user is blocked, including bootstrap emails", () => {
  assert.deepEqual(
    resolveRoleOnSignIn(
      "a@autumnlakemarketing.com",
      { role: "approver", active: false },
      null,
      ["a@autumnlakemarketing.com"],
      DOMAINS,
    ),
    { ok: false, reason: "deactivated" },
  );
  assert.deepEqual(
    canUsePasswordSignIn("a@autumnlakemarketing.com", { active: false }, DOMAINS, [], []),
    { ok: false, reason: "deactivated" },
  );
  assert.deepEqual(canUsePasswordSignIn("nope@gmail.com", null, DOMAINS, [], []), {
    ok: false,
    reason: "not_allowed",
  });
});

test("the last active admin cannot be demoted or deactivated", () => {
  const last = { role: "admin" as const, active: true };
  assert.equal(
    lastAdminChangeBlocked({ target: last, next: { role: "approver", active: true }, activeAdminCount: 1 }),
    true,
  );
  assert.equal(
    lastAdminChangeBlocked({ target: last, next: { role: "admin", active: false }, activeAdminCount: 1 }),
    true,
  );
  assert.equal(
    lastAdminChangeBlocked({ target: last, next: { role: "admin", active: true }, activeAdminCount: 1 }),
    false,
  );
  assert.equal(
    lastAdminChangeBlocked({
      target: last,
      next: { role: "viewer", active: true },
      activeAdminCount: 2,
    }),
    false,
  );
  assert.equal(
    lastAdminChangeBlocked({
      target: { role: "viewer", active: true },
      next: { role: "viewer", active: false },
      activeAdminCount: 1,
    }),
    false,
  );
});

test("decidePostSignIn applies the same allow, invite, bootstrap, and deactivated rules on every source", () => {
  const sources: SignInSource[] = ["confirm", "password"];
  for (const source of sources) {
    assert.deepEqual(decidePostSignIn(source, "new@autumnhc.net", null, null, [], DOMAINS), {
      ok: true,
      role: "viewer",
    });
    assert.deepEqual(
      decidePostSignIn(source, "guest@vendor.com", null, { role: "contributor" }, [], DOMAINS),
      { ok: true, role: "contributor" },
    );
    assert.deepEqual(
      decidePostSignIn(source, "boss@gmail.com", null, null, ["boss@gmail.com"], DOMAINS),
      { ok: true, role: "admin" },
    );
    assert.deepEqual(decidePostSignIn(source, "nope@gmail.com", null, null, [], DOMAINS), {
      ok: false,
      reason: "not_allowed",
    });
    assert.deepEqual(
      decidePostSignIn(
        source,
        "a@autumnlakemarketing.com",
        { role: "approver", active: false },
        null,
        ["a@autumnlakemarketing.com"],
        DOMAINS,
      ),
      { ok: false, reason: "deactivated" },
    );
  }
});

test("mapAuthError turns expired or invalid links into link_expired", () => {
  for (const code of [
    "otp_expired",
    "bad_code_verifier",
    "flow_state_not_found",
    "invalid_token_hash",
    "used_token_hash",
  ]) {
    assert.equal(mapAuthError(code), "link_expired");
  }
  assert.equal(mapAuthError("not_allowed"), "not_allowed");
});

test("validatePassword requires 10 characters and a matching confirm", () => {
  assert.equal(validatePassword("123456789", "123456789").ok, false);
  assert.deepEqual(validatePassword("1234567890", "1234567890"), { ok: true });
  assert.equal(validatePassword("1234567890", "1234567899").ok, false);
});

test("safeNextPath keeps a single-slash path and rejects off-site targets", () => {
  assert.equal(safeNextPath("//evil.com"), "/");
  assert.equal(safeNextPath("https://evil.com/phish"), "/");
  assert.equal(safeNextPath("/account/password"), "/account/password");
  assert.equal(safeNextPath(null), "/");
});

for (const [input, expected] of [
  ["/ok?x=1", "/ok?x=1"],
  ["/s/abc", "/s/abc"],
  ["/c/abc", "/c/abc"],
  [decodeURIComponent("/%09/evil.com"), "/"],
  ["/\t/evil.com", "/"],
  ["/\\evil.com", "/"],
  ["//evil.com", "/"],
  ["/\u007f/evil.com", "/"],
  ["", "/"],
] as const) {
  test(`safeNextPath(${JSON.stringify(input)}) is ${expected}`, () => {
    assert.equal(safeNextPath(input), expected);
  });
}

test("public upload links and their APIs do not require a session", () => {
  assert.equal(isPublicPath("/u/abc"), true);
  assert.equal(isPublicPath("/c/abc"), true);
  assert.equal(isPublicPath("/s/abc"), true);
  assert.equal(isPublicPath("/e/abc"), true);
  assert.equal(isPublicPath("/e/abc.jpg"), true);
  assert.equal(isPublicPath("/embeds"), false);
  assert.equal(isPublicPath("/api/embeds/abc"), false);
  assert.equal(isPublicPath("/api/share/abc/download"), true);
  assert.equal(isPublicPath("/api/share/abc"), false);
  assert.equal(isPublicPath("/collections"), false);
  assert.equal(isPublicPath("/libraries"), false);
  assert.equal(isPublicPath("/login"), true);
  assert.equal(isPublicPath("/auth/callback"), true);
  assert.equal(isPublicPath("/auth/confirm"), true);
  assert.equal(isPublicPath("/account"), false);
  assert.equal(isPublicPath("/account/password"), false);
  assert.equal(isPublicPath("/api/links/access"), true);
  assert.equal(isPublicPath("/api/upload"), true);
  assert.equal(isPublicPath("/api/upload/sign"), true);
  assert.equal(isPublicPath("/api/upload/multipart"), true);
  assert.equal(isPublicPath("/api/dropbox/r2-jobs/run"), true);
  // The retired parity lanes' route is gone (Nov 22, 2026): no session-free path is left for it.
  assert.equal(isPublicPath("/api/admin/media-parity/run"), false);
  assert.equal(isPublicPath("/api/admin/media-parity"), false);
  assert.equal(isPublicPath("/api/admin/media-warm/run"), true);
  assert.equal(isPublicPath("/api/admin/media-warm"), false);
  assert.equal(isPublicPath("/api/cron/dropbox-r2-jobs"), true);
  assert.equal(isPublicPath("/api/dropbox/r2-jobs"), false);
  assert.equal(isPublicPath("/api/admin/originals-backfill"), false);
  assert.equal(isPublicPath("/api/upload/duplicates"), true);
  assert.equal(isPublicPath("/api/assets/11111111-1111-1111-1111-111111111111/versions"), true);
  assert.equal(isPublicPath("/api/c/access"), true);
  assert.equal(isPublicPath("/api/s/access"), true);
  assert.equal(isPublicPath("/api/c/abc/zip"), true);
  assert.equal(isPublicPath("/api/cron/photo-releases"), true);
  assert.equal(isPublicPath("/api/cron/asset-expiry"), true);
  assert.equal(isPublicPath("/api/cron/ai-backfill"), true);
  assert.equal(isPublicPath("/api/cron/rejected-cleanup"), true);
  assert.equal(isPublicPath("/r/abc"), true);
  assert.equal(isPublicPath("/r/status/abc"), true);
  assert.equal(isPublicPath("/api/r/abc"), true);
  assert.equal(isPublicPath("/api/r/abc/access"), true);
  assert.equal(isPublicPath("/requests"), false);
  assert.equal(isPublicPath("/api/requests"), false);
  assert.equal(isPublicPath("/api/cron/other"), false);
  assert.equal(isPublicPath("/api/releases"), false);
  assert.equal(isPublicPath("/review"), false);
  assert.equal(isPublicPath("/api/upload/dropbox"), false);
  assert.equal(isPublicPath("/api/assets/11111111-1111-1111-1111-111111111111/ai-tags"), false);
});

test("AI connector paths: MCP, OAuth, discovery, and download links are public; the consent screen is not", () => {
  const open = [
    "/api/mcp",
    "/api/mcp/oauth/register",
    "/api/mcp/oauth/token",
    "/api/mcp/oauth/revoke",
    "/api/mcp/download/abc.def",
    "/api/mcp/preview/abc.def",
    "/.well-known/oauth-protected-resource",
    "/.well-known/oauth-protected-resource/api/mcp",
    "/.well-known/oauth-authorization-server",
  ];
  const closed = [
    "/connect",
    "/account/ai",
    "/api/mcp/download",
    "/api/mcp/download/a/b",
    "/api/mcp/preview",
    "/api/mcp/preview/a/b",
    "/api/mcp/other",
    "/.well-knownx",
  ];
  for (const path of open) assert.equal(isPublicPath(path), true, path);
  for (const path of closed) assert.equal(isPublicPath(path), false, path);
});

test("sign-in is email and password only: magic-link types are refused, the rest set a password", () => {
  assert.equal(isSignInLinkType("email"), true);
  assert.equal(isSignInLinkType("magiclink"), true);
  assert.equal(confirmLinkType("email"), null);
  assert.equal(confirmLinkType("magiclink"), null);
  for (const kept of ["recovery", "invite", "signup", "email_change"] as const) {
    assert.equal(confirmLinkType(kept), kept);
    assert.equal(isSignInLinkType(kept), false);
  }
  assert.equal(confirmLinkDestination("recovery", "/review"), "/account/password");
  assert.equal(confirmLinkDestination("invite", "/review"), "/account/password");
  assert.equal(confirmLinkDestination("signup", "/"), "/account/password");
  assert.equal(confirmLinkDestination("email_change", "/account"), "/account");
  for (const bad of ["//evil.example", "https://evil.example/x", "/\\evil", "javascript:alert(1)"]) {
    assert.equal(confirmLinkDestination("email_change", bad), "/");
  }
  assert.equal(INVALID_LOGIN_MESSAGE, "Wrong email or password.");
});

test("only a password sign-in counts as a full session; emailed links never do", () => {
  assert.equal(signedInWithPassword([{ method: "password", timestamp: 1 }]), true);
  assert.equal(signedInWithPassword(["password"]), true);
  assert.equal(signedInWithPassword([{ method: "otp", timestamp: 1 }, { method: "password", timestamp: 2 }]), true);
  for (const method of ["otp", "magiclink", "recovery", "invite", "email/signup", "token_refresh"]) {
    assert.equal(signedInWithPassword([{ method, timestamp: 1 }]), false, method);
  }
  assert.equal(signedInWithPassword(undefined), false);
  assert.equal(signedInWithPassword("password"), false);
  assert.equal(signedInWithPassword([null, 3]), false);
  const token = ["e30", Buffer.from(JSON.stringify({ sub: "u1", amr: [{ method: "password" }] })).toString("base64url"), "sig"].join(".");
  assert.deepEqual(jwtPayload(token)?.amr, [{ method: "password" }]);
  assert.equal(jwtPayload("not-a-jwt"), null);
  assert.equal(jwtPayload("a.%%%.c"), null);
  assert.equal(jwtPayload(null), null);
});

test("first-time accounts are limited per address and in all, per hour", () => {
  assert.equal(accountSetupLimited({ ip: 0, total: 0 }), false);
  assert.equal(accountSetupLimited({ ip: 4, total: 29 }), false);
  assert.equal(accountSetupLimited({ ip: 5, total: 5 }), true);
  assert.equal(accountSetupLimited({ ip: 0, total: 30 }), true);
});
