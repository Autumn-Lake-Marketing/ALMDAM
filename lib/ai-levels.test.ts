import assert from "node:assert/strict";
import test from "node:test";
import type { AppRole } from "./auth-rules";
import {
  AI_LEVELS_AVAILABLE,
  DEFAULT_AI_ROLE_LIMITS,
  aiRoleLimitKey,
  effectiveLevels,
  grantableLevels,
  highestLevel,
  levelsFromScope,
  levelsLabel,
  levelsToGrant,
  limitChoicesForRole,
  normalizeLevels,
  personLimit,
  roleCeiling,
  roleLimitsFromSettings,
  scopeString,
  type AiLevel,
  type AiLevelLimit,
} from "./ai-levels";

test("defaults: guest and viewer none, contributor contribute, approver review, admin everything", () => {
  assert.deepEqual(DEFAULT_AI_ROLE_LIMITS, {
    guest: "none",
    viewer: "none",
    contributor: "contribute",
    approver: "review",
    admin: "admin",
  });
});

test("role ceilings follow the minimum role for each level", () => {
  const cases: [AppRole, AiLevelLimit][] = [
    ["guest", "none"],
    ["viewer", "read"],
    ["contributor", "contribute"],
    ["approver", "review"],
    ["admin", "admin"],
  ];
  for (const [role, ceiling] of cases) assert.equal(roleCeiling(role), ceiling, role);
  assert.deepEqual(limitChoicesForRole("viewer"), ["none", "read"]);
  assert.deepEqual(limitChoicesForRole("guest"), ["none"]);
  assert.deepEqual(limitChoicesForRole("admin"), ["none", "read", "contribute", "review", "admin"]);
});

test("levels are cumulative", () => {
  assert.deepEqual(normalizeLevels(["review"]), ["read", "contribute", "review"]);
  assert.deepEqual(normalizeLevels(["read", "admin"]), ["read", "contribute", "review", "admin"]);
  assert.deepEqual(normalizeLevels([]), []);
  assert.deepEqual(normalizeLevels(["bogus"]), []);
  assert.equal(highestLevel(["read", "contribute"]), "contribute");
  assert.equal(levelsLabel(["read", "contribute"]), "Read + Contribute");
  assert.equal(levelsLabel([]), "No AI access");
});

const limits = { ...DEFAULT_AI_ROLE_LIMITS };

test("person limit: override replaces the role limit but never exceeds the role", () => {
  const cases: { role: string; override?: AiLevelLimit | null; want: AiLevelLimit }[] = [
    { role: "guest", want: "none" },
    { role: "guest", override: "read", want: "none" },
    { role: "viewer", want: "none" },
    { role: "viewer", override: "read", want: "read" },
    { role: "viewer", override: "admin", want: "read" },
    { role: "contributor", want: "contribute" },
    { role: "contributor", override: "none", want: "none" },
    { role: "approver", want: "review" },
    { role: "approver", override: "read", want: "read" },
    { role: "admin", want: "admin" },
    { role: "admin", override: "review", want: "review" },
    { role: "nobody", want: "none" },
  ];
  for (const row of cases) {
    assert.equal(personLimit({ role: row.role, roleLimits: limits, override: row.override }), row.want, JSON.stringify(row));
  }
});

