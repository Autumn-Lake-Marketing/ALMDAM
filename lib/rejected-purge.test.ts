import assert from "node:assert/strict";
import test from "node:test";
import { versionStatusAfterUpload } from "./version-status";
import {
  REJECTED_PURGE_AFTER_DAYS,
  collectPurgeTargets,
  daysUntilRejectedDelete,
  isRejectedPurgeDue,
  rejectedDeleteLabel,
  senderRetentionNote,
  type RejectedPurgeCandidate,
} from "./rejected-purge";

const NOW = new Date("2026-10-13T12:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;

function ago(days: number, extraMs = 0): string {
  return new Date(NOW.getTime() - days * DAY - extraMs).toISOString();
}

function candidate(partial: Partial<RejectedPurgeCandidate> = {}): RejectedPurgeCandidate {
  return {
    status: "rejected",
    rejectedAt: ago(REJECTED_PURGE_AFTER_DAYS),
    keepRejected: false,
    purgedAt: null,
    ...partial,
  };
}

test("a rejected file is due at 30 days and not a moment sooner", () => {
  assert.equal(isRejectedPurgeDue(candidate({ rejectedAt: ago(30) }), NOW), true);
  assert.equal(isRejectedPurgeDue(candidate({ rejectedAt: ago(31) }), NOW), true);
  assert.equal(isRejectedPurgeDue(candidate({ rejectedAt: ago(30, 1) }), NOW), true);
  assert.equal(isRejectedPurgeDue(candidate({ rejectedAt: ago(30, -1) }), NOW), false);
  assert.equal(isRejectedPurgeDue(candidate({ rejectedAt: ago(29) }), NOW), false);
  assert.equal(daysUntilRejectedDelete(ago(29), NOW), 1);
  assert.equal(daysUntilRejectedDelete(ago(30), NOW), 0);
  assert.equal(daysUntilRejectedDelete(ago(0), NOW), 30);
});

test("keep, an existing purge, and a missing reject time are not selected", () => {
  assert.equal(isRejectedPurgeDue(candidate({ keepRejected: true }), NOW), false);
  assert.equal(isRejectedPurgeDue(candidate({ purgedAt: NOW.toISOString() }), NOW), false);
  assert.equal(isRejectedPurgeDue(candidate({ rejectedAt: null }), NOW), false);
  assert.equal(isRejectedPurgeDue(candidate({ rejectedAt: "not-a-date" }), NOW), false);
  assert.equal(daysUntilRejectedDelete(null, NOW), null);
});

test("only rejected files are selected", () => {
  for (const status of ["pending", "approved", "restricted", "archived", ""]) {
    assert.equal(isRejectedPurgeDue(candidate({ status, rejectedAt: ago(90) }), NOW), false, status);
  }
});

test("resubmitting clears the rejected status, which stops the clock", () => {
  const next = versionStatusAfterUpload("rejected", null);
  assert.equal(next.status, "pending");
  assert.equal(next.resubmitted, true);
  assert.equal(
    isRejectedPurgeDue(candidate({ status: next.status, rejectedAt: ago(90) }), NOW),
    false,
  );
});

test("countdown and sender date use the fixed 30 days", () => {
  assert.equal(rejectedDeleteLabel(30), "Deletes in 30 days");
  assert.equal(rejectedDeleteLabel(1), "Deletes in 1 day");
  assert.equal(rejectedDeleteLabel(0), "Deletes today");
  assert.equal(
    senderRetentionNote({
      enabled: true,
      status: "rejected",
      rejectedAt: "2026-10-01T15:00:00.000Z",
      purgedAt: null,
    }),
    "Resubmit by October 31, 2026",
  );
  assert.equal(
    senderRetentionNote({
      enabled: false,
      status: "rejected",
      rejectedAt: ago(1),
      purgedAt: null,
    }),
    null,
  );
  assert.equal(
    senderRetentionNote({
      enabled: true,
      status: "rejected",
      rejectedAt: ago(40),
      purgedAt: NOW.toISOString(),
    }),
    "File deleted (rejected)",
  );
  assert.equal(
    senderRetentionNote({ enabled: true, status: "pending", rejectedAt: ago(40), purgedAt: null }),
    null,
  );
});

test("purge targets cover every version's original and never name Cloudinary", () => {
  const collected = collectPurgeTargets([
    {
      cloudinaryPublicId: "asset-library/unassigned/current",
      mimeType: "image/jpeg",
      originalStorage: "r2",
      originalPath: "originals/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    },
    {
      cloudinaryPublicId: "asset-library/unassigned/current",
      mimeType: "image/jpeg",
      originalStorage: "r2",
      originalPath: "originals/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    },
    {
      cloudinaryPublicId: "asset-library/unassigned/older",
      mimeType: "video/mp4",
      originalStorage: null,
      originalPath: "originals/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/cccccccc-cccc-cccc-cccc-cccccccccccc",
    },
    {
      cloudinaryPublicId: "storage-only/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa",
      mimeType: "application/pdf",
      originalStorage: "supabase",
      originalPath: "originals/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/dddddddd-dddd-dddd-dddd-dddddddddddd",
    },
  ]);
  assert.equal(collected.ok, true);
  if (!collected.ok) return;
  assert.deepEqual(collected.targets, [
    {
      kind: "r2",
      key: "originals/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    },
    {
      kind: "supabase",
      path: "originals/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/cccccccc-cccc-cccc-cccc-cccccccccccc",
    },
    {
      kind: "supabase",
      path: "originals/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/dddddddd-dddd-dddd-dddd-dddddddddddd",
    },
  ]);
});

test("an unknown original store blocks the purge", () => {
  const collected = collectPurgeTargets([
    {
      cloudinaryPublicId: "storage-only/id",
      mimeType: "image/png",
      originalStorage: "elsewhere",
      originalPath: "originals/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa/bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb",
    },
  ]);
  assert.equal(collected.ok, false);
});

test("a storage-only file with no original has nothing left to delete", () => {
  const collected = collectPurgeTargets([
    {
      cloudinaryPublicId: "storage-only/id",
      mimeType: "application/pdf",
      originalStorage: null,
      originalPath: null,
    },
  ]);
  assert.deepEqual(collected, { ok: true, targets: [] });
});

test("purge targets: a dual-written file and an R2-only (r2/) file both delete only their R2 original (no Cloudinary call)", () => {
  const dual = collectPurgeTargets([
    {
      cloudinaryPublicId: "asset-library/unassigned/eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
      mimeType: "image/png",
      originalStorage: "r2",
      originalPath: "originals/eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee/ffffffff-ffff-ffff-ffff-ffffffffffff",
    },
  ]);
  assert.equal(dual.ok, true);
  if (!dual.ok) return;
  assert.deepEqual(
    dual.targets.map((t) => t.kind),
    ["r2"],
  );
  const engineOnly = collectPurgeTargets([
    {
      cloudinaryPublicId: "r2/eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee",
      mimeType: "image/png",
      originalStorage: "r2",
      originalPath: "originals/eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee/ffffffff-ffff-ffff-ffff-ffffffffffff",
    },
  ]);
  assert.equal(engineOnly.ok, true);
  if (!engineOnly.ok) return;
  assert.deepEqual(engineOnly.targets, [
    { kind: "r2", key: "originals/eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee/ffffffff-ffff-ffff-ffff-ffffffffffff" },
  ]);
});
