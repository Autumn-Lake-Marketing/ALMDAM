import assert from "node:assert/strict";
import test from "node:test";
import { APP_ROLES, hasRole, type AppRole } from "./auth-rules";
import {
  CAPABILITIES,
  CAPABILITY_INFO,
  LAST_FULL_ADMIN_ERROR,
  ROLE_DEFAULT_REVOKES_ALLOWED,
  accessStampSource,
  can,
  canApproveUploads,
  effectiveCapabilities,
  grantChangeRefusal,
  grantsThatCount,
  isFullAdmin,
  lastFullAdminBlocked,
  pictureRole,
  roleAccess,
  roleDefaults,
  roleHasByDefault,
  stateFor,
  canBeAdded,
  offeredCapabilities,
  hasReviewRequest,
  pictureRoleFor,
} from "./access-grant-rules";
import { CAPABILITY_AI_LEVEL, limitChoicesForPerson, personCeiling, personLimit, DEFAULT_AI_ROLE_LIMITS } from "./ai-levels";
import { accessCheckDue, accessRefreshNeeded, ACCESS_CHECK_MIN_GAP_MS, ACCESS_REFRESH_MIN_GAP_MS } from "./access-watch";

/** The role each capability's checks needed before this phase (requireRole / hasRole). */
const BEFORE: Record<(typeof CAPABILITIES)[number], AppRole> = {
  upload: "contributor",
  collections: "approver",
  review_queue: "approver",
  approve_uploads: "approver",
  requests: "approver",
  edit_tags: "approver",
  // Approvers too since Oct 27, 2026, item 3 (it was admin before).
  ai_description: "approver",
};

test("role defaults are exactly the old role checks, so nobody's access changes without a grant", () => {
  for (const role of APP_ROLES) {
    for (const capability of CAPABILITIES) {
      const old = role !== "guest" && hasRole(role, BEFORE[capability]);
      assert.equal(roleHasByDefault(role, capability), old, `${role} ${capability}`);
    }
    assert.deepEqual(effectiveCapabilities(role, []), roleDefaults(role));
  }
  assert.deepEqual(roleDefaults("guest"), []);
  assert.deepEqual(roleDefaults("viewer"), []);
  assert.deepEqual(roleDefaults("contributor"), ["upload"]);
  assert.deepEqual(roleDefaults("admin"), [...CAPABILITIES]);
});

test("every capability has a label and description, and the list has the five the spec names", () => {
  for (const capability of CAPABILITIES) {
    assert.ok(CAPABILITY_INFO[capability].label.length > 3);
    assert.ok(CAPABILITY_INFO[capability].description.length > 20);
  }
  for (const needed of ["collections", "review_queue", "requests", "edit_tags", "approve_uploads"]) {
    assert.ok((CAPABILITIES as readonly string[]).includes(needed), needed);
  }
});

test("A4: a grant adds or removes exactly one capability, for any role", () => {
  assert.deepEqual(effectiveCapabilities("viewer", [{ capability: "collections", effect: "add" }]), ["collections"]);
  assert.deepEqual(effectiveCapabilities("approver", [{ capability: "upload", effect: "remove" }]), [
    "collections",
    "review_queue",
    "approve_uploads",
    "requests",
    "edit_tags",
    "ai_description",
  ]);
  assert.deepEqual(
    effectiveCapabilities("contributor", [
      { capability: "edit_tags", effect: "add" },
      { capability: "upload", effect: "remove" },
    ]),
    ["edit_tags"],
  );
  // Unknown names and "default" rows are ignored; an add of something the role has is a no-op.
  assert.deepEqual(
    effectiveCapabilities("contributor", [
      { capability: "fly", effect: "add" },
      { capability: "collections", effect: "default" },
      { capability: "upload", effect: "add" },
    ]),
    ["upload"],
  );
});