test("effective levels are the smallest of granted, limit, and role", () => {
  const cases: {
    granted: AiLevel[];
    role: AppRole;
    active?: boolean;
    override?: AiLevelLimit | null;
    roleLimits?: Partial<Record<AppRole, AiLevelLimit>>;
    want: AiLevel[];
  }[] = [
    { granted: ["read"], role: "viewer", want: [] },
    { granted: ["read"], role: "viewer", override: "read", want: ["read"] },
    { granted: ["read"], role: "viewer", roleLimits: { viewer: "read" }, want: ["read"] },
    { granted: ["read", "contribute"], role: "contributor", want: ["read", "contribute"] },
    { granted: ["read", "contribute", "review"], role: "contributor", want: ["read", "contribute"] },
    { granted: ["read"], role: "approver", want: ["read"] },
    { granted: ["read", "contribute", "review", "admin"], role: "admin", want: ["read", "contribute", "review", "admin"] },
    { granted: ["read", "contribute", "review", "admin"], role: "approver", want: ["read", "contribute", "review"] },
    // Demoted: an admin's full grant shrinks to what a viewer with a Read override may do.
    { granted: ["read", "contribute", "review", "admin"], role: "viewer", override: "read", want: ["read"] },
    { granted: ["read"], role: "admin", active: false, want: [] },
    { granted: ["read"], role: "guest", override: "read", want: [] },
    { granted: ["read"], role: "admin", roleLimits: { admin: "none" }, want: [] },
  ];
  for (const row of cases) {
    const got = effectiveLevels({
      granted: row.granted,
      role: row.role,
      active: row.active ?? true,
      roleLimits: { ...limits, ...row.roleLimits },
      override: row.override,
    });
    assert.deepEqual(got, row.want, JSON.stringify(row));
  }
});

test("every level is grantable now, up to the person's limit, and Read is always part of a grant", () => {
  assert.deepEqual(AI_LEVELS_AVAILABLE, ["read", "contribute", "review", "admin"]);
  assert.deepEqual(grantableLevels("admin"), ["read", "contribute", "review", "admin"]);
  assert.deepEqual(levelsToGrant(["admin"], grantableLevels("admin")), ["read", "contribute", "review", "admin"]);
  assert.deepEqual(levelsToGrant(["admin"], grantableLevels("review")), ["read", "contribute", "review"]);
  assert.deepEqual(grantableLevels("review"), ["read", "contribute", "review"]);
  assert.deepEqual(grantableLevels("contribute"), ["read", "contribute"]);
  assert.deepEqual(grantableLevels("read"), ["read"]);
  assert.deepEqual(grantableLevels("none"), []);
  assert.deepEqual(grantableLevels("review", ["read", "contribute", "review"]), ["read", "contribute", "review"]);
  assert.deepEqual(levelsToGrant([], ["read"]), ["read"]);
  assert.deepEqual(levelsToGrant(["review"], ["read"]), ["read"]);
  assert.deepEqual(levelsToGrant(["read"], []), []);
  assert.deepEqual(levelsToGrant(["contribute"], ["read", "contribute"]), ["read", "contribute"]);
});

test("scopes round-trip", () => {
  assert.equal(scopeString(["read", "contribute"]), "almdam:read almdam:contribute");
  assert.deepEqual(levelsFromScope("almdam:contribute  almdam:read openid"), ["read", "contribute"]);
  assert.deepEqual(levelsFromScope(""), []);
  assert.deepEqual(levelsFromScope(null), []);
});

test("role limits read from app_settings strings, with defaults and guest forced to none", () => {
  const got = roleLimitsFromSettings([
    { key: aiRoleLimitKey("viewer"), value: "read" },
    { key: aiRoleLimitKey("contributor"), value: '"none"' },
    { key: aiRoleLimitKey("approver"), value: "bogus" },
    { key: "ai_max_level_guest", value: "admin" },
  ]);
  assert.equal(got.viewer, "read");
  assert.equal(got.contributor, "none");
  assert.equal(got.approver, "review");
  assert.equal(got.admin, "admin");
  assert.equal(got.guest, "none");
});

test("Review is offered at connect now, and existing connections keep the levels they were granted", () => {
  const approverLimit = personLimit({ role: "approver", roleLimits: DEFAULT_AI_ROLE_LIMITS });
  assert.deepEqual(grantableLevels(approverLimit), ["read", "contribute", "review"]);
  assert.deepEqual(grantableLevels(personLimit({ role: "contributor", roleLimits: DEFAULT_AI_ROLE_LIMITS })), ["read", "contribute"]);
  // A connection made before Review existed was granted Read + Contribute and stays there.
  assert.deepEqual(
    effectiveLevels({ granted: ["read", "contribute"], role: "approver", active: true, roleLimits: DEFAULT_AI_ROLE_LIMITS }),
    ["read", "contribute"],
  );
  assert.deepEqual(levelsToGrant(["review"], grantableLevels(approverLimit)), ["read", "contribute", "review"]);
});
