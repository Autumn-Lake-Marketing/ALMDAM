import assert from "node:assert/strict";
import test from "node:test";
import {
  BULK_MAX_UNCOMPRESSED_BYTES,
  ZIP_ARCHIVED_REASON,
  ZIP_PURGED_REASON,
  ZIP_ORIGINAL_ONLY_REASON,
  ZIP_RESTRICTED_REASON,
  applyCheckboxToggle,
  inclusiveRange,
  parseBulkIdList,
  parseCloudinaryAttachmentName,
  partitionZipDownload,
  shiftFromChange,
  summarizeBulk,
  zipDownloadFilename,
} from "./bulk";

test("zip name uses the attachment basename plus the delivery extension", () => {
  const url =
    "https://res.cloudinary.com/democloud/image/upload/c_limit,w_1600,f_jpg,q_80/fl_attachment:Norwalk-4x-8-web-large/asset-library/unassigned/e32dc9e1-2155-4992-8ff8-087adddca6a7.jpg";
  assert.equal(parseCloudinaryAttachmentName(url), "Norwalk-4x-8-web-large.jpg");
  assert.equal(
    parseCloudinaryAttachmentName(
      "https://res.cloudinary.com/demo/image/upload/fl_attachment:Lobby-Photo-original.png/folder/lobby.png",
    ),
    "Lobby-Photo-original.png",
  );
});

test("shift-click range is inclusive and order-independent", () => {
  const page = ["a", "b", "c", "d", "e"];
  assert.deepEqual(inclusiveRange(page, "b", "d"), ["b", "c", "d"]);
  assert.deepEqual(inclusiveRange(page, "d", "b"), ["b", "c", "d"]);
  assert.deepEqual(inclusiveRange(page, "c", "c"), ["c"]);
  assert.deepEqual(inclusiveRange(page, "a", "missing"), []);
});

test("shift-click adds the range and keeps the anchor", () => {
  const page = ["a", "b", "c", "d"];
  const first = applyCheckboxToggle(new Set(), page, null, "b", false);
  assert.deepEqual([...first.next], ["b"]);
  assert.equal(first.anchorId, "b");

  const ranged = applyCheckboxToggle(first.next, page, first.anchorId, "d", true);
  assert.deepEqual([...ranged.next], ["b", "c", "d"]);
  assert.equal(ranged.anchorId, "b");

  const toggled = applyCheckboxToggle(ranged.next, page, ranged.anchorId, "b", false);
  assert.equal(toggled.next.has("b"), false);
  assert.equal(toggled.next.has("c"), true);
  assert.equal(toggled.anchorId, "b");
});

test("bulk result summary counts successes and failures", () => {
  const summary = summarizeBulk({
    ok: ["1", "2"],
    failed: [{ id: "3", reason: "Privacy checklist incomplete: Link an active photo release." }],
  });
  assert.deepEqual(summary, { succeeded: 2, failed: 1 });
});

test("id list rejects empty and more than 50 unique ids", () => {
  assert.equal(parseBulkIdList([]).ok, false);
  assert.equal(parseBulkIdList(["a", "a"]).ok, true);
  if (parseBulkIdList(["a", "a"]).ok) {
    assert.deepEqual(parseBulkIdList(["a", "a"]), { ok: true, ids: ["a"] });
  }
  const tooMany = Array.from({ length: 51 }, (_, i) => `id-${i}`);
  const parsed = parseBulkIdList(tooMany);
  assert.equal(parsed.ok, false);
});

test("zip eligibility skips restricted and archived, and rejects SVG or PDF off Original", () => {
  const partitioned = partitionZipDownload({
    requestedIds: ["restricted", "archived", "svg", "pdf", "photo", "missing"],
    assets: [
      { id: "restricted", status: "restricted", mime: "image/jpeg", bytes: 100 },
      { id: "archived", status: "archived", mime: "image/jpeg", bytes: 100 },
      { id: "svg", status: "approved", mime: "image/svg+xml", bytes: 100 },
      { id: "pdf", status: "approved", mime: "application/pdf", bytes: 100 },
      { id: "photo", status: "approved", mime: "image/jpeg", bytes: 100 },
    ],
    presetFormat: "jpg",
    allowPending: false,
  });
  assert.equal(partitioned.refuse, null);
  assert.deepEqual(partitioned.include.map((file) => file.id), ["photo"]);
  assert.equal(partitioned.failed.find((row) => row.id === "restricted")?.reason, ZIP_RESTRICTED_REASON);
  assert.equal(partitioned.failed.find((row) => row.id === "archived")?.reason, ZIP_ARCHIVED_REASON);
  assert.equal(partitioned.failed.find((row) => row.id === "svg")?.reason, ZIP_ORIGINAL_ONLY_REASON);
  assert.equal(partitioned.failed.find((row) => row.id === "pdf")?.reason, ZIP_ORIGINAL_ONLY_REASON);
  assert.equal(partitioned.failed.find((row) => row.id === "missing")?.reason, "Not found");
});