test("decisions Oct 25 (item 9): the Review queue and Approve uploads are never added below Approver", () => {
  for (const role of ["viewer", "contributor"] as const) {
    const rows = [
      { capability: "review_queue", effect: "add" },
      { capability: "approve_uploads", effect: "add" },
    ];
    // Old stored additions no longer count.
    assert.deepEqual(effectiveCapabilities(role, rows).filter((c) => c === "review_queue" || c === "approve_uploads"), [], role);
    assert.deepEqual(grantsThatCount(role, rows), [], role);
    for (const capability of ["review_queue", "approve_uploads"] as const) {
      assert.equal(canBeAdded(role, capability), false);
      assert.equal(offeredCapabilities(role).includes(capability), false, `${role} is not offered ${capability}`);
      assert.match(grantChangeRefusal({ role, capability, next: "add" }) ?? "", /Approvers and Admins only/);
    }
  }
  // Approvers and Admins keep them, and an admin can still take them away.
  for (const role of ["approver", "admin"] as const) {
    assert.ok(effectiveCapabilities(role).includes("review_queue"));
    assert.equal(grantChangeRefusal({ role, capability: "review_queue", next: "remove" }), null);
    assert.deepEqual(effectiveCapabilities(role, [{ capability: "review_queue", effect: "remove" }]).includes("review_queue"), false);
  }
  // Everything else can still be given to a Viewer.
  assert.equal(canBeAdded("viewer", "collections"), true);
  assert.equal(canBeAdded("viewer", "edit_tags"), true);
});

test("per-file review: an open request opens that file only, and shows it as an Approver would", () => {
  const viewer = { role: "viewer" as const, capabilities: effectiveCapabilities("viewer"), reviewFiles: ["file-a"] };
  assert.equal(hasReviewRequest(viewer, "file-a"), true);
  assert.equal(hasReviewRequest(viewer, "file-b"), false);
  assert.equal(pictureRoleFor(viewer, "file-a"), "approver");
  assert.equal(pictureRoleFor(viewer, "file-b"), "viewer");
  assert.equal(pictureRoleFor({ role: "guest", capabilities: [], reviewFiles: ["file-a"] }, "file-a"), "guest", "guests never");
});

test("guests can never be given anything", () => {
  const all = CAPABILITIES.map((capability) => ({ capability, effect: "add" }));
  assert.deepEqual(effectiveCapabilities("guest", all), []);
  assert.deepEqual(grantsThatCount("guest", all), []);
  assert.match(grantChangeRefusal({ role: "guest", capability: "collections", next: "add" }) ?? "", /Guests can only browse/);
});

test("A5: removals count only while ROLE_DEFAULT_REVOKES_ALLOWED is on (the one switch)", () => {
  assert.equal(ROLE_DEFAULT_REVOKES_ALLOWED, true, "the phase ships with removals allowed (assumed A5)");
  const rows = [{ capability: "upload", effect: "remove" }];
  assert.deepEqual(effectiveCapabilities("contributor", rows, true), []);
  assert.deepEqual(effectiveCapabilities("contributor", rows, false), ["upload"], "switched off: the default comes back");
  assert.match(grantChangeRefusal({ role: "contributor", capability: "upload", next: "remove", revokesAllowed: false }) ?? "", /turned off/);
  assert.equal(grantChangeRefusal({ role: "contributor", capability: "upload", next: "remove", revokesAllowed: true }), null);
  assert.equal(grantChangeRefusal({ role: "viewer", capability: "collections", next: "add", revokesAllowed: false }), null, "additions stay");
});

test("saving turns a tick into the stored state: default when the role agrees", () => {
  assert.equal(stateFor("viewer", "collections", true), "add");
  assert.equal(stateFor("viewer", "collections", false), "default");
  assert.equal(stateFor("approver", "collections", false), "remove");
  assert.equal(stateFor("approver", "collections", true), "default");
  assert.match(grantChangeRefusal({ role: "approver", capability: "collections", next: "add" }) ?? "", /already part/);
  assert.match(grantChangeRefusal({ role: "viewer", capability: "collections", next: "remove" }) ?? "", /nothing to take away/);
});

test("approving needs both the Review queue and Approve uploads", () => {
  assert.equal(canApproveUploads(roleAccess("approver")), true);
  assert.equal(canApproveUploads({ role: "contributor", capabilities: ["approve_uploads"] }), false);
  assert.equal(canApproveUploads({ role: "contributor", capabilities: ["approve_uploads", "review_queue"] }), true);
  assert.equal(canApproveUploads({ role: "admin", capabilities: ["approve_uploads"] }), false);
});

