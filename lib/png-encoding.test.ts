import assert from "node:assert/strict";
import test from "node:test";
import {
  countColours,
  PALETTE_MAX_COLOURS,
  pixelError,
  pngCandidates,
  QUANTISE_LIMITS,
  QUANTISE_MAX_PIXELS,
  smallestPassing,
  visuallyLossless,
} from "./png-encoding";

test("PNG candidates: what each kind of picture may be written as", () => {
  const base = { uniqueColours: null, quality: null, palette: false, rgba: false, pixels: 1_000_000 };
  // No quality: lossless only (two filter choices).
  assert.deepEqual(pngCandidates(base).map((c) => c.kind), ["truecolour", "truecolour-flat"]);
  // Few colours: an exact palette joins, with or without a quality.
  assert.deepEqual(pngCandidates({ ...base, uniqueColours: 12 }), [
    { kind: "truecolour" },
    { kind: "truecolour-flat" },
    { kind: "palette-exact", colours: 12 },
  ]);
  assert.deepEqual(pngCandidates({ ...base, uniqueColours: 1 }).at(-1), { kind: "palette-exact", colours: 2 });
  // q_auto (or q_<n>) on a many-colour PNG: a quantised candidate, checked before it is kept.
  assert.deepEqual(pngCandidates({ ...base, quality: 80 }).map((c) => c.kind), ["truecolour", "truecolour-flat", "quantised"]);
  // Too big to check cheaply: full colour only.
  assert.deepEqual(pngCandidates({ ...base, quality: 80, pixels: QUANTISE_MAX_PIXELS + 1 }).map((c) => c.kind), ["truecolour"]);
  // fl_png8 is a palette by request; fl_png32 stays RGBA, never a palette (Core reads those pixels).
  assert.deepEqual(pngCandidates({ ...base, palette: true, quality: 80 }), [{ kind: "png8" }]);
  assert.deepEqual(pngCandidates({ ...base, rgba: true, uniqueColours: 3, quality: 80 }).map((c) => c.kind), ["truecolour", "truecolour-flat"]);
});

test("colour count: clear pixels are one colour, counting stops past the palette size", () => {
  const px = (...values: number[][]) => Uint8Array.from(values.flat());
  assert.equal(countColours(px([1, 2, 3, 0], [9, 9, 9, 0], [255, 0, 0, 255], [255, 0, 0, 255], [255, 0, 0, 128])), 3);
  const many = new Uint8Array((PALETTE_MAX_COLOURS + 1) * 4);
  for (let i = 0; i <= PALETTE_MAX_COLOURS; i++) many.set([i % 256, Math.floor(i / 256), 7, 255], i * 4);
  assert.equal(countColours(many), null);
  assert.equal(countColours(many.subarray(0, PALETTE_MAX_COLOURS * 4)), PALETTE_MAX_COLOURS);
});

test("pixel error: premultiplied colour and alpha; changes under clear pixels do not count", () => {
  const a = Uint8Array.from([10, 20, 30, 255, 200, 0, 0, 0]);
  assert.deepEqual(pixelError(a, a), { mean: 0, p995: 0, p9999: 0, max: 0 });
  // RGB changes where alpha is 0 are invisible.
  assert.equal(pixelError(a, Uint8Array.from([10, 20, 30, 255, 0, 99, 0, 0])).max, 0);
  // A visible change counts at full strength on an opaque pixel and half on a half-clear one.
  assert.equal(pixelError(Uint8Array.from([0, 0, 0, 255]), Uint8Array.from([20, 0, 0, 255])).max, 20);
  assert.equal(pixelError(Uint8Array.from([0, 0, 0, 128]), Uint8Array.from([20, 0, 0, 128])).max, (20 * 128) / 255);
  assert.equal(pixelError(Uint8Array.from([0, 0, 0, 100]), Uint8Array.from([0, 0, 0, 110])).max, 10);
  assert.equal(pixelError(a, a.subarray(0, 4)).mean, Infinity);
});

test("visually lossless: small mean and tail errors pass; a visible patch does not", () => {
  assert.equal(visuallyLossless({ mean: 0.02, p995: 1, p9999: 9, max: 25 }), true);
  assert.equal(visuallyLossless({ mean: 2.8, p995: 13, p9999: 40, max: 65 }), false);
  assert.equal(visuallyLossless({ mean: 0.1, p995: QUANTISE_LIMITS.p995 + 1, p9999: 10, max: 10 }), false);
  assert.equal(visuallyLossless({ mean: 0.1, p995: 2, p9999: QUANTISE_LIMITS.p9999 + 1, max: 30 }), false);
  // 10,000 pixels with 2 far off: the 99.99th percentile catches them.
  const a = new Uint8Array(10_000 * 4).fill(255);
  const b = Uint8Array.from(a);
  b[0] = 0;
  b[4] = 0;
  assert.equal(pixelError(a, b).p9999, 255);
});

test("smallest passing candidate wins; failures never do", () => {
  const picked = smallestPassing([
    { name: "truecolour", bytes: { length: 900 }, passed: true },
    { name: "flat", bytes: { length: 700 }, passed: true },
    { name: "quantised", bytes: { length: 200 }, passed: false },
  ]);
  assert.equal(picked?.name, "flat");
  assert.equal(smallestPassing([{ bytes: { length: 1 }, passed: false }]), null);
});
