/**
 * Guests ask for access to files, and "Only files I can fully use" (batch 10-28, item 3): the pure
 * rules. The routes, pages, and database are covered by lib/batch-oct28-routes.test.ts.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  decisionsFor,
  fullyUsable,
  GUEST_ACCESS_MAX_FILES,
  guestAccessAnswerTitle,
  guestAccessStatus,
  guestAccessTitle,
  levelCovers,
  parseGuestAccessBody,
  parseGuestDecisionBody,
  planGuestAccess,
  showUsableFilter,
  SKIP_REASONS,
  staysWatermarkedNote,
  strongerLevel,
  usableOnlyIds,
} from "./guest-access-request-rules";

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const C = "33333333-3333-4333-8333-333333333333";
const D = "44444444-4444-4444-8444-444444444444";
const E = "55555555-5555-4555-8555-555555555555";

test("the ask: files de-duplicated, at most 50, a level, an optional message", () => {
  const ok = parseGuestAccessBody({ asset_ids: [A, A.toUpperCase(), B], level: "full", message: "  For the newsletter  " });
  assert.ok("input" in ok);
  assert.deepEqual(ok.input, { assetIds: [A, B], level: "full", message: "For the newsletter" });
  assert.ok("error" in parseGuestAccessBody({ asset_ids: [], level: "viewer" }));
  assert.ok("error" in parseGuestAccessBody({ asset_ids: ["nope"], level: "viewer" }));
  assert.ok("error" in parseGuestAccessBody({ asset_ids: [A], level: "admin" }));
  assert.ok("error" in parseGuestAccessBody({ asset_ids: [A], level: "viewer", message: "x".repeat(1001) }));
  const many = Array.from({ length: GUEST_ACCESS_MAX_FILES + 1 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
  assert.ok("error" in parseGuestAccessBody({ asset_ids: many, level: "viewer" }));
  assert.ok("input" in parseGuestAccessBody({ asset_ids: [A], level: "viewer", message: "   " }));
});

test("plan: only approved or restricted files, never twice, never what the guest already has", () => {
  const plan = planGuestAccess(
    [
      { id: A, status: "approved", purged: false, shared: null, pending: false },
      { id: B, status: "approved", purged: false, shared: null, pending: true },
      { id: C, status: "approved", purged: false, shared: "full", pending: false },
      { id: D, status: "pending", purged: false, shared: null, pending: false },
      { id: E, status: null, purged: false, shared: null, pending: false },
    ],
    "viewer",
  );
  assert.deepEqual(plan.ask, [A]);
  assert.deepEqual(plan.skipped, [
    { id: B, reason: SKIP_REASONS.pending },
    { id: C, reason: SKIP_REASONS.shared },
    { id: D, reason: SKIP_REASONS.unavailable },
    { id: E, reason: SKIP_REASONS.missing },
  ]);
  // A Viewer share does not cover downloads: asking for Full is allowed. Restricted files can be asked about.
  const upgrade = planGuestAccess(
    [
      { id: A, status: "approved", purged: false, shared: "viewer", pending: false },
      { id: B, status: "restricted", purged: false, shared: null, pending: false },
      { id: C, status: "approved", purged: true, shared: null, pending: false },
    ],
    "full",
  );
  assert.deepEqual(upgrade.ask, [A, B]);
  assert.deepEqual(upgrade.skipped, [{ id: C, reason: SKIP_REASONS.unavailable }]);
});

test("levels: the stronger one wins, and full covers viewer", () => {
  assert.equal(strongerLevel(null, "viewer"), "viewer");
  assert.equal(strongerLevel("full", "viewer"), "full");
  assert.equal(strongerLevel("viewer", "full"), "full");
  assert.equal(strongerLevel(null, null), null);
  assert.ok(levelCovers("full", "viewer"));
  assert.ok(levelCovers("viewer", "viewer"));
  assert.ok(!levelCovers("viewer", "full"));
  assert.ok(!levelCovers(null, "viewer"));
});

test("status follows the files: new, in progress, then fulfilled or declined", () => {
  assert.equal(guestAccessStatus(["pending", "pending"]), "new");
  assert.equal(guestAccessStatus(["approved", "pending"]), "in_progress");
  assert.equal(guestAccessStatus(["approved", "denied"]), "fulfilled");
  assert.equal(guestAccessStatus(["denied", "denied"]), "declined");
});

test("decisions: per file or all at once, only for files still waiting", () => {
  const all = parseGuestDecisionBody({ all: "approve", reason: " ok " });
  assert.ok("input" in all);
  assert.equal(all.reason, "ok");
  assert.deepEqual(decisionsFor(all.input, [A, B]), [
    { assetId: A, decision: "approve" },
    { assetId: B, decision: "approve" },
  ]);
  const some = parseGuestDecisionBody({ decisions: [{ asset_id: A, decision: "deny" }, { asset_id: C, decision: "approve" }] });
  assert.ok("input" in some);
  // C is not waiting (already answered, or not in the request): left alone.
  assert.deepEqual(decisionsFor(some.input, [A, B]), [{ assetId: A, decision: "deny" }]);
  assert.ok("error" in parseGuestDecisionBody({ decisions: [{ asset_id: A, decision: "maybe" }] }));
  assert.ok("error" in parseGuestDecisionBody({}));
});

test("words: titles, the guest's answer, and the watermark note for approvers", () => {
  assert.equal(guestAccessTitle(1, "harbor.jpg"), "Access to harbor.jpg");
  assert.equal(guestAccessTitle(3, "harbor.jpg"), "Access to 3 files");
  assert.equal(guestAccessAnswerTitle({ approved: 1, denied: 0 }), "Your access request was approved");
  assert.equal(guestAccessAnswerTitle({ approved: 0, denied: 2 }), "Your access request for 2 files was declined");
  assert.equal(guestAccessAnswerTitle({ approved: 2, denied: 1 }), "Your access request: 2 approved, 1 declined");
  assert.match(staysWatermarkedNote({ status: "restricted", expired: false }) ?? "", /stays watermarked/);
  assert.match(staysWatermarkedNote({ status: "restricted", expired: true }) ?? "", /Expired/);
  assert.equal(staysWatermarkedNote({ status: "approved", expired: false }), null);
});

test("Only files I can fully use: clean and downloadable for this person", () => {
  const guest = { role: "guest", guestFiles: [{ assetId: A, level: "full" as const }, { assetId: B, level: "viewer" as const }] };
  assert.ok(fullyUsable(guest, { id: A, status: "approved" }));
  assert.ok(!fullyUsable(guest, { id: B, status: "approved" }), "viewer share: clean but no downloads");
  assert.ok(!fullyUsable(guest, { id: C, status: "approved" }), "not shared: watermarked");
  assert.ok(!fullyUsable({ ...guest, guestFiles: [{ assetId: A, level: "full" }] }, { id: A, status: "restricted" }));
  assert.ok(fullyUsable({ role: "viewer" }, { id: C, status: "approved" }));
  assert.ok(!fullyUsable({ role: "approver" }, { id: C, status: "restricted" }));
  assert.ok(!fullyUsable({ role: "viewer" }, { id: C, status: "approved", expired_at: "2026-10-01T00:00:00Z" }));
  assert.deepEqual(usableOnlyIds(guest), [A]);
  assert.equal(usableOnlyIds({ role: "viewer" }), null);
  assert.deepEqual(usableOnlyIds({ role: "guest" }), []);
});

test("the filter shows only when something is limited, or when it is on", () => {
  assert.ok(!showUsableFilter({ limited: 0, on: false }));
  assert.ok(!showUsableFilter({ limited: null, on: false }));
  assert.ok(showUsableFilter({ limited: 3, on: false }));
  assert.ok(showUsableFilter({ limited: 0, on: true }));
});
