import assert from "node:assert/strict";
import test from "node:test";
import {
  UNDO_WINDOW_MS,
  archiveBefore,
  minRoleForUndo,
  sameInstant,
  tagNames,
  undoAccess,
  undoLockKey,
} from "./bulk-undo";

const NOW = new Date("2026-10-06T12:00:00.000Z");

test("undo access allows the actor and an admin inside 15 minutes, once", () => {
  const base = {
    actorEmail: "Ada@AutumnHC.net",
    requesterEmail: "ada@autumnhc.net",
    requesterIsAdmin: false,
    occurredAt: new Date(NOW.getTime() - 60_000),
    now: NOW,
    alreadyUndone: false,
  };
  assert.deepEqual(undoAccess(base), { ok: true });
  assert.equal(undoAccess({ ...base, requesterEmail: "other@autumnhc.net" }).ok, false);
  assert.equal(
    undoAccess({ ...base, requesterEmail: "other@autumnhc.net", requesterIsAdmin: true }).ok,
    true,
  );
  assert.equal(undoAccess({ ...base, alreadyUndone: true }).ok, false);
  assert.equal(undoAccess({ ...base, occurredAt: new Date(NOW.getTime() - UNDO_WINDOW_MS - 1) }).ok, false);
  assert.equal(undoAccess({ ...base, occurredAt: new Date(NOW.getTime() - UNDO_WINDOW_MS) }).ok, true);
});

test("archive and tag undo are approver-only; collection undo is contributor", () => {
  assert.equal(minRoleForUndo("bulk.archive"), "approver");
  assert.equal(minRoleForUndo("bulk.add_tags"), "approver");
  assert.equal(minRoleForUndo("bulk.remove_tags"), "approver");
  assert.equal(minRoleForUndo("bulk.add_to_collection"), "contributor");
});

test("tag undo reads only the tags the batch recorded", () => {
  assert.deepEqual(tagNames({ tags: ["test-undo", " ", "Fall"] }), ["test-undo", "Fall"]);
  assert.deepEqual(tagNames({ tags: [] }), []);
  assert.deepEqual(tagNames(null), []);
});

test("archive before requires status and updated_at", () => {
  assert.equal(archiveBefore({ status: "approved" }), null);
  const prior = archiveBefore({
    status: "approved",
    approved_by: "ada@autumnhc.net",
    updated_at: "2026-10-06T11:00:00.000Z",
    restriction_reason: null,
  });
  assert.equal(prior?.status, "approved");
  assert.equal(prior?.approved_by, "ada@autumnhc.net");
  assert.equal(sameInstant(prior?.updated_at, "2026-10-06T11:00:00.000Z"), true);
  assert.equal(sameInstant(prior?.updated_at, "2026-10-06T11:00:01.000Z"), false);
  assert.equal(sameInstant(new Date("2026-10-06T11:00:00.000Z"), "2026-10-06T11:00:00.000Z"), true);
});

test("undoLockKey is stable per batch", () => {
  const cases: { id: string; key: string }[] = [
    { id: "11111111-1111-1111-1111-111111111111", key: "bulk_undo:11111111-1111-1111-1111-111111111111" },
    { id: " AAAAAAAA-1111-1111-1111-111111111111 ", key: "bulk_undo:aaaaaaaa-1111-1111-1111-111111111111" },
  ];
  for (const c of cases) assert.equal(undoLockKey(c.id), c.key);
});
