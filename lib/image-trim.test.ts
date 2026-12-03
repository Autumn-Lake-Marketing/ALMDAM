import assert from "node:assert/strict";
import test from "node:test";
import { trimBox } from "./image-trim";

/** A `width` × `height` RGBA picture filled with `fill`, then `paint(x, y)` for each pixel it returns. */
function picture(width: number, height: number, fill: number[], paint?: (x: number, y: number) => number[] | null): Uint8Array {
  const data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const at = (y * width + x) * 4;
      data.set(paint?.(x, y) ?? fill, at);
    }
  }
  return data;
}

test("trim: the box of what differs from the corners", () => {
  const data = picture(10, 8, [0, 0, 0, 0], (x, y) => (x >= 3 && x <= 6 && y >= 2 && y <= 4 ? [243, 99, 41, 255] : null));
  assert.deepEqual(trimBox(data, 10, 8), { left: 3, top: 2, width: 4, height: 3 });
});

test("trim: a faint fringe within the 10 % fuzz is background, whatever its colour", () => {
  // Alpha 25 (under 10 % of 255) with full orange: clear enough to cut, like Cloudinary. libvips'
  // trim counted its colour and kept the row.
  const data = picture(10, 8, [0, 0, 0, 0], (x, y) => {
    if (x >= 3 && x <= 6 && y >= 2 && y <= 4) return [243, 99, 41, 255];
    if (x >= 3 && x <= 6 && y === 5) return [243, 99, 41, 25];
    return null;
  });
  assert.deepEqual(trimBox(data, 10, 8), { left: 3, top: 2, width: 4, height: 3 });
  // Alpha 26 is past the fuzz: kept.
  const kept = picture(10, 8, [0, 0, 0, 0], (x, y) => (x >= 3 && x <= 6 && y >= 2 && y <= 5 ? [243, 99, 41, y === 5 ? 26 : 255] : null));
  assert.deepEqual(trimBox(kept, 10, 8), { left: 3, top: 2, width: 4, height: 4 });
});

test("trim: on an opaque border, colour within the fuzz is background", () => {
  // White border; 230 grey (25 levels off on every channel) is within 10 %, 229 is not.
  const near = picture(12, 12, [255, 255, 255, 255], (x, y) => (x === 4 && y === 4 ? [230, 230, 230, 255] : x >= 6 && x <= 8 && y >= 6 && y <= 7 ? [117, 28, 27, 255] : null));
  assert.deepEqual(trimBox(near, 12, 12), { left: 6, top: 6, width: 3, height: 2 });
  const far = picture(12, 12, [255, 255, 255, 255], (x, y) => (x === 4 && y === 4 ? [229, 229, 229, 255] : x >= 6 && x <= 8 && y >= 6 && y <= 7 ? [117, 28, 27, 255] : null));
  assert.deepEqual(trimBox(far, 12, 12), { left: 4, top: 4, width: 5, height: 4 });
});

test("trim: a flat picture has nothing to cut", () => {
  assert.equal(trimBox(picture(5, 5, [255, 255, 255, 255]), 5, 5), null);
  assert.equal(trimBox(picture(5, 5, [0, 0, 0, 0]), 5, 5), null);
});
