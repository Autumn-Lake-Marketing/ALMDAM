import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CLOUDINARY_MAX_BYTES,
  fileKey,
  fileTooLargeMessage,
  formatMegabytes,
  initialReduceAttempt,
  isStorageOnlyPublicId,
  mergePicks,
  nextReduceAttempt,
  originalObjectPath,
  originalPathSlot,
  REDUCED_TARGET_BYTES,
  reducedFilename,
  reducedMime,
  storageOnlyPublicId,
  uploadRoute,
} from "./large-upload";

const MB = 1024 * 1024;
const A = "3f2c9a1e-0b7d-4c55-9a51-2d0f7b6c1e44";
const B = "8a1d2c3b-4e5f-4a6b-9c7d-0e1f2a3b4c5d";

test("uploadRoute picks direct, reduce, or storage only", () => {
  const cases: [number, string, string][] = [
    [2 * MB, "image/jpeg", "direct"],
    [CLOUDINARY_MAX_BYTES, "image/jpeg", "direct"],
    [CLOUDINARY_MAX_BYTES + 1, "image/jpeg", "reduce"],
    [40 * MB, "image/png", "reduce"],
    [40 * MB, "image/webp", "reduce"],
    [40 * MB, "image/tiff", "storage_only"],
    [40 * MB, "image/svg+xml", "storage_only"],
    [40 * MB, "image/heic", "storage_only"],
    [12 * MB, "application/pdf", "storage_only"],
    [12 * MB, "application/zip", "storage_only"],
    [5 * MB, "application/pdf", "direct"],
    [60 * MB, "video/mp4", "direct"],
    [100 * MB, "video/quicktime", "direct"],
    [150 * MB, "video/mp4", "storage_only"],
    [12 * MB, "", "storage_only"],
  ];
  for (const [size, mime, want] of cases) assert.equal(uploadRoute(size, mime), want, `${mime} ${size}`);
});

test("initialReduceAttempt keeps full size under the pixel cap and scales above it", () => {
  const cases: [number, number, number, [number, number] | null][] = [
    [4000, 3000, 25_000_000, [4000, 3000]],
    [8000, 6000, 24_000_000, [5656, 4242]],
    [10000, 10000, 25_000_000, [5000, 5000]],
    [0, 100, 25_000_000, null],
  ];
  for (const [w, h, cap, want] of cases) {
    const got = initialReduceAttempt(w, h, cap);
    assert.deepEqual(got ? [got.width, got.height] : null, want, `${w}x${h}`);
    if (got) assert.equal(got.quality, 0.85);
  }
});

test("nextReduceAttempt stops when it fits, lowers quality first, then shrinks", () => {
  const start = { width: 6000, height: 4000, quality: 0.9 };
  assert.equal(nextReduceAttempt(start, REDUCED_TARGET_BYTES, REDUCED_TARGET_BYTES), null);
  assert.deepEqual(nextReduceAttempt(start, REDUCED_TARGET_BYTES * 1.1, REDUCED_TARGET_BYTES), {
    width: 6000,
    height: 4000,
    quality: 0.8,
  });
  const shrunk = nextReduceAttempt(start, REDUCED_TARGET_BYTES * 4, REDUCED_TARGET_BYTES);
  assert.ok(shrunk);
  assert.equal(shrunk.quality, 0.85);
  assert.equal(shrunk.width, Math.floor(6000 * 0.475));
  assert.equal(shrunk.height, Math.floor(4000 * 0.475));
  // Barely over at the lower quality still shrinks a little (never more than 90%).
  const small = nextReduceAttempt({ width: 1000, height: 800, quality: 0.8 }, 10 * MB, 9.9 * MB);
  assert.deepEqual(small, { width: 900, height: 720, quality: 0.8 });
  // Too small to be useful.
  assert.equal(nextReduceAttempt({ width: 420, height: 300, quality: 0.8 }, 40 * MB, REDUCED_TARGET_BYTES), null);
});

test("reducedMime and reducedFilename", () => {
  const cases: [boolean, boolean, string, string, string][] = [
    [false, true, "image/jpeg", "Photo.PNG", "Photo.jpg"],
    [true, true, "image/webp", "logo.png", "logo.webp"],
    [true, false, "image/png", "logo.png", "logo.png"],
    [false, false, "image/jpeg", "no-extension", "no-extension.jpg"],
  ];
  for (const [alpha, webp, mime, name, file] of cases) {
    const got = reducedMime(alpha, webp);
    assert.equal(got, mime);
    assert.equal(reducedFilename(name, got), file);
  }
});

