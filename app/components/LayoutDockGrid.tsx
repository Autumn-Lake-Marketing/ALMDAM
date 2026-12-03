"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { onRadioGroupKeyDown } from "@/app/components/ui/radioGroupKeys";
import {
  DOCK_RADIUS_TILES,
  dockLayer,
  dockScales,
  magnifiesPointer,
  type DockPoint,
} from "@/lib/dock-magnify-rules";

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function tilesOf(grid: HTMLElement): HTMLElement[] {
  return Array.from(grid.querySelectorAll<HTMLElement>("[data-dock-tile]"));
}

/** A tile's centre in the grid's own coordinates (layout positions, so transforms don't move it). */
function centerOf(tile: HTMLElement): DockPoint {
  return { x: tile.offsetLeft + tile.offsetWidth / 2, y: tile.offsetTop + tile.offsetHeight / 2 };
}

/**
 * The Branding studio's Layout chooser (Nov 8, 2026, item 11; rules in lib/dock-magnify-rules.ts):
 * a compact grid of `role="radio"` tiles, each a `.brand-layout-tile` with `data-dock-tile`. It
 * wraps instead of scrolling sideways; a kit with many layouts makes the choices card (or, on a
 * phone, the page) scroll rather than shrinking the tiles.
 *
 * Under a mouse or pen, or on the tile with keyboard focus, the tiles grow slightly like the Mac
 * dock: pointermove and focus only record a target, and one animation frame writes a `--dock-scale`
 * (and a stacking order) on each tile, so React never re-renders while the pointer moves. Only
 * `transform` changes, so neighbours never shift. Touch and reduced motion get none of it. Arrow
 * keys move between layouts as in any radio group.
 */
export function LayoutDockGrid({
  labelledBy,
  itemsKey,
  children,
}: {
  labelledBy: string;
  /** Changes whenever the tiles change, so they are measured again. */
  itemsKey: string;
  children: ReactNode;
}) {
  const gridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const gridElement = gridRef.current;
    if (!gridElement) return;
    const grid: HTMLDivElement = gridElement;
    const motion = window.matchMedia(REDUCED_MOTION);
    let tiles: HTMLElement[] = [];
    let centers: DockPoint[] = [];
    let radius = 0;
    let pointer: DockPoint | null = null;
    let focused: HTMLElement | null = null;
    let frame = 0;

    function schedule() {
      if (!frame) frame = window.requestAnimationFrame(paint);
    }

    function measure() {
      tiles = tilesOf(grid);
      centers = tiles.map(centerOf);
      radius = (tiles[0]?.offsetWidth ?? 0) * DOCK_RADIUS_TILES;
      schedule();
    }

    function paint() {
      frame = 0;
      const target = motion.matches ? null : (pointer ?? (focused && grid.contains(focused) ? centerOf(focused) : null));
      const scales = dockScales(centers, target, radius);
      tiles.forEach((tile, index) => {
        const scale = scales[index] ?? 1;
        tile.style.setProperty("--dock-scale", scale.toFixed(4));
        // Back at rest the stacking order stays, so a tile easing back stays over its neighbours.
        if (target) tile.style.zIndex = String(dockLayer(scale));
      });
    }

    function onPointerMove(event: PointerEvent) {
      if (!magnifiesPointer(event.pointerType) || motion.matches) return;
      const box = grid.getBoundingClientRect();
      pointer = { x: event.clientX - box.left - grid.clientLeft, y: event.clientY - box.top - grid.clientTop };
      schedule();
    }

    function onPointerLeave() {
      pointer = null;
      schedule();
    }

    function onPointerDown(event: PointerEvent) {
      if (magnifiesPointer(event.pointerType)) return;
      // A touch: nothing grows, and a tap does not leave a focused tile magnified.
      pointer = null;
      focused = null;
      schedule();
    }

    function onFocusIn(event: FocusEvent) {
      const tile = (event.target as HTMLElement | null)?.closest<HTMLElement>("[data-dock-tile]") ?? null;
      let keyboard = true;
      try {
        keyboard = Boolean(tile?.matches(":focus-visible"));
      } catch {
        /* very old browsers: treat focus as keyboard */
      }
      focused = tile && keyboard ? tile : null;
      schedule();
    }

    function onFocusOut(event: FocusEvent) {
      if (event.relatedTarget instanceof Node && grid.contains(event.relatedTarget)) return;
      focused = null;
      schedule();
    }

    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(grid);
    grid.addEventListener("pointermove", onPointerMove, { passive: true });
    grid.addEventListener("pointerleave", onPointerLeave);
    grid.addEventListener("pointercancel", onPointerLeave);
    grid.addEventListener("pointerdown", onPointerDown, { passive: true });
    grid.addEventListener("focusin", onFocusIn);
    grid.addEventListener("focusout", onFocusOut);
    motion.addEventListener("change", schedule);
    return () => {
      observer.disconnect();
      grid.removeEventListener("pointermove", onPointerMove);
      grid.removeEventListener("pointerleave", onPointerLeave);
      grid.removeEventListener("pointercancel", onPointerLeave);
      grid.removeEventListener("pointerdown", onPointerDown);
      grid.removeEventListener("focusin", onFocusIn);
      grid.removeEventListener("focusout", onFocusOut);
      motion.removeEventListener("change", schedule);
      window.cancelAnimationFrame(frame);
      for (const tile of tiles) tile.style.removeProperty("--dock-scale");
    };
  }, [itemsKey]);

  return (
    <div
      ref={gridRef}
      className="brand-layout-grid"
      role="radiogroup"
      aria-labelledby={labelledBy}
      onKeyDown={onRadioGroupKeyDown}
    >
      {children}
    </div>
  );
}