test("the last active admin with full rights is protected", () => {
  assert.equal(isFullAdmin({ role: "admin", active: true, removals: 0 }), true);
  assert.equal(isFullAdmin({ role: "admin", active: true, removals: 1 }), false);
  assert.equal(isFullAdmin({ role: "admin", active: false, removals: 0 }), false);
  assert.equal(lastFullAdminBlocked({ targetIsFullAdmin: true, staysFullAdmin: false, fullAdmins: 1 }), true);
  assert.equal(lastFullAdminBlocked({ targetIsFullAdmin: true, staysFullAdmin: false, fullAdmins: 2 }), false);
  assert.equal(lastFullAdminBlocked({ targetIsFullAdmin: false, staysFullAdmin: false, fullAdmins: 1 }), false);
  assert.equal(lastFullAdminBlocked({ targetIsFullAdmin: true, staysFullAdmin: true, fullAdmins: 1 }), false);
  assert.equal(lastFullAdminBlocked({ targetIsFullAdmin: true, staysFullAdmin: false, fullAdmins: 0 }), true);
  assert.match(LAST_FULL_ADMIN_ERROR, /At least one active admin/);
});

test("pictures: the Review queue shows files waiting for review as an Approver sees them; nothing lowers a role", () => {
  assert.equal(pictureRole({ role: "contributor", capabilities: ["upload", "review_queue"] }), "approver");
  assert.equal(pictureRole({ role: "viewer", capabilities: [] }), "viewer");
  assert.equal(pictureRole({ role: "approver", capabilities: [] }), "approver");
  assert.equal(pictureRole({ role: "admin", capabilities: ["upload"] }), "admin");
  assert.equal(can(roleAccess("guest"), "upload"), false);
});

test("M4 stamp changes with the role, active flag, and capabilities, and ignores their order", () => {
  const a = accessStampSource({ role: "viewer", active: true, capabilities: ["collections", "upload"] });
  assert.equal(a, accessStampSource({ role: "viewer", active: true, capabilities: ["upload", "collections"] }));
  assert.notEqual(a, accessStampSource({ role: "viewer", active: true, capabilities: ["upload"] }));
  assert.notEqual(a, accessStampSource({ role: "contributor", active: true, capabilities: ["collections", "upload"] }));
  assert.notEqual(a, accessStampSource({ role: "viewer", active: false, capabilities: ["collections", "upload"] }));
});

test("M4 watcher: checks at most every couple of seconds, refreshes on a change, sign-out, or deactivation, never in a loop", () => {
  assert.equal(accessCheckDue(null, 0), true);
  assert.equal(accessCheckDue(1000, 1000 + ACCESS_CHECK_MIN_GAP_MS - 1), false);
  assert.equal(accessCheckDue(1000, 1000 + ACCESS_CHECK_MIN_GAP_MS), true);
  const base = { rendered: "s1", lastRefreshAt: null, now: 10_000 };
  assert.equal(accessRefreshNeeded({ ...base, answer: { status: 200, stamp: "s1" } }), false);
  assert.equal(accessRefreshNeeded({ ...base, answer: { status: 200, stamp: "s2" } }), true);
  assert.equal(accessRefreshNeeded({ ...base, answer: { status: 401 } }), true);
  assert.equal(accessRefreshNeeded({ ...base, answer: { status: 403 } }), true);
  assert.equal(accessRefreshNeeded({ ...base, answer: { status: 500 } }), false);
  assert.equal(accessRefreshNeeded({ ...base, answer: { status: 200, stamp: null } }), false);
  assert.equal(
    accessRefreshNeeded({ ...base, lastRefreshAt: 10_000 - ACCESS_REFRESH_MIN_GAP_MS + 1, answer: { status: 200, stamp: "s2" } }),
    false,
    "just refreshed: wait",
  );
});

test("AI apps: a grant can raise what a person's AI app may hold, never past it, and a removal never lowers it", () => {
  assert.equal(personCeiling("viewer"), "read");
  assert.equal(personCeiling("viewer", ["upload"]), "contribute");
  assert.equal(personCeiling("contributor", ["upload", "review_queue"]), "review");
  assert.equal(personCeiling("approver", []), "review", "a removal does not lower the role's ceiling");
  assert.equal(personCeiling("guest", ["review_queue"]), "none");
  assert.equal(CAPABILITY_AI_LEVEL.ai_description, "none");
  assert.deepEqual(limitChoicesForPerson("viewer", ["upload"]), ["none", "read", "contribute"]);
  // The role's own limit still applies until an admin raises the person's limit.
  const roleLimits = { ...DEFAULT_AI_ROLE_LIMITS };
  assert.equal(personLimit({ role: "contributor", roleLimits, capabilities: ["upload", "review_queue"] }), "contribute");
  assert.equal(personLimit({ role: "contributor", roleLimits, override: "review", capabilities: ["upload", "review_queue"] }), "review");
  assert.equal(personLimit({ role: "contributor", roleLimits, override: "review", capabilities: ["upload"] }), "contribute");
});
