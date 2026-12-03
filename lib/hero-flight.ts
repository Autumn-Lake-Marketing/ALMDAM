/*
 * Geometry for the file page's "minimize" (AssetStickyStrip). Pure, so it is tested without a browser.
 *
 * Redone on Oct 27, 2026 (item 8). The preview used to be pinned under the staff bar and flown into
 * the strip's thumbnail while the content after it was lifted with a transform to close the hole.
 * A transform does not change the page's height, so the lift left a blank band at the bottom of every
 * page (about 300 px), and the pinned flight felt mechanical.
 *
 * Now the preview scrolls with the page like everything else, and only its look changes: as it
 * passes under the staff bar it recedes, shrinking toward its own bottom edge (which stays on the
 * content under it, so no gap opens anywhere) and fading, while the compact strip slides in with the
 * thumbnail. Nothing is lifted or pinned, so the page is exactly as tall as its content. All of it is
 * scrubbed by the scroll position (transform and opacity only, on the compositor) over [start, end]:
 * from the moment the preview's top reaches the staff bar until its bottom edge reaches the strip's
 * bottom edge. A page too short to scroll that far finishes at its last scroll position.
 */

export type HeroShrinkInput = {
  scrollY: number;
  /** Largest scrollY the page allows. */
  maxScroll: number;
  /** The preview's top in viewport pixels at `scrollY`, and its height. */
  heroTop: number;
  heroHeight: number;
  /** The strip's sticky top (the staff bar's bottom edge) and its height. */
  stickyTop: number;
  stripHeight: number;
};

export type HeroShrink = {
  /** Scroll positions where the preview starts and stops receding. */
  start: number;
  end: number;
  /** The preview's scale at `end` (about its bottom edge). */
  scale: number;
};

/** Scrolling less than this for the whole change feels like a jump; short pages start earlier. */
export const MIN_SHRINK_PX = 160;

/** How small the preview gets as it leaves (it is mostly under the strip by then). */
export const HERO_END_SCALE = 0.82;

/** Share of the range after which the strip is solid and its buttons work (it slides in by then). */
export const STRIP_SHOWN_AT = 0.8;

/** Null when the page cannot scroll (nothing to minimize) or the preview is not laid out yet. */
export function heroShrink(input: HeroShrinkInput): HeroShrink | null {
  if (!(input.heroHeight > 0)) return null;
  const heroTop = input.heroTop + input.scrollY;
  const heroBottom = heroTop + input.heroHeight;
  // Its bottom edge at the strip's bottom edge: the preview is out of sight under the strip.
  const natural = heroBottom - (input.stickyTop + input.stripHeight);
  // A pixel short of the bottom: fractional scroll positions may never reach the last one.
  const end = Math.min(natural, Math.floor(input.maxScroll) - 1);
  if (!(end >= 1)) return null;
  const pinned = Math.max(0, heroTop - input.stickyTop);
  const start = Math.max(0, Math.min(pinned, end - MIN_SHRINK_PX));
  return { start, end, scale: HERO_END_SCALE };
}

/** Linear progress through the change at a scroll position, 0 to 1. */
export function shrinkProgress(range: HeroShrink, scrollY: number): number {
  if (range.end <= range.start) return scrollY >= range.end ? 1 : 0;
  return Math.min(1, Math.max(0, (scrollY - range.start) / (range.end - range.start)));
}

/**
 * Where the preview is drawn at a scroll position (the CSS, in numbers): it scrolls with the page and
 * scales about its bottom edge, so its bottom edge is always exactly where the layout puts it.
 */
export function heroDrawnBox(input: HeroShrinkInput, range: HeroShrink, scrollY: number): { top: number; bottom: number; scale: number } {
  const p = shrinkProgress(range, scrollY);
  const scale = 1 + p * (range.scale - 1);
  const bottom = input.heroTop + input.scrollY - scrollY + input.heroHeight;
  return { top: bottom - scale * input.heroHeight, bottom, scale };
}
