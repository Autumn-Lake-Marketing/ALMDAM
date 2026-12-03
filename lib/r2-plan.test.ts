import assert from "node:assert/strict";
import { test } from "node:test";
import {
  MAX_ORIGINAL_BYTES,
  SUPABASE_ORIGINAL_MAX_BYTES,
  fileTooBigMessage,
  formatBytesShort,
  maxOriginalBytes,
  uploadSizeHelp,
} from "./originals-config";
import {
  attachmentDisposition,
  backoffMs,
  checkUploadSize,
  completionParts,
  isR2Key,
  isUploadId,
  jobPartsThisRun,
  jobPercent,
  jobStalled,
  mergeResume,
  originalStorageOf,
  parseCompletionParts,
  parsePartNumbers,
  partSizeFor,
  planParts,
  r2KeySlot,
  r2ObjectKey,
  splitZipBySize,
  uuidFromHex,
  zipReadmeText,
} from "./r2-plan";

const MB = 1024 * 1024;
const GB = 1024 * MB;
const SLOT = "11111111-2222-4333-8444-555555555555";
const RAND = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

test("keys are opaque and parse back to the slot", () => {
  const key = r2ObjectKey(SLOT, RAND);
  assert.equal(key, `originals/${SLOT}/${RAND}`);
  assert.equal(r2KeySlot(key), SLOT);
  assert.equal(isR2Key(key), true);
  for (const bad of [
    "",
    null,
    `originals/${SLOT}/photo.jpg`,
    `originals/${SLOT}/${RAND}/x`,
    `../originals/${SLOT}/${RAND}`,
    `originals/${SLOT}`,
  ]) {
    assert.equal(r2KeySlot(bad), null, String(bad));
  }
  assert.throws(() => r2ObjectKey("not-a-uuid", RAND));
});

test("storage kind: r2 only when stated; a bare path is Supabase", () => {
  const cases: [unknown, unknown, string | null][] = [
    ["r2", "originals/a/b", "r2"],
    ["supabase", "originals/a/b", "supabase"],
    [null, "originals/a/b", "supabase"],
    ["r2", null, null],
    [null, "", null],
  ];
  for (const [storage, path, want] of cases) assert.equal(originalStorageOf(storage, path), want);
});

test("upload ids", () => {
  assert.equal(isUploadId("abc-123_~"), true);
  assert.equal(isUploadId(""), false);
  assert.equal(isUploadId("has space"), false);
  assert.equal(isUploadId("x".repeat(1025)), false);
});

test("part size uses 8 MB for files under 256 MB, then 32 MB, and grows only past 10,000 parts", () => {
  const cases: [number, number][] = [
    [0, 8 * MB],
    [1, 8 * MB],
    [100 * MB, 8 * MB],
    [256 * MB, 8 * MB],
    [257 * MB, 32 * MB],
    [100 * GB, 32 * MB],
    [400 * GB, 41 * MB],
  ];
  for (const [size, want] of cases) assert.equal(partSizeFor(size), want, `size ${size}`);
  assert.equal(partSizeFor(1, 1), 5 * MB);
  assert.equal(partSizeFor(1, 999 * MB), 64 * MB);
});

test("planParts covers every byte once", () => {
  const cases: [number, number, number][] = [
    [0, 32 * MB, 1],
    [1, 32 * MB, 1],
    [32 * MB, 32 * MB, 1],
    [32 * MB + 1, 32 * MB, 2],
    [100 * GB, 32 * MB, 3200],
  ];
  for (const [size, partSize, count] of cases) {
    const parts = planParts(size, partSize);
    assert.equal(parts.length, count, `size ${size}`);
    assert.equal(parts.reduce((sum, p) => sum + p.size, 0), size);
    parts.forEach((p, i) => {
      assert.equal(p.partNumber, i + 1);
      if (i > 0) assert.equal(p.start, parts[i - 1].end);
    });
  }
  assert.throws(() => planParts(-1, 10));
  assert.throws(() => planParts(1.5, 10));
  assert.throws(() => planParts(10_001, 1));
});

