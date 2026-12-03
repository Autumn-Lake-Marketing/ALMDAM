import assert from "node:assert/strict";
import test from "node:test";
import type { AppRole } from "./auth-rules";
import {
  CORE_IMPORT_MARKER,
  isCoreVariantDownloadable,
  isCoreVariantEligible,
  isCoreVariantVisible,
  type CoreVariantFile,
} from "./core-variant-rules";

test("only approved, unrestricted files can join a Core kit", () => {
  const cases: { file: CoreVariantFile; fresh?: boolean; ok: boolean; name: string }[] = [
    { name: "approved", file: { status: "approved" }, ok: true },
    { name: "approved expired", file: { status: "approved", expired_at: "2026-10-01" }, ok: false },
    { name: "approved ended release", file: { status: "approved", blocked_release: true }, ok: false },
    { name: "pending", file: { status: "pending" }, ok: false },
    { name: "pending fresh upload", file: { status: "pending" }, fresh: true, ok: true },
    { name: "pending core import", file: { status: "pending", uploaded_by: CORE_IMPORT_MARKER }, ok: true },
    { name: "rejected", file: { status: "rejected" }, ok: false },
    { name: "rejected fresh", file: { status: "rejected" }, fresh: true, ok: false },
    { name: "rejected core import", file: { status: "rejected", uploaded_by: CORE_IMPORT_MARKER }, ok: false },
    { name: "restricted", file: { status: "restricted" }, ok: false },
    { name: "restricted fresh", file: { status: "restricted" }, fresh: true, ok: false },
    { name: "archived", file: { status: "archived" }, ok: false },
    { name: "approved core import", file: { status: "approved", uploaded_by: CORE_IMPORT_MARKER }, ok: true },
    { name: "fresh with ended release", file: { status: "pending", blocked_release: true }, fresh: true, ok: false },
  ];
  for (const c of cases) {
    assert.equal(isCoreVariantEligible(c.file, { freshUpload: c.fresh }), c.ok, c.name);
  }
});

test("non-approvers see approved Core variants only", () => {
  const statuses = ["approved", "pending", "rejected", "restricted", "archived"];
  const roles: AppRole[] = ["guest", "viewer", "contributor", "approver", "admin"];
  for (const role of roles) {
    for (const status of statuses) {
      const approver = role === "approver" || role === "admin";
      assert.equal(isCoreVariantVisible(role, { status }), approver || status === "approved", `${role} ${status}`);
    }
  }
  assert.equal(isCoreVariantVisible("viewer", { status: "approved", expired_at: "2026-01-01" }), false);
  assert.equal(isCoreVariantVisible("approver", { status: "approved", expired_at: "2026-01-01" }), true);
});

test("Core downloads skip restricted, archived, and expired files for everyone", () => {
  const table: { role: AppRole; status: string; expired?: boolean; ok: boolean }[] = [
    { role: "viewer", status: "approved", ok: true },
    { role: "viewer", status: "pending", ok: false },
    { role: "viewer", status: "rejected", ok: false },
    { role: "viewer", status: "restricted", ok: false },
    { role: "viewer", status: "archived", ok: false },
    { role: "contributor", status: "pending", ok: false },
    { role: "approver", status: "pending", ok: true },
    { role: "approver", status: "rejected", ok: true },
    { role: "approver", status: "restricted", ok: false },
    { role: "admin", status: "archived", ok: false },
    { role: "admin", status: "approved", expired: true, ok: false },
  ];
  for (const row of table) {
    assert.equal(
      isCoreVariantDownloadable(row.role, { status: row.status, expired_at: row.expired ? "2026-01-01" : null }),
      row.ok,
      `${row.role} ${row.status}`,
    );
  }
});