test("mergePicks appends and drops repeats by name, size, and modified time", () => {
  const f = (name: string, size = 10, lastModified = 1) => ({ name, size, lastModified });
  const cases: [ReturnType<typeof f>[], ReturnType<typeof f>[], boolean, string[]][] = [
    [[], [f("a")], true, ["a"]],
    [[f("a")], [f("b")], true, ["a", "b"]],
    [[f("a")], [f("a"), f("b")], true, ["a", "b"]],
    [[f("a")], [f("a", 11)], true, ["a", "a"]],
    [[f("a")], [f("a", 10, 2)], true, ["a", "a"]],
    [[f("a"), f("b")], [f("b"), f("b")], true, ["a", "b"]],
    [[f("a")], [f("b"), f("c")], false, ["c"]],
    [[f("a")], [], false, ["a"]],
  ];
  for (const [cur, add, multiple, want] of cases) {
    assert.deepEqual(mergePicks(cur, add, multiple).map((x) => x.name), want);
  }
  assert.notEqual(fileKey(f("a", 1, 2)), fileKey(f("a", 12, 0)));
});

test("formatMegabytes and the too-large message", () => {
  const cases: [number, string][] = [
    [200 * MB, "200 MB"],
    [50 * MB, "50 MB"],
    [9.5 * MB, "9.5 MB"],
    [10.4 * MB, "10 MB"],
  ];
  for (const [bytes, want] of cases) assert.equal(formatMegabytes(bytes), want);
  assert.equal(fileTooLargeMessage("big.mov", 200 * MB), '"big.mov" is bigger than 200 MB.');
});

test("original object paths are opaque and checked", () => {
  assert.equal(originalObjectPath(A, B), `originals/${A}/${B}`);
  const cases: [unknown, string | null][] = [
    [`originals/${A}/${B}`, A],
    [`originals/${A}/${B}.jpg`, null],
    [`originals/${A}`, null],
    [`releases/${A}/${B}`, null],
    [`originals/../${A}/${B}`, null],
    [`originals/${A.toUpperCase()}/${B}`, null],
    [null, null],
  ];
  for (const [path, want] of cases) assert.equal(originalPathSlot(path), want, String(path));
  assert.equal(storageOnlyPublicId(A), `storage-only/${A}`);
  assert.equal(isStorageOnlyPublicId(storageOnlyPublicId(A)), true);
  assert.equal(isStorageOnlyPublicId(`asset-library/x/${A}`), false);
  assert.equal(isStorageOnlyPublicId(null), false);
});

test("engine-only files: r2/<slot> identity with a Cloudinary-style delivery URL", async () => {
  const {
    engineOnlyDeliveryUrl,
    engineOnlyExtension,
    engineOnlyPublicId,
    hasNoCloudinaryCopy,
    isEngineOnlyPublicId,
    isStorageOnlyPublicId,
    storageOnlyPublicId,
  } = await import("./large-upload");
  const slot = "0f8fad5b-d9cb-469f-a165-70867728950e";
  const id = engineOnlyPublicId(slot);
  assert.equal(id, `r2/${slot}`);
  assert.equal(isEngineOnlyPublicId(id), true);
  assert.equal(isStorageOnlyPublicId(id), false);
  assert.equal(hasNoCloudinaryCopy(id), true);
  assert.equal(hasNoCloudinaryCopy(storageOnlyPublicId(slot)), true);
  assert.equal(hasNoCloudinaryCopy(`asset-library/x/${slot}`), false);
  assert.equal(engineOnlyExtension("Logo FINAL.JPEG", "image/jpeg"), "jpg");
  assert.equal(engineOnlyExtension("brochure.pdf", "application/pdf"), "pdf");
  assert.equal(engineOnlyExtension("no-extension", "image/svg+xml"), "svg");
  assert.equal(engineOnlyExtension("no-extension", "application/x-unknown"), "jpg");
  assert.equal(
    engineOnlyDeliveryUrl(id, "png", "democloud"),
    `https://res.cloudinary.com/democloud/image/upload/r2/${slot}.png`,
  );
  assert.throws(() => engineOnlyDeliveryUrl(`asset-library/x/${slot}`, "png", "x"));
});
