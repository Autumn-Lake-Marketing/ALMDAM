import assert from "node:assert/strict";
import test from "node:test";
import { applyGuard, planReviewQueueCleanup, previewTable, sortNewestFirst, storageLocations, type QueueFile } from "./review-queue-cleanup";

function file(id: string, createdAt: string, extra: Partial<QueueFile> = {}): QueueFile {
  return {
    id,
    filename: `${id}.jpg`,
    createdAt,
    status: "pending",
    keepRejected: false,
    purgedAt: null,
    uploadedBy: "Pat <pat@autumnhc.net>",
    coreKitName: null,
    versions: 1,
    files: [{ cloudinaryPublicId: `asset-library/x/${id}`, mimeType: "image/jpeg", originalStorage: null, originalPath: null }],
    ...extra,
  };
}

test("keeps the two newest pending files and lists the rest, newest first", () => {
  const plan = planReviewQueueCleanup([
    file("a", "2026-10-01 10:00:00"),
    file("b", "2026-10-03 10:00:00"),
    file("c", "2026-10-02 10:00:00"),
    file("d", "2026-10-04 10:00:00"),
  ]);
  assert.deepEqual(plan.keep.map((item) => item.file.id), ["d", "b"]);
  assert.deepEqual(plan.remove.map((item) => item.file.id), ["c", "a"]);
});

test("ignores files that are not pending or already deleted", () => {
  const plan = planReviewQueueCleanup([
    file("new", "2026-10-09 00:00:00", { status: "approved" }),
    file("gone", "2026-10-08 00:00:00", { purgedAt: "2026-10-08T00:00:00Z" }),
    file("p1", "2026-10-07 00:00:00"),
    file("p2", "2026-10-06 00:00:00"),
    file("p3", "2026-10-05 00:00:00"),
  ]);
  assert.deepEqual(plan.keep.map((item) => item.file.id), ["p1", "p2"]);
  assert.deepEqual(plan.remove.map((item) => item.file.id), ["p3"]);
});

test("two or fewer pending files means nothing is deleted", () => {
  assert.equal(planReviewQueueCleanup([file("a", "2026-10-01"), file("b", "2026-10-02")]).remove.length, 0);
  assert.equal(planReviewQueueCleanup([]).remove.length, 0);
});

test("same upload time is ordered by id so the dry run and the real run agree", () => {
  const order = sortNewestFirst([file("a", "2026-10-01"), file("c", "2026-10-01"), file("b", "2026-10-01")]).map((f) => f.id);
  assert.deepEqual(order, ["c", "b", "a"]);
});

test("every stored copy across versions is counted by store, without keys", () => {
  const plan = planReviewQueueCleanup([
    file("k1", "2026-10-09"),
    file("k2", "2026-10-08"),
    file("big", "2026-10-01", {
      versions: 2,
      files: [
        { cloudinaryPublicId: "asset-library/x/big-v2", mimeType: "image/jpeg", originalStorage: "r2", originalPath: "originals/u/2" },
        { cloudinaryPublicId: "asset-library/x/big-v1", mimeType: "image/jpeg", originalStorage: "r2", originalPath: "originals/u/1" },
        { cloudinaryPublicId: "asset-library/x/big-v2", mimeType: "image/jpeg", originalStorage: "r2", originalPath: "originals/u/2" },
        { cloudinaryPublicId: "storage-only/abc", mimeType: "video/mp4", originalStorage: "supabase", originalPath: "a/b.mp4" },
      ],
    }),
  ]);
  const [item] = plan.remove;
  // Cloudinary copies are never deleted (or named) any more: only the stored originals.
  assert.equal(item.targets, 3);
  assert.deepEqual(item.locations, [
    "Cloudflare R2 (original and every size made from it) ×2",
    "Supabase Storage (original)",
  ]);
  const table = previewTable(plan.remove);
  assert.ok(!table.includes("originals/u/1"));
  assert.ok(table.includes("(2 versions)"));
});

test("Core kit files are listed but skipped with the reason", () => {
  const plan = planReviewQueueCleanup([
    file("k1", "2026-10-09"),
    file("k2", "2026-10-08"),
    file("kit", "2026-10-01", { coreKitName: "Corporate logo" }),
    file("import", "2026-09-01", { uploadedBy: "core-folder-import" }),
  ]);
  assert.match(plan.remove[0].refusal ?? "", /Core kit/);
  assert.match(plan.remove[1].refusal ?? "", /Core folder import/);
  assert.match(previewTable(plan.remove), /Skipped:/);
});

test("--apply needs the dry-run count and refuses when the queue changed", () => {
  const plan = planReviewQueueCleanup([file("a", "2026-10-03"), file("b", "2026-10-02"), file("c", "2026-10-01")]);
  assert.match(applyGuard(plan, null) ?? "", /--expect/);
  assert.match(applyGuard(plan, 4) ?? "", /changed/);
  assert.equal(applyGuard(plan, 1), null);
});

test("storageLocations with nothing stored is empty", () => {
  assert.deepEqual(storageLocations([]), []);
});

test("table cells escape pipes in file names", () => {
  const plan = planReviewQueueCleanup([file("k1", "2026-10-09"), file("k2", "2026-10-08"), file("x", "2026-10-01", { filename: "a|b.jpg" })]);
  assert.ok(previewTable(plan.remove).includes("a\\|b.jpg"));
});
