import assert from "node:assert/strict";
import test from "node:test";
import { THUMB_ASPECT, thumbCropBox } from "./thumb-crop";

const close = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`);

test("a 4:3 picture is the thumbnail itself", () => {
  assert.deepEqual(thumbCropBox(THUMB_ASPECT), { left: 0, top: 0, width: 100, height: 100 });
});

test("a wide picture keeps full height and loses its sides", () => {
  const box = thumbCropBox(16 / 9);
  close(box.width, 75);
  close(box.left, 12.5);
  assert.equal(box.top, 0);
  assert.equal(box.height, 100);
});

test("a tall picture keeps full width and loses top and bottom", () => {
  const box = thumbCropBox(2 / 3);
  close(box.height, 50);
  close(box.top, 25);
  assert.equal(box.left, 0);
  assert.equal(box.width, 100);
});

test("a square picture loses a little top and bottom", () => {
  const box = thumbCropBox(1);
  close(box.height, 75);
  close(box.top, 12.5);
});

test("a missing or broken size fills the whole box", () => {
  for (const bad of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.deepEqual(thumbCropBox(bad), { left: 0, top: 0, width: 100, height: 100 });
  }
});
