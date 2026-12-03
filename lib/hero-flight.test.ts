import assert from "node:assert/strict";
import test from "node:test";
import { HERO_END_SCALE, MIN_SHRINK_PX, STRIP_SHOWN_AT, heroDrawnBox, heroShrink, shrinkProgress, type HeroShrinkInput } from "./hero-flight";

/** 1280×800 desktop: staff bar 102 px, strip 72 px, a 624 px preview starting at y 180. */
function desktop(over: Partial<HeroShrinkInput> = {}): HeroShrinkInput {
  return { scrollY: 0, maxScroll: 2000, heroTop: 180, heroHeight: 624, stickyTop: 102, stripHeight: 72, ...over };
}

test("the preview recedes from when it reaches the staff bar until it is out of sight under the strip (item 8)", () => {
  const range = heroShrink(desktop())!;
  assert.equal(range.start, 180 - 102, "starts when its top meets the staff bar");
  assert.equal(range.end, 180 + 624 - (102 + 72), "ends when its bottom edge meets the strip's bottom edge");
  assert.equal(range.scale, HERO_END_SCALE);
  assert.equal(shrinkProgress(range, 0), 0);
  assert.equal(shrinkProgress(range, range.end), 1);
  assert.ok(STRIP_SHOWN_AT > 0.5 && STRIP_SHOWN_AT < 1);
});

test("nothing is lifted or pinned: the preview's bottom edge stays on the content, so no gap opens", () => {
  const input = desktop();
  const range = heroShrink(input)!;
  for (let y = 0; y <= range.end + 200; y += 17) {
    const drawn = heroDrawnBox(input, range, y);
    const contentTop = input.heroTop + input.heroHeight - y; // the content after the preview, in the layout
    assert.equal(drawn.bottom, contentTop, `bottom edge on the content at ${y}`);
    assert.ok(drawn.top >= drawn.bottom - input.heroHeight - 1e-9, "it only ever gets smaller");
    assert.ok(drawn.scale <= 1 && drawn.scale >= HERO_END_SCALE);
  }
  // The range never asks for more scroll than the page has (no extra page height is needed).
  const short = desktop({ maxScroll: 300 });
  const shortRange = heroShrink(short)!;
  assert.ok(shortRange.end <= 299);
  assert.ok(shortRange.end - shortRange.start >= Math.min(MIN_SHRINK_PX, shortRange.end));
});

test("short pages finish at their last scroll position; a page that cannot scroll has nothing to do", () => {
  const range = heroShrink(desktop({ maxScroll: 250 }))!;
  assert.equal(range.end, 249);
  assert.equal(range.start, 180 - 102, "still starts at the staff bar when there is room");
  const shorter = heroShrink(desktop({ maxScroll: 200 }))!;
  assert.equal(shorter.end, 199);
  assert.equal(shorter.start, 199 - MIN_SHRINK_PX, "starts earlier so the change is not a jump");
  assert.equal(heroShrink(desktop({ maxScroll: 0 })), null);
  assert.equal(heroShrink(desktop({ heroHeight: 0 })), null);
});

test("measured part-way down the page, the range is the same", () => {
  const top = heroShrink(desktop())!;
  const lower = heroShrink(desktop({ scrollY: 300, heroTop: 180 - 300 }))!;
  assert.deepEqual(lower, top);
});
