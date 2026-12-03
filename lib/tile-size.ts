/**
 * Library thumbnail size (the size slider, L2). Pure.
 *
 * The slider is continuous: every position is its own tile width, from TILE_MIN_PX up to the
 * whole width of the grid (one tile per row; two per row on a phone). Positions map to widths on
 * a log scale, so small sizes get as much fine control as big ones. Tiles are exactly that wide
 * (the grid does not stretch them to fill the row, which is what made neighbouring steps of the
 * old seven-step slider render the same size), and the width lives in the CSS variable
 * `--tile-size` on <html>, so dragging resizes the grid without re-rendering it.
 *
 * The width is saved per browser (localStorage TILE_STORAGE_KEY, CSS pixels); the old step and
 * density choices carry over once.
 */

export const TILE_MIN_PX = 72;
export const TILE_DEFAULT_PX = 190;
/** Largest width when the grid's own width is unknown (server render, pages without a slider). */
export const TILE_FALLBACK_MAX_PX = 1200;
/** Slider positions. Each one is a different width. */
export const TILE_SLIDER_STEPS = 1000;
/** Below this width kit cards and skeletons use their compact text. */
export const TILE_COMPACT_BELOW_PX = 150;
/** Below this viewport width the grid keeps at least two tiles per row. */
export const TILE_PHONE_BELOW_PX = 640;
/** Space between tiles (matches `.photo-grid`). */
export const TILE_GAP_PX = 2;

export const TILE_STORAGE_KEY = "alm-library-tile-px";
export const TILE_CSS_VAR = "--tile-size";
/** The seven-step slider before L2 saved an index into these widths. */
export const LEGACY_TILE_STORAGE_KEY = "alm-library-tile-size";
export const LEGACY_TILE_SIZES = [96, 120, 150, 190, 240, 300, 380] as const;
/** The two-step setting before that (comfortable / compact). */
export const LEGACY_DENSITY_KEY = "alm-library-density";

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** The largest tile for a grid this wide: the full width, or half of it on a phone. */
export function tileMaxForWidth(gridWidth: number, viewportWidth: number): number {
  if (!Number.isFinite(gridWidth) || gridWidth <= 0) return TILE_FALLBACK_MAX_PX;
  const max = viewportWidth < TILE_PHONE_BELOW_PX ? (gridWidth - TILE_GAP_PX) / 2 : gridWidth;
  return Math.max(TILE_MIN_PX + 1, Math.floor(max));
}

export function clampTilePx(px: number, maxPx: number = TILE_FALLBACK_MAX_PX): number {
  if (!Number.isFinite(px)) return TILE_DEFAULT_PX;
  return round2(Math.max(TILE_MIN_PX, Math.min(Math.max(TILE_MIN_PX, maxPx), px)));
}

/** Slider position (0..TILE_SLIDER_STEPS) to a tile width. Strictly increasing. */
export function pxForSliderPosition(position: number, maxPx: number): number {
  const max = Math.max(TILE_MIN_PX + 1, maxPx);
  const t = Math.max(0, Math.min(TILE_SLIDER_STEPS, position)) / TILE_SLIDER_STEPS;
  return round2(TILE_MIN_PX * Math.pow(max / TILE_MIN_PX, t));
}

/** A tile width to the nearest slider position. */
export function sliderPositionForPx(px: number, maxPx: number): number {
  const max = Math.max(TILE_MIN_PX + 1, maxPx);
  const clamped = Math.max(TILE_MIN_PX, Math.min(max, Number.isFinite(px) ? px : TILE_DEFAULT_PX));
  return Math.round((Math.log(clamped / TILE_MIN_PX) / Math.log(max / TILE_MIN_PX)) * TILE_SLIDER_STEPS);
}

/** Saved width; else the old step (index into LEGACY_TILE_SIZES); else the old density; else the default. */
export function tilePxFromStorage(saved: string | null, legacyStep: string | null, legacyDensity: string | null): number {
  if (saved != null && saved.trim() !== "" && Number.isFinite(Number(saved))) return clampTilePx(Number(saved));
  if (legacyStep != null && legacyStep.trim() !== "" && Number.isFinite(Number(legacyStep))) {
    const index = Math.max(0, Math.min(LEGACY_TILE_SIZES.length - 1, Math.round(Number(legacyStep))));
    return LEGACY_TILE_SIZES[index];
  }
  return legacyDensity === "compact" ? LEGACY_TILE_SIZES[1] : TILE_DEFAULT_PX;
}

/** "Zoom in" and "Zoom out" buttons move this many slider positions. */
export const TILE_BUTTON_STEP = 100;

/**
 * Sets `--tile-size` on <html> before the first paint (inline in <head>, app/layout.tsx), so a
 * saved size never flashes the default first. Same rules as tilePxFromStorage, as plain ES5.
 */
export const TILE_SIZE_INIT_SCRIPT = `(function(){try{var s=localStorage,v=s.getItem(${JSON.stringify(TILE_STORAGE_KEY)}),px=Number(v);if(v===null||v===""||!isFinite(px)){var l=s.getItem(${JSON.stringify(
  LEGACY_TILE_STORAGE_KEY,
)}),L=${JSON.stringify(LEGACY_TILE_SIZES)};if(l!==null&&l!==""&&isFinite(Number(l))){px=L[Math.max(0,Math.min(L.length-1,Math.round(Number(l))))]}else{px=s.getItem(${JSON.stringify(
  LEGACY_DENSITY_KEY,
)})==="compact"?L[1]:${TILE_DEFAULT_PX}}}px=Math.max(${TILE_MIN_PX},Math.min(${TILE_FALLBACK_MAX_PX},px));document.documentElement.style.setProperty(${JSON.stringify(
  TILE_CSS_VAR,
)},px+"px")}catch(e){}})()`;

/** Width of the grid thumbnail (`media.grid`) and its large copy (`media.gridLarge`), in pixels. */
export const GRID_THUMB_PX = 400;
export const GRID_LARGE_THUMB_PX = 800;

/**
 * The `sizes` value for a tile's srcset (Nov 12, 2026 speed list, item 4): the tile's width in
 * steps of 100 px (at least 100), so the browser picks the 400 px thumbnail for ordinary tiles and
 * the 800 px copy only once a tile is drawn wider than the small one covers (screen pixels
 * included). Steps keep cards from re-rendering on every pixel of a drag.
 */
export function tileSizesAttr(tilePx: number): string {
  const px = Number.isFinite(tilePx) && tilePx > 0 ? tilePx : TILE_DEFAULT_PX;
  return `${Math.max(100, Math.ceil(px / 100) * 100)}px`;
}

/** srcset for a grid tile: both sizes when the large copy exists, else none (just `src`). */
export function tileSrcSet(media: { grid: string; gridLarge?: string }): string | undefined {
  if (!media.grid || !media.gridLarge || media.gridLarge === media.grid) return undefined;
  return `${media.grid} ${GRID_THUMB_PX}w, ${media.gridLarge} ${GRID_LARGE_THUMB_PX}w`;
}
