import assert from "node:assert/strict";
import test from "node:test";
import {
  TOOLTIP_OPEN_DELAY_MS,
  TOOLTIP_SKIP_DELAY_MS,
  placeTooltip,
  tooltipOpenDelay,
} from "./tooltip-timing";

test("a first hover waits the open delay", () => {
  assert.equal(tooltipOpenDelay(10_000, -Infinity, false), TOOLTIP_OPEN_DELAY_MS);
  assert.equal(tooltipOpenDelay(10_000, 10_000 - TOOLTIP_SKIP_DELAY_MS, false), TOOLTIP_OPEN_DELAY_MS);
});

test("a neighbour shows at once while one is open or just closed", () => {
  assert.equal(tooltipOpenDelay(10_000, -Infinity, true), 0);
  assert.equal(tooltipOpenDelay(10_000, 10_000 - TOOLTIP_SKIP_DELAY_MS + 1, false), 0);
});

test("tooltips sit under the trigger, centred, and stay on screen", () => {
  const viewport = { width: 1000, height: 800 };
  assert.deepEqual(
    placeTooltip({ top: 100, bottom: 132, left: 500, width: 32 }, { width: 80, height: 24 }, viewport),
    { top: 138, left: 476 },
  );
  // Near the right edge it is pulled in.
  assert.equal(placeTooltip({ top: 10, bottom: 42, left: 980, width: 20 }, { width: 100, height: 24 }, viewport).left, 892);
  // Near the bottom it goes above.
  assert.equal(placeTooltip({ top: 760, bottom: 792, left: 10, width: 32 }, { width: 80, height: 24 }, viewport).top, 730);
});
