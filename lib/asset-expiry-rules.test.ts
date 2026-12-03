import assert from "node:assert/strict";
import test from "node:test";
import {
  ASSET_EXPIRED_REASON,
  EXPIRED_MODULE_OFF_MESSAGE,
  EXPIRED_NEEDS_ADMIN_MESSAGE,
  approveExpiryBlock,
  canBypassAssetExpiry,
  daysUntilExpiry,
  expiresAtFromDate,
  expiryCountdownLabel,
  expiryOutcome,
  extendExpiryIso,
  keepsOtherRestriction,
  parseExpiryBypassRole,
  staffCanShareExpired,
  staffDownloadAllowed,
} from "./asset-expiry-rules";

const NOW = new Date("2026-10-06T15:00:00.000Z");

test("bypass role defaults to approver and is inclusive", () => {
  assert.equal(parseExpiryBypassRole(undefined), "approver");
  assert.equal(parseExpiryBypassRole("nope"), "approver");
  assert.equal(parseExpiryBypassRole("admin"), "admin");
  assert.equal(canBypassAssetExpiry("admin", "approver"), true);
  assert.equal(canBypassAssetExpiry("approver", "approver"), true);
  assert.equal(canBypassAssetExpiry("contributor", "approver"), false);
  assert.equal(canBypassAssetExpiry("viewer", "approver"), false);
  assert.equal(canBypassAssetExpiry("contributor", "viewer"), true);
  assert.equal(canBypassAssetExpiry("approver", "admin"), false);
});

test("a date becomes the start of that UTC day", () => {
  assert.equal(expiresAtFromDate("2026-10-05"), "2026-10-05T00:00:00.000Z");
  assert.equal(expiresAtFromDate("2026-02-31"), null);
  assert.equal(expiresAtFromDate(""), null);
  assert.equal(expiresAtFromDate("not-a-date"), null);
});

test("countdown is only inside 14 days", () => {
  assert.equal(daysUntilExpiry("2026-10-16T00:00:00.000Z", NOW), 10);
  assert.equal(expiryCountdownLabel("2026-10-16T00:00:00.000Z", NOW), "Expires in 10 d");
  assert.equal(expiryCountdownLabel("2026-10-06T00:00:00.000Z", NOW), "Expires today");
  assert.equal(expiryCountdownLabel("2026-10-21T00:00:00.000Z", NOW), null);
  assert.equal(expiryCountdownLabel("2026-10-05T00:00:00.000Z", NOW), null);
});

test("expired downloads follow the bypass role", () => {
  const expired = {
    status: "restricted",
    restrictionReason: ASSET_EXPIRED_REASON,
    expiryEnabled: true,
  };
  assert.equal(staffDownloadAllowed({ ...expired, role: "viewer", bypassRole: "approver" }), false);
  assert.equal(staffDownloadAllowed({ ...expired, role: "contributor", bypassRole: "approver" }), false);
  assert.equal(staffDownloadAllowed({ ...expired, role: "approver", bypassRole: "approver" }), true);
  assert.equal(staffDownloadAllowed({ ...expired, role: "admin", bypassRole: "approver" }), true);
  assert.equal(staffDownloadAllowed({ ...expired, role: "approver", bypassRole: "admin" }), false);
  assert.equal(
    staffDownloadAllowed({
      status: "restricted",
      restrictionReason: "manual",
      role: "admin",
      bypassRole: "approver",
      expiryEnabled: true,
    }),
    false,
  );
  assert.equal(
    staffDownloadAllowed({
      status: "archived",
      restrictionReason: null,
      role: "admin",
      bypassRole: "viewer",
      expiryEnabled: true,
    }),
    false,
  );
  assert.equal(staffDownloadAllowed({ ...expired, role: "admin", bypassRole: "approver", expiryEnabled: false }), false);
  assert.equal(
    staffDownloadAllowed({
      status: "approved",
      restrictionReason: null,
      role: "viewer",
      bypassRole: "approver",
      expiryEnabled: true,
    }),
    true,
  );
});

