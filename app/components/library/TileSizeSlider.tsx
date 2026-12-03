"use client";

import { useEffect, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import { Tooltip } from "@/app/components/ui/Tooltip";
import {
  TILE_BUTTON_STEP,
  TILE_FALLBACK_MAX_PX,
  TILE_SLIDER_STEPS,
  pxForSliderPosition,
  sliderPositionForPx,
  tileMaxForWidth,
} from "@/lib/tile-size";
import { readTilePx, setTilePx, useTilePx } from "./density";

const stepButton =
  "flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-ink-muted hover:bg-subtle hover:text-ink disabled:cursor-not-allowed disabled:opacity-40";

/** Arrow keys move this many of the slider's positions (2% of the range). */
const KEY_STEP = 20;

/**
 * Thumbnail size (L2): a continuous slider with zoom out and zoom in buttons at its ends. Every
 * position is its own tile width, from small up to one tile across the grid (two on a phone).
 * Dragging resizes the grid live; the width is saved when the drag ends.
 */
export function TileSizeSlider({ scopeSelector = "[data-tile-scope]" }: { scopeSelector?: string }) {
  const px = useTilePx();
  const inputRef = useRef<HTMLInputElement>(null);
  const [maxPx, setMaxPx] = useState(TILE_FALLBACK_MAX_PX);

  // The largest size is the width of the grid this slider sizes, measured on resize only.
  useEffect(() => {
    const scope = inputRef.current?.closest<HTMLElement>(scopeSelector) ?? null;
    if (!scope) return;
    const measure = () => setMaxPx(tileMaxForWidth(scope.clientWidth, window.innerWidth));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scope);
    return () => observer.disconnect();
  }, [scopeSelector]);

  const position = sliderPositionForPx(px, maxPx);
  const move = (next: number, save: boolean) => {
    const clamped = Math.max(0, Math.min(TILE_SLIDER_STEPS, next));
    setTilePx(pxForSliderPosition(clamped, maxPx), save);
  };

  return (
    <div className="inline-flex items-center gap-1" role="group" aria-label="Thumbnail size">
      <Tooltip label="Zoom out">
        <button type="button" className={stepButton} disabled={position <= 0} onClick={() => move(position - TILE_BUTTON_STEP, true)}>
          <Minus className="h-4 w-4" aria-hidden />
        </button>
      </Tooltip>
      <Tooltip label="Thumbnail size">
        <input
          ref={inputRef}
          type="range"
          min={0}
          max={TILE_SLIDER_STEPS}
          step={1}
          value={position}
          aria-valuetext={`Thumbnails ${Math.round(Math.min(px, maxPx))} pixels wide`}
          onChange={(event) => move(Number(event.target.value), false)}
          onPointerUp={() => setTilePx(readTilePx(), true)}
          onKeyDown={(event) => {
            const delta =
              event.key === "ArrowRight" || event.key === "ArrowUp"
                ? KEY_STEP
                : event.key === "ArrowLeft" || event.key === "ArrowDown"
                  ? -KEY_STEP
                  : event.key === "PageUp"
                    ? TILE_BUTTON_STEP
                    : event.key === "PageDown"
                      ? -TILE_BUTTON_STEP
                      : null;
            if (event.key === "Home" || event.key === "End") {
              event.preventDefault();
              move(event.key === "Home" ? 0 : TILE_SLIDER_STEPS, true);
            } else if (delta != null) {
              event.preventDefault();
              move(position + delta, true);
            }
          }}
          onBlur={() => setTilePx(readTilePx(), true)}
          className="tile-size-range w-28 sm:w-36"
        />
      </Tooltip>
      <Tooltip label="Zoom in">
        <button
          type="button"
          className={stepButton}
          disabled={position >= TILE_SLIDER_STEPS}
          onClick={() => move(position + TILE_BUTTON_STEP, true)}
        >
          <Plus className="h-4 w-4" aria-hidden />
        </button>
      </Tooltip>
    </div>
  );
}