test("mergeResume keeps parts with the right size and resends the rest", () => {
  const plan = planParts(70, 32);
  const { done, todo } = mergeResume(plan, [
    { partNumber: 1, etag: '"a"', size: 32 },
    { partNumber: 2, etag: '"b"', size: 10 },
    { partNumber: 9, etag: '"z"', size: 32 },
  ]);
  assert.deepEqual(done, [{ partNumber: 1, etag: '"a"', size: 32 }]);
  assert.deepEqual(
    todo.map((p) => p.partNumber),
    [2, 3],
  );
  const none = mergeResume(plan, []);
  assert.equal(none.done.length, 0);
  assert.equal(none.todo.length, 3);
});

test("completionParts needs every planned part", () => {
  const plan = planParts(70, 32);
  assert.equal(completionParts(plan, [{ partNumber: 1, etag: "a" }]), null);
  assert.deepEqual(
    completionParts(plan, [
      { partNumber: 3, etag: "c" },
      { partNumber: 1, etag: "a" },
      { partNumber: 2, etag: "b" },
    ]),
    [
      { PartNumber: 1, ETag: "a" },
      { PartNumber: 2, ETag: "b" },
      { PartNumber: 3, ETag: "c" },
    ],
  );
});

test("parseCompletionParts", () => {
  const cases: [unknown, number | null][] = [
    [[{ part_number: 2, etag: '"b"' }, { part_number: 1, etag: '"a"' }], 2],
    [[{ part_number: 1, etag: "" }], null],
    [[{ part_number: 2, etag: "x" }], null],
    [[{ part_number: 1, etag: "x" }, { part_number: 1, etag: "y" }], null],
    [[], null],
    ["nope", null],
    [[{ part_number: 1, etag: "has space" }], null],
  ];
  for (const [raw, want] of cases) {
    const parsed = parseCompletionParts(raw);
    assert.equal(parsed === null ? null : parsed.length, want, JSON.stringify(raw));
  }
});

test("parsePartNumbers", () => {
  assert.deepEqual(parsePartNumbers([3, 1, 3, "2"], 10), [1, 2, 3]);
  assert.equal(parsePartNumbers([0], 10), null);
  assert.equal(parsePartNumbers([10_001], 10), null);
  assert.equal(parsePartNumbers([1, 2, 3], 2), null);
  assert.equal(parsePartNumbers([], 2), null);
});

test("size checks and caps", () => {
  const cases: [unknown, number, string][] = [
    [0, 10, "ok"],
    [10, 10, "ok"],
    [11, 10, "too_big"],
    [-1, 10, "invalid"],
    [1.5, 10, "invalid"],
    ["x", 10, "invalid"],
  ];
  for (const [size, cap, want] of cases) {
    const result = checkUploadSize(size, cap);
    assert.equal(result.ok ? "ok" : result.reason, want, String(size));
  }
  assert.equal(maxOriginalBytes(true), MAX_ORIGINAL_BYTES);
  assert.equal(maxOriginalBytes(false), SUPABASE_ORIGINAL_MAX_BYTES);
  assert.equal(formatBytesShort(MAX_ORIGINAL_BYTES), "100 GB");
  assert.equal(formatBytesShort(200 * MB), "200 MB");
  assert.equal(formatBytesShort(1.5 * GB), "1.5 GB");
  assert.equal(uploadSizeHelp(MAX_ORIGINAL_BYTES), "Up to 100 GB per file");
  assert.equal(fileTooBigMessage("a.mov", MAX_ORIGINAL_BYTES), '"a.mov" is bigger than 100 GB.');
});

test("backoff doubles and caps", () => {
  assert.equal(backoffMs(1, 0), 1000);
  assert.equal(backoffMs(2, 0), 2000);
  assert.equal(backoffMs(3, 1), 5000);
  assert.equal(backoffMs(20, 0), 30_000);
});

test("attachment disposition is safe and keeps the real name in filename*", () => {
  const cases: [string, string][] = [
    ["photo.jpg", `attachment; filename="photo.jpg"; filename*=UTF-8''photo.jpg`],
    ['a"b;c.jpg', `attachment; filename="a_b_c.jpg"; filename*=UTF-8''a%22b%3Bc.jpg`],
    ["café 1.png", `attachment; filename="caf_ 1.png"; filename*=UTF-8''caf%C3%A9%201.png`],
    ["../x\r\n.mov", `attachment; filename=".._x__.mov"; filename*=UTF-8''.._x__.mov`],
    ["", `attachment; filename="download"; filename*=UTF-8''download`],
  ];
  for (const [name, want] of cases) assert.equal(attachmentDisposition(name), want, name);
});

