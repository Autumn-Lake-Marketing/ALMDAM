import assert from "node:assert/strict";
import test from "node:test";
import { parseBundleItems } from "./download-bundle";

test("a download bundle accepts presets, saved sizes, and custom picks", () => {
  const parsed = parseBundleItems({
    items: [
      { preset: "Social-Square" },
      { size: "11111111-1111-1111-1111-111111111111" },
      { w: "800", h: "800", fit: "fill", fmt: "jpg" },
    ],
  });
  assert.equal(parsed.ok, true);
  if (parsed.ok) {
    assert.equal(parsed.items[0]?.kind === "preset" && parsed.items[0].slug, "social-square");
    assert.equal(parsed.items[0]?.kind === "preset" && parsed.items[0].crop, null);
    assert.equal(parsed.items.length, 3);
  }
  const cropped = parseBundleItems({
    items: [{ preset: "social-square", crop: { x: 0.1, y: 0, w: 0.8, h: 1 } }],
  });
  assert.equal(cropped.ok, true);
  if (cropped.ok && cropped.items[0]?.kind === "preset") {
    assert.deepEqual(cropped.items[0].crop, { x: 0.1, y: 0, w: 0.8, h: 1 });
  }
  assert.equal(parseBundleItems({ items: [] }).ok, false);
  assert.equal(parseBundleItems({ items: [{ transform: "c_scale,w_10" }] }).ok, false);
  assert.equal(parseBundleItems({ items: [{ preset: "original", crop: "c_scale,w_10" }] }).ok, false);
  assert.equal(parseBundleItems({ items: Array.from({ length: 13 }, () => ({ preset: "original" })) }).ok, false);
});