test("original preset keeps SVG and PDF", () => {
  const partitioned = partitionZipDownload({
    requestedIds: ["svg", "pdf"],
    assets: [
      { id: "svg", status: "approved", mime: "image/svg+xml", bytes: 10 },
      { id: "pdf", status: "approved", mime: "application/pdf", bytes: 10 },
    ],
    presetFormat: "original",
    allowPending: false,
  });
  assert.deepEqual(
    partitioned.include.map((file) => file.id),
    ["svg", "pdf"],
  );
  assert.deepEqual(partitioned.failed, []);
});

test("zip refuses before start when the estimate exceeds about 500 MB", () => {
  const partitioned = partitionZipDownload({
    requestedIds: ["big", "restricted"],
    assets: [
      { id: "big", status: "approved", mime: "image/jpeg", bytes: BULK_MAX_UNCOMPRESSED_BYTES + 1 },
      { id: "restricted", status: "restricted", mime: "image/jpeg", bytes: 10 },
    ],
    presetFormat: "original",
    allowPending: true,
  });
  assert.equal(partitioned.include.length, 0);
  assert.match(partitioned.refuse ?? "", /500 MB/);
  assert.equal(partitioned.failed[0]?.id, "restricted");
});

test("a deleted rejected file is left out of a zip", () => {
  const partitioned = partitionZipDownload({
    requestedIds: ["gone", "ok"],
    assets: [
      { id: "gone", status: "rejected", mime: "image/jpeg", bytes: 10, purged: true },
      { id: "ok", status: "approved", mime: "image/jpeg", bytes: 10 },
    ],
    presetFormat: "original",
    allowPending: true,
  });
  assert.deepEqual(partitioned.include.map((file) => file.id), ["ok"]);
  assert.equal(partitioned.failed[0]?.reason, ZIP_PURGED_REASON);
});

test("viewers do not download pending files", () => {
  const hidden = partitionZipDownload({
    requestedIds: ["p"],
    assets: [{ id: "p", status: "pending", mime: "image/jpeg", bytes: 10 }],
    presetFormat: "original",
    allowPending: false,
  });
  assert.deepEqual(hidden.include, []);
  assert.equal(hidden.failed[0]?.reason, "Not found");

  const visible = partitionZipDownload({
    requestedIds: ["p"],
    assets: [{ id: "p", status: "pending", mime: "image/jpeg", bytes: 10 }],
    presetFormat: "original",
    allowPending: true,
  });
  assert.deepEqual(visible.include.map((file) => file.id), ["p"]);
});

test("zip download filename uses the UTC date", () => {
  assert.equal(zipDownloadFilename(new Date("2026-10-05T23:30:00.000Z")), "almdam-download-2026-10-05.zip");
});

test("shiftFromChange reads the click behind a checkbox change", () => {
  const cases: [unknown, boolean][] = [
    [{ shiftKey: true }, true],
    [{ shiftKey: false }, false],
    [{}, false],
    [null, false],
    [undefined, false],
    [{ shiftKey: "yes" }, false],
  ];
  for (const [nativeEvent, want] of cases) assert.equal(shiftFromChange({ nativeEvent }), want);
});

test("partitionZipDownload lists big stored originals separately", () => {
  const MB = 1024 * 1024;
  const assets = [
    { id: "small", status: "approved", mime: "image/jpeg", bytes: 5 * MB },
    { id: "big-stored", status: "approved", mime: "video/mp4", bytes: 900 * MB, stored: true },
    { id: "big-restricted", status: "restricted", mime: "video/mp4", bytes: 900 * MB, stored: true },
    { id: "mid-stored", status: "approved", mime: "image/tiff", bytes: 150 * MB, stored: true },
  ];
  const cases: { preset: string; include: string[]; separate: string[]; refuse: boolean }[] = [
    { preset: "original", include: ["small", "mid-stored"], separate: ["big-stored"], refuse: false },
    // Other presets are Cloudinary sizes: nothing is separated, and the size cap applies as before.
    { preset: "jpg", include: [], separate: [], refuse: true },
  ];
  for (const c of cases) {
    const out = partitionZipDownload({
      requestedIds: assets.map((a) => a.id),
      assets,
      presetFormat: c.preset,
      allowPending: false,
      separateOver: 200 * MB,
    });
    assert.deepEqual(out.include.map((i) => i.id), c.include, c.preset);
    assert.deepEqual(out.separate.map((i) => i.id), c.separate, c.preset);
    assert.equal(Boolean(out.refuse), c.refuse, c.preset);
    assert.ok(out.failed.some((f) => f.id === "big-restricted"));
  }
});