test("splitZipBySize leaves big storage originals out", () => {
  const items = [
    { id: "a", bytes: 10, fromStorage: true },
    { id: "b", bytes: 300, fromStorage: true },
    { id: "c", bytes: 300, fromStorage: false },
    { id: "d", bytes: null, fromStorage: true },
    { id: "e", bytes: 200, fromStorage: true },
  ];
  const { zip, separate } = splitZipBySize(items, 200);
  assert.deepEqual(
    zip.map((i) => i.id),
    ["a", "c", "d", "e"],
  );
  assert.deepEqual(
    separate.map((i) => i.id),
    ["b"],
  );
});

test("zip README lists each file", () => {
  const text = zipReadmeText([{ filename: "big.mov", bytes: 300 * MB, url: "https://x/y" }], "200 MB");
  assert.match(text, /over 200 MB/);
  assert.match(text, /- big\.mov \(300 MB\): https:\/\/x\/y/);
  assert.ok(text.includes("\r\n"));
});

test("job continuation math", () => {
  const base = { size: 10 * 64, partSize: 64, partsDone: 0, elapsedMs: 0, budgetMs: 1000, msPerPart: 100 };
  const cases: [Partial<typeof base>, number][] = [
    [{}, 10],
    [{ msPerPart: 300 }, 3],
    [{ partsDone: 8 }, 2],
    [{ partsDone: 10 }, 0],
    [{ elapsedMs: 950, msPerPart: 300 }, 1],
    [{ elapsedMs: 1000 }, 0],
    [{ size: 0 }, 1],
  ];
  for (const [over, want] of cases) assert.equal(jobPartsThisRun({ ...base, ...over }), want, JSON.stringify(over));
  assert.equal(jobPercent(0, 100), 0);
  assert.equal(jobPercent(50, 100), 50);
  assert.equal(jobPercent(150, 100), 100);
  assert.equal(jobPercent(0, 0), 0);
  assert.equal(jobStalled(null, 0), true);
  assert.equal(jobStalled(new Date(1000).toISOString(), 500), false);
  assert.equal(jobStalled(new Date(1000).toISOString(), 1000), true);
});

test("uuidFromHex is stable and well-formed", () => {
  const hex = "0123456789abcdef0123456789abcdef";
  const id = uuidFromHex(hex);
  assert.equal(id, uuidFromHex(hex));
  assert.match(id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.notEqual(id, uuidFromHex("f".repeat(32)));
  assert.ok(isR2Key(r2ObjectKey(SLOT, id)));
  assert.throws(() => uuidFromHex("xyz"));
});

test("Core tint keys: tints/<asset id>/<source hash>-<hex>.<svg|png>, never an original or derived key", async () => {
  const { isDerivedKey, isR2Key, isStoredObjectKey, isTintKey, isTintPrefix, tintKey, tintPrefix } = await import("./r2-plan");
  const asset = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const key = tintKey(asset, "0123456789abcdef", "#FF6800", "svg");
  assert.equal(key, `tints/${asset}/0123456789abcdef-ff6800.svg`);
  assert.equal(isTintKey(key), true);
  assert.equal(isR2Key(key), false);
  assert.equal(isDerivedKey(key), false);
  assert.equal(isStoredObjectKey(key), false, "multipart and presigned original reads never take a tint key");
  assert.equal(key.startsWith(tintPrefix(asset)), true);
  assert.equal(isTintPrefix(tintPrefix(asset)), true);
  assert.equal(isTintKey(`tints/${asset}/0123456789abcdef-ff6800.jpg`), false);
  assert.equal(isTintKey(`tints/../originals/${asset}/x`), false);
  assert.throws(() => tintKey("not-a-uuid", "0123456789abcdef", "ff6800", "png"));
  assert.throws(() => tintKey(asset, "short", "ff6800", "png"));
});
