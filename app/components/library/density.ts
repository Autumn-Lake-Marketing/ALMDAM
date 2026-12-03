"use client";

import { useSyncExternalStore } from "react";
import {
  LEGACY_DENSITY_KEY,
  LEGACY_TILE_STORAGE_KEY,
  TILE_COMPACT_BELOW_PX,
  TILE_CSS_VAR,
  TILE_DEFAULT_PX,
  TILE_STORAGE_KEY,
  clampTilePx,
  tilePxFromStorage,
  tileSizesAttr,
} from "@/lib/tile-size";

const listeners = new Set<() => void>();
let live: number | null = null;

function stored(): number {
  try {
    return tilePxFromStorage(
      localStorage.getItem(TILE_STORAGE_KEY),
      localStorage.getItem(LEGACY_TILE_STORAGE_KEY),
      localStorage.getItem(LEGACY_DENSITY_KEY),
    );
  } catch {
    return TILE_DEFAULT_PX;
  }
}

/** Current tile width in CSS pixels (what `--tile-size` says). */
export function readTilePx(): number {
  if (live == null) live = stored();
  return live;
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  function onStorage(event: StorageEvent) {
    if (event.key !== TILE_STORAGE_KEY) return;
    live = null;
    applyCss(readTilePx());
    onChange();
  }
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

function applyCss(px: number) {
  document.documentElement.style.setProperty(TILE_CSS_VAR, `${px}px`);
}

/**
 * Resizes every grid at once: sets `--tile-size` (no React render of the grid). `save` writes it
 * to this browser; dragging saves when the pointer is released.
 */
export function setTilePx(px: number, save: boolean): void {
  const next = clampTilePx(px, Number.POSITIVE_INFINITY);
  live = next;
  applyCss(next);
  if (save) {
    try {
      localStorage.setItem(TILE_STORAGE_KEY, String(next));
    } catch {
      /* private mode / quota */
    }
  }
  listeners.forEach((fn) => fn());
}

/**
 * Whether tiles are small enough for compact captions. Components re-render only when this
 * flips, not on every pixel of a drag.
 */
export function useCompactTiles(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => readTilePx() < TILE_COMPACT_BELOW_PX,
    () => TILE_DEFAULT_PX < TILE_COMPACT_BELOW_PX,
  );
}

/** The `sizes` value for tile pictures (lib/tile-size.ts); re-renders only per 100 px step. */
export function useTileSizes(): string {
  return useSyncExternalStore(
    subscribe,
    () => tileSizesAttr(readTilePx()),
    () => tileSizesAttr(TILE_DEFAULT_PX),
  );
}

/** The tile width, for the slider itself. */
export function useTilePx(): number {
  return useSyncExternalStore(subscribe, readTilePx, () => TILE_DEFAULT_PX);
}

/**
 * Photo grid for Library and collection files: square tiles with a 2px sliver between them
 * (Apple Photos style), each exactly `--tile-size` wide (see `.photo-grid` in globals.css).
 */
export const PHOTO_GRID_CLASS = "photo-grid";

/** Card grid for Branding kits (logos keep their labelled cards), sized by the same slider. */
export function kitGridClass(compact: boolean): string {
  return compact ? "kit-grid gap-2.5" : "kit-grid gap-4";
}
