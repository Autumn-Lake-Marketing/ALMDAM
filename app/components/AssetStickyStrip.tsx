"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { File } from "lucide-react";
import { AssetImage, AssetName, type ImageMatte } from "@/app/components/AssetPreview";
import { StatusPill } from "@/app/components/ui/StatusPill";
import type { AssetStatus } from "@/lib/assets";
import { heroShrink, shrinkProgress, STRIP_SHOWN_AT, type HeroShrink } from "@/lib/hero-flight";

/** Controls that use these keys themselves; Space also presses buttons and links. */
const OWN_PAGE_KEYS = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="listbox"], [role="slider"], [role="menu"], video, audio, iframe';
const OWN_SPACE = `${OWN_PAGE_KEYS}, button, a[href], summary, [role="button"], [role="tab"], [role="checkbox"], [role="menuitem"]`;

function reducedMotion(): boolean {
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Scroll-driven CSS animations run on the compositor; without them (or with reduced motion) the strip fades. */
function canFly(): boolean {
  return !reducedMotion() && typeof CSS !== "undefined" && CSS.supports("animation-timeline", "scroll()");
}

function px(value: string): number {
  return parseFloat(value) || 0;
}

/*
 * The file page's mini header, and the "minimize" into it (redone Oct 27, 2026, item 8; geometry in
 * lib/hero-flight.ts).
 *
 * The slot is a sticky element placed just before the preview and pulled down over its top edge by
 * its own height (net zero in the flow). The preview (`[data-asset-hero]`) and everything after it
 * (`.asset-after`) are siblings in the page column, so the strip stays stuck to the end of the page.
 *
 * The preview scrolls with the page like the rest of it. As it passes under the staff bar it
 * recedes: it shrinks toward its own bottom edge (which stays on the content under it) and fades,
 * while the strip slides in with the file's thumbnail. Nothing is pinned or lifted, so no gap opens
 * in the middle of the page and the page ends where its content ends. The motion is scrubbed by the
 * scroll position with a CSS scroll timeline (transform and opacity only, on the compositor), so it
 * runs at the display's frame rate and reverses on the way up. This component only measures the
 * layout (on load and resize, never per scroll frame) and hands the range to CSS.
 *
 * Reduced motion, or a browser without scroll timelines: the preview stays as it is and the strip
 * appears at once when the preview is out of sight under it.
 *
 * While the page is open, the page content's scroll-margin-top includes the strip, so anchors, focus,
 * and scrollIntoView land below it. Chrome's Page Down and Space allow only for the staff bar, so while
 * the strip shows they page by the area below it instead.
 */
export function AssetStickyStrip({
  filename,
  status,
  statusLabel,
  thumb,
  thumbMatte,
  thumbAspect,
  actions,
  headingId,
}: {
  filename: string;
  /** Null: no pill (an Approved file for someone below Admin, batch 10-29b item 13). */
  status: AssetStatus | null;
  statusLabel?: string;
  /** Signed still (a video gets its poster frame); null draws a file icon. */
  thumb: string | null;
  thumbMatte: ImageMatte;
  /** Width over height of the thumbnail box. */
  thumbAspect: number;
  /** The same Download and More actions the page header uses. */
  actions: ReactNode;
  /** The page title, focused after Back to top so keyboard focus is not left in the hidden strip. */
  headingId: string;
}) {
  const slotRef = useRef<HTMLDivElement>(null);
  const [shown, setShown] = useState(false);
  // Remounts the actions each time the strip hides, so a menu left open does not reappear with it.
  const [round, setRound] = useState(0);

  useLayoutEffect(() => {
    const slot = slotRef.current;
    // The file page's column: the strip, the preview, and the content after it are its children.
    const parent = slot?.parentElement;
    if (!slot || !parent) return;
    const strip: HTMLElement = slot;
    const column: HTMLElement = parent;
    const root = document.documentElement;
    root.setAttribute("data-asset-strip", "");
    // The bar bleeds to the edges of the area beside the upload rail, like the staff bar.
    const outer = column.closest("main")?.parentElement ?? root;
    const hero = column.querySelector<HTMLElement>("[data-asset-hero]");
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let range: HeroShrink | null = null;
    let animated = false;
    let layoutFrame = 0;
    let scrollFrame = 0;
    let last = false;

    function update() {
      scrollFrame = 0;
      const y = window.scrollY;
      const stuck = range ? (animated ? shrinkProgress(range, y) >= STRIP_SHOWN_AT : y >= range.end) : false;
      if (stuck !== last) {
        if (!stuck) setRound((n) => n + 1);
        last = stuck;
        setShown(stuck);
      }
    }

    function measure() {
      layoutFrame = 0;
      const own = strip.getBoundingClientRect();
      const edges = outer.getBoundingClientRect();
      // The bar reaches the column edges, like the staff bar; its content lines up with the page.
      strip.style.setProperty("--asset-strip-bleed-l", `${Math.max(0, own.left - edges.left)}px`);
      strip.style.setProperty("--asset-strip-bleed-r", `${Math.max(0, edges.right - own.right)}px`);
      if (!hero) {
        range = null;
        update();
        return;
      }
      // The layout box: the transform the motion puts on the preview's frame does not move it.
      const heroBox = hero.getBoundingClientRect();
      range = heroShrink({
        scrollY: window.scrollY,
        maxScroll: document.documentElement.scrollHeight - window.innerHeight,
        heroTop: heroBox.top,
        heroHeight: hero.offsetHeight,
        stickyTop: px(getComputedStyle(strip).top),
        stripHeight: strip.offsetHeight,
      });
      animated = Boolean(range) && canFly();
      if (range) {
        column.style.setProperty("--asset-shrink-start", `${range.start}px`);
        column.style.setProperty("--asset-shrink-end", `${range.end}px`);
        column.style.setProperty("--asset-shrink-k", `${range.scale}`);
      }
      if (range && animated) column.setAttribute("data-asset-shrink", "");
      else column.removeAttribute("data-asset-shrink");
      update();
    }

    function scheduleLayout() {
      if (!layoutFrame) layoutFrame = requestAnimationFrame(measure);
    }
    function scheduleScroll() {
      if (!scrollFrame) scrollFrame = requestAnimationFrame(update);
    }
    function onKey(event: KeyboardEvent) {
      if (!last || event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return;
      const space = event.key === " ";
      if (!space && event.key !== "PageDown" && event.key !== "PageUp") return;
      if (document.querySelector('[aria-modal="true"]')) return;
      const target = event.target instanceof Element ? event.target : null;
      if (target?.closest(space ? OWN_SPACE : OWN_PAGE_KEYS)) return;
      event.preventDefault();
      const up = event.key === "PageUp" || (space && event.shiftKey);
      // Same share of the visible area as Chrome's own paging, measured below the strip.
      const step = Math.max(40, Math.round((window.innerHeight - strip.getBoundingClientRect().bottom) * 0.8));
      window.scrollBy({ top: up ? -step : step, behavior: reducedMotion() ? "auto" : "smooth" });
    }
    measure();
    window.addEventListener("scroll", scheduleScroll, { passive: true });
    window.addEventListener("resize", scheduleLayout);
    window.addEventListener("keydown", onKey);
    motion.addEventListener("change", scheduleLayout);
    const resize = new ResizeObserver(scheduleLayout);
    resize.observe(outer);
    resize.observe(column);
    if (hero) resize.observe(hero);
    return () => {
      if (layoutFrame) cancelAnimationFrame(layoutFrame);
      if (scrollFrame) cancelAnimationFrame(scrollFrame);
      window.removeEventListener("scroll", scheduleScroll);
      window.removeEventListener("resize", scheduleLayout);
      window.removeEventListener("keydown", onKey);
      motion.removeEventListener("change", scheduleLayout);
      resize.disconnect();
      column.removeAttribute("data-asset-shrink");
      root.removeAttribute("data-asset-strip");
    };
  }, []);

  function backToTop() {
    window.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
    document.getElementById(headingId)?.focus({ preventScroll: true });
  }

  return (
    <div ref={slotRef} className="asset-strip" data-shown={shown ? "" : undefined}>
      <div className="asset-strip-bar" inert={!shown} role="region" aria-label="File shortcuts">
        <div className="asset-strip-row">
          <button
            type="button"
            onClick={backToTop}
            className="asset-strip-thumb"
            style={{ aspectRatio: thumbAspect }}
            aria-label="Back to top"
            title="Back to top"
          >
            {thumb ? (
              <AssetImage src={thumb} alt="" matte={thumbMatte} className="h-full w-full" />
            ) : (
              <File className="h-5 w-5 text-ink-muted" aria-hidden />
            )}
          </button>
          <p className="min-w-0 flex-1 text-base font-semibold leading-snug text-secondary sm:flex-initial" title={filename}>
            <AssetName filename={filename} oneLine />
          </p>
          <span className="hidden shrink-0 sm:inline-flex">
            {status ? <StatusPill status={status} label={statusLabel} /> : null}
          </span>
          <div key={round} className="relative ml-auto hidden shrink-0 items-center gap-2 sm:flex">
            {actions}
          </div>
        </div>
      </div>
    </div>
  );
}
