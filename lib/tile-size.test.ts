import assert from "node:assert/strict";
import test from "node:test";
import {
  LEGACY_TILE_SIZES,
  TILE_DEFAULT_PX,
  TILE_FALLBACK_MAX_PX,
  TILE_MIN_PX,
  TILE_SIZE_INIT_SCRIPT,
  TILE_SLIDER_STEPS,
  clampTilePx,
  pxForSliderPosition,
  sliderPositionForPx,
  tileMaxForWidth,
  tilePxFromStorage,
} from "./tile-size";

test("L2: every slider position is its own size, on any grid width", () => {
  for (const gridWidth of [320, 700, 1100, 1600]) {
    for (const viewport of [375, 1440]) {
      const max = tileMaxForWidth(gridWidth, viewport);
      let previous = -1;
      for (let position = 0; position <= TILE_SLIDER_STEPS; position += 1) {
        const px = pxForSliderPosition(position, max);
        assert.ok(px > previous, `position ${position} on a ${gridWidth}px grid is larger than the one before`);
        previous = px;
      }
      assert.equal(pxForSliderPosition(0, max), TILE_MIN_PX);
      assert.ok(Math.abs(pxForSliderPosition(TILE_SLIDER_STEPS, max) - max) < 0.01, "the top end is the largest size");
    }
  }
});

test("L2: the two largest positions are different sizes (the old bug)", () => {
  const max = tileMaxForWidth(1100, 1440);
  assert.notEqual(pxForSliderPosition(TILE_SLIDER_STEPS, max), pxForSliderPosition(TILE_SLIDER_STEPS - 1, max));
});

test("L2: the largest size is one tile across the grid, or two on a phone", () => {
  assert.equal(tileMaxForWidth(1100, 1440), 1100);
  assert.equal(tileMaxForWidth(343, 375), 170);
  assert.equal(tileMaxForWidth(0, 1440), TILE_FALLBACK_MAX_PX);
  assert.ok(tileMaxForWidth(60, 1440) > TILE_MIN_PX, "a tiny grid still has a range");
});

test("L2: positions and widths round-trip, and the scale is finer at small sizes", () => {
  const max = 1100;
  for (const px of [72, 96, 150, 190, 300, 600, 1100]) {
    const back = pxForSliderPosition(sliderPositionForPx(px, max), max);
    assert.ok(Math.abs(back - px) / px < 0.01, `${px}px comes back as ${back}px`);
  }
  const smallStep = pxForSliderPosition(101, max) - pxForSliderPosition(100, max);
  const bigStep = pxForSliderPosition(901, max) - pxForSliderPosition(900, max);
  assert.ok(smallStep < bigStep);
  assert.ok(smallStep < 0.5, "one position at the small end is under half a pixel: dragging is smooth");
});

test("L2: a saved width wins; the old step and density choices carry over once", () => {
  assert.equal(tilePxFromStorage("233.5", "6", "compact"), 233.5);
  assert.equal(tilePxFromStorage(null, "6", null), LEGACY_TILE_SIZES[6]);
  assert.equal(tilePxFromStorage(null, "99", null), LEGACY_TILE_SIZES[6]);
  assert.equal(tilePxFromStorage(null, null, "compact"), LEGACY_TILE_SIZES[1]);
  assert.equal(tilePxFromStorage("junk", null, null), TILE_DEFAULT_PX);
  assert.equal(clampTilePx(10), TILE_MIN_PX);
  assert.equal(clampTilePx(Number.NaN), TILE_DEFAULT_PX);
});

test("L2: the before-paint script sets the saved width on <html>", () => {
  const store = new Map<string, string>([["alm-library-tile-px", "250"]]);
  const set: [string, string][] = [];
  const run = new Function("localStorage", "document", TILE_SIZE_INIT_SCRIPT);
  run(
    { getItem: (key: string) => store.get(key) ?? null },
    { documentElement: { style: { setProperty: (name: string, value: string) => set.push([name, value]) } } },
  );
  assert.deepEqual(set, [["--tile-size", "250px"]]);
  set.length = 0;
  run({ getItem: (key: string) => (key === "alm-library-tile-size" ? "0" : null) }, {
    documentElement: { style: { setProperty: (name: string, value: string) => set.push([name, value]) } },
  });
  assert.deepEqual(set, [["--tile-size", `${LEGACY_TILE_SIZES[0]}px`]]);
});
