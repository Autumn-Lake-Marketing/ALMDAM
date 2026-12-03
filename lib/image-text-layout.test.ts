import assert from "node:assert/strict";
import test from "node:test";
import { inkBounds, layerGrowth, measuredPlainBox, outlinedLayerRect, placeLayer, rotatedBox, tileOrigins } from "./image-text-layout";
import { parseCloudinaryChain } from "./image-ops";
import { readableMarkLayer } from "./watermark-mark";

test("watermark parameters: the share-link corner mark is two Arial Bold layers, white outlined under dark", () => {
  const layer = readableMarkLayer("Autumn Lake", "corner", "se");
  const job = parseCloudinaryChain(`c_limit,w_1600,f_jpg/${layer}`, { mime: "image/jpeg", extension: "jpg" });
  const [stroke, fill] = job!.steps.slice(1);
  assert.deepEqual(stroke, { op: "text", text: "Autumn Lake", size: 42, bold: true, color: "ffffff", outline: 10, opacity: 90, gravity: "se", x: 24, y: 24, angle: 0, tiled: false });
  assert.deepEqual(fill, { op: "text", text: "Autumn Lake", size: 36, bold: true, color: "1c1917", outline: 0, opacity: 90, gravity: "se", x: 24, y: 24, angle: 0, tiled: false });
  // Positions follow the share setting.
  for (const [position, gravity] of [["ne", "ne"], ["nw", "nw"], ["sw", "sw"]] as const) {
    const last = parseCloudinaryChain(`c_limit,w_10/${readableMarkLayer("A", "corner", position)}`, { mime: "image/jpeg", extension: "jpg" })!.steps.at(-1);
    assert.equal(last?.op === "text" ? last.gravity : null, gravity);
  }
});

test("layer picture: cut to the ink, an outline adds its width plus one clear pixel (Cloudinary's boxes)", () => {
  // "Autumn Lake" Arial Bold 42 is 265 × 30 plain; with a 10 px outline 287 × 52.
  const plain = measuredPlainBox("Autumn Lake", 42, true)!;
  assert.deepEqual(plain, { width: 265, height: 30 });
  const ink = { left: 0, top: 0, right: 264, bottom: 29 };
  assert.deepEqual(outlinedLayerRect(plain, ink, 10), { left: -11, top: -11, width: 287, height: 52 });
  assert.deepEqual(outlinedLayerRect(plain, ink, 0), { left: 0, top: 0, width: 265, height: 30 });
  // The guest mark: 1080 × 76 plain, 1102 × 98 outlined (so a 400 × 300 grid tile grows to 1102 × 300).
  const guest = measuredPlainBox("Autumn Lake – Preview only", 80, true)!;
  assert.deepEqual(outlinedLayerRect(guest, { left: 0, top: 0, right: 1079, bottom: 75 }, 10), { left: -11, top: -11, width: 1102, height: 98 });
  // Turned first, then outlined: the outline grows from the turned letters' ink, not the box.
  // Measured: 72 px turned -30° is 420 × 273 with ink at 16..414 × 17..271; 426 × 283 with 10 px.
  const turned = rotatedBox(measuredPlainBox("Autumn Lake", 72, true)!, -30);
  assert.deepEqual(turned, { width: 420, height: 273 });
  const turnedInk = { left: 16, top: 17, right: 414, bottom: 271 };
  assert.deepEqual(outlinedLayerRect(turned, turnedInk, 10), { left: 0, top: 0, width: 426, height: 283 });
  assert.deepEqual(outlinedLayerRect(turned, turnedInk, 5), { left: 0, top: 0, width: 421, height: 278 });
  // Other text uses the drawn ink.
  assert.equal(measuredPlainBox("Custom text", 42, true), null);
});

test("ink bounds and growth: an overlay that reaches past the picture grows it", () => {
  const data = new Uint8Array(4 * 5 * 4);
  data[(2 * 4 + 1) * 4 + 3] = 255;
  data[(3 * 4 + 2) * 4 + 3] = 10;
  assert.deepEqual(inkBounds(data, 4, 5), { left: 1, top: 2, right: 2, bottom: 3 });
  assert.equal(inkBounds(new Uint8Array(16), 2, 2), null);
  // The guest mark centred on a 400 × 300 tile: 351 px on each side.
  const at = placeLayer({ width: 400, height: 300 }, { width: 1102, height: 98 }, "center", 0, 0);
  assert.deepEqual(at, { left: -351, top: 101 });
  assert.deepEqual(layerGrowth({ width: 400, height: 300 }, { width: 1102, height: 98 }, at), { left: 351, top: 0, right: 351, bottom: 0 });
  // A corner mark on a 101 × 50 picture (Cloudinary sent 311 × 76).
  const corner = placeLayer({ width: 101, height: 50 }, { width: 287, height: 52 }, "se", 24, 24);
  const grow = layerGrowth({ width: 101, height: 50 }, { width: 287, height: 52 }, corner);
  assert.deepEqual([101 + grow.left + grow.right, 50 + grow.top + grow.bottom], [311, 76]);
  assert.deepEqual(layerGrowth({ width: 1080, height: 1350 }, { width: 287, height: 52 }, { left: 769, top: 1274 }), { left: 0, top: 0, right: 0, bottom: 0 });
});

test("placement: g_south_east,x_24,y_24 puts the layer's corner 24 px in; g_center centres it", () => {
  const canvas = { width: 1080, height: 1350 };
  const box = { width: 227, height: 26 };
  assert.deepEqual(placeLayer(canvas, box, "se", 24, 24), { left: 1080 - 227 - 24, top: 1350 - 26 - 24 });
  assert.deepEqual(placeLayer(canvas, box, "nw", 24, 24), { left: 24, top: 24 });
  assert.deepEqual(placeLayer(canvas, box, "ne", 24, 24), { left: 1080 - 227 - 24, top: 24 });
  assert.deepEqual(placeLayer(canvas, box, "sw", 24, 24), { left: 24, top: 1350 - 26 - 24 });
  assert.deepEqual(placeLayer(canvas, box, "center", 0, 0), { left: 426, top: 662 });
  // The white outlined copy is bigger, so it reaches further up and left than the dark text,
  // and both share the bottom-right corner, as on Cloudinary.
  const stroke = placeLayer(canvas, { width: 287, height: 52 }, "se", 24, 24);
  const fill = placeLayer(canvas, box, "se", 24, 24);
  assert.equal(stroke.left + 287, fill.left + 227);
  assert.equal(stroke.top + 52, fill.top + 26);
});

test("tiling: the turned layer repeats edge to edge from the top-left corner", () => {
  assert.deepEqual(rotatedBox({ width: 100, height: 20 }, 0), { width: 100, height: 20 });
  assert.deepEqual(rotatedBox({ width: 100, height: 20 }, 90), { width: 20, height: 100 });
  // Nearest pixel, as Cloudinary sizes a turned layer: 404 × 47 turned -30° is 373 × 243.
  assert.deepEqual(rotatedBox({ width: 100, height: 20 }, -30), { width: 97, height: 67 });
  assert.deepEqual(rotatedBox({ width: 404, height: 47 }, -30), { width: 373, height: 243 });
  const origins = tileOrigins({ width: 250, height: 100 }, { width: 100, height: 60 });
  assert.deepEqual(origins, [
    { left: 0, top: 0 },
    { left: 100, top: 0 },
    { left: 200, top: 0 },
    { left: 0, top: 60 },
    { left: 100, top: 60 },
    { left: 200, top: 60 },
  ]);
});