test("sharing an expired asset is the same role gate, and archive stays closed", () => {
  assert.equal(
    staffCanShareExpired({
      status: "restricted",
      restrictionReason: ASSET_EXPIRED_REASON,
      role: "approver",
      bypassRole: "approver",
      expiryEnabled: true,
    }),
    true,
  );
  assert.equal(
    staffCanShareExpired({
      status: "restricted",
      restrictionReason: ASSET_EXPIRED_REASON,
      role: "viewer",
      bypassRole: "approver",
      expiryEnabled: true,
    }),
    false,
  );
  assert.equal(
    staffCanShareExpired({
      status: "archived",
      expiredAt: "2026-10-05T00:00:00.000Z",
      role: "admin",
      bypassRole: "viewer",
      expiryEnabled: true,
    }),
    false,
  );
  assert.equal(
    staffCanShareExpired({
      status: "approved",
      role: "viewer",
      bypassRole: "approver",
      expiryEnabled: true,
    }),
    true,
  );
});

test("extend lands on a future UTC day", () => {
  assert.equal(extendExpiryIso("2026-10-05T00:00:00.000Z", 30, NOW), "2026-11-05T00:00:00.000Z");
  assert.equal(extendExpiryIso("2026-12-01T00:00:00.000Z", 30, NOW), "2026-12-31T00:00:00.000Z");
});

test("expiry keeps a restriction that was set for another reason", () => {
  const cases: [string, string | null, string, { status: string; restrictionReason: string | null; keep: boolean }][] = [
    ["approved", null, "restrict", { status: "restricted", restrictionReason: ASSET_EXPIRED_REASON, keep: false }],
    ["approved", null, "archive", { status: "archived", restrictionReason: null, keep: false }],
    ["pending", null, "restrict", { status: "restricted", restrictionReason: ASSET_EXPIRED_REASON, keep: false }],
    ["restricted", "release_revoked", "restrict", { status: "restricted", restrictionReason: "release_revoked", keep: true }],
    ["restricted", "release_revoked", "archive", { status: "restricted", restrictionReason: "release_revoked", keep: true }],
    ["restricted", "release_expired", "restrict", { status: "restricted", restrictionReason: "release_expired", keep: true }],
    ["restricted", "manual", "archive", { status: "restricted", restrictionReason: "manual", keep: true }],
    ["restricted", null, "restrict", { status: "restricted", restrictionReason: null, keep: true }],
    ["restricted", ASSET_EXPIRED_REASON, "restrict", { status: "restricted", restrictionReason: ASSET_EXPIRED_REASON, keep: false }],
  ];
  for (const [status, restrictionReason, expiryAction, want] of cases) {
    const got = expiryOutcome({ status, restrictionReason, expiryAction });
    assert.deepEqual(
      got,
      { status: want.status, restrictionReason: want.restrictionReason, keepRestriction: want.keep },
      `${status}/${restrictionReason}/${expiryAction}`,
    );
    assert.equal(keepsOtherRestriction({ status, restrictionReason }), want.keep);
  }
});

test("approving or lifting an expired file needs an admin", () => {
  type ExpiryState = Parameters<typeof approveExpiryBlock>[1];
  const expired: ExpiryState = { expiredAt: "2026-10-01T06:15:00.000Z", restrictionReason: "manual" };
  const byReason: ExpiryState = { expiredAt: null, restrictionReason: ASSET_EXPIRED_REASON };
  const fresh: ExpiryState = { expiredAt: null, restrictionReason: null };
  const cases: [Parameters<typeof approveExpiryBlock>[0], ExpiryState, boolean, string | null][] = [
    ["approver", fresh, true, null],
    ["admin", fresh, false, null],
    ["approver", expired, true, EXPIRED_NEEDS_ADMIN_MESSAGE],
    ["contributor", expired, true, EXPIRED_NEEDS_ADMIN_MESSAGE],
    [undefined, expired, true, EXPIRED_NEEDS_ADMIN_MESSAGE],
    ["approver", byReason, true, EXPIRED_NEEDS_ADMIN_MESSAGE],
    ["admin", expired, true, null],
    ["admin", byReason, true, null],
    ["admin", expired, false, EXPIRED_MODULE_OFF_MESSAGE],
    ["approver", expired, false, EXPIRED_NEEDS_ADMIN_MESSAGE],
  ];
  for (const [role, asset, enabled, want] of cases) {
    assert.equal(approveExpiryBlock(role, asset, enabled), want, `${role}/${JSON.stringify(asset)}/${enabled}`);
  }
  assert.equal(EXPIRED_NEEDS_ADMIN_MESSAGE, "This file has expired. An admin needs to extend it first.");
});
