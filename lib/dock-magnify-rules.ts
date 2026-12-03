/*
 * The Branding studio's Layout grid (Nov 8, 2026, item 11; the Oct 28 row before it): a subtle
 * Mac-dock magnification. Pure, so it is tested without a browser; `LayoutDockGrid` measures the
 * tiles and writes the results as CSS (a `--dock-scale` per tile and a stacking order).
 *
 * - The tile under a mouse or pen, or the tile with keyboard focus, grows to DOCK_MAX_SCALE from its
 *   centre; its neighbours ease back to 1 over DOCK_RADIUS_TILES tile widths, measured as a straight
 *   line across the grid (a cosine bell, so the curve has no corner at the pointer or where it
 *   reaches 1). Touch never magnifies, and reduced motion turns it off (CSS).
 * - Only `transform` changes, so no tile moves its neighbours.
 */

/** Largest scale, at the pointer or the focused tile: slight, so a grown tile barely overlaps. */
export const DOCK_MAX_SCALE = 1.1;
/** The falloff reaches 1 this many tile widths from the pointer. */
export const DOCK_RADIUS_TILES = 1.5;

export type DockPoint = { x: number; y: number };

/** 1 at the pointer, 0 at `radius` and beyond, smooth at both ends. */
export function dockFalloff(distance: number, radius: number): number {
  if (!(radius > 0) || !Number.isFinite(distance)) return 0;
  const x = Math.abs(distance) / radius;
  if (x >= 1) return 0;
  return (1 + Math.cos(Math.PI * x)) / 2;
}

/** A tile's scale from the distance between its centre and the pointer. */
export function dockScale(distance: number, radius: number, maxScale = DOCK_MAX_SCALE): number {
  return 1 + (maxScale - 1) * dockFalloff(distance, radius);
}

/** Every tile's scale from its centre; no pointer or focus (or a touch) means 1 for all. */
export function dockScales(
  centers: readonly DockPoint[],
  target: DockPoint | null,
  radius: number,
  maxScale = DOCK_MAX_SCALE,
): number[] {
  return centers.map((center) =>
    target == null ? 1 : dockScale(Math.hypot(center.x - target.x, center.y - target.y), radius, maxScale),
  );
}

/** Stacking order from scale: the tile nearest the pointer is drawn over the ones it overlaps. */
export function dockLayer(scale: number): number {
  return Math.max(0, Math.round((scale - 1) * 100));
}

/** Only a mouse or a pen hovers; touch taps exactly as before. */
export function magnifiesPointer(pointerType: string): boolean {
  return pointerType === "mouse" || pointerType === "pen";
}

/**
 * How far a tile reaches past its own box at `scale`, growing from its centre: half the extra
 * width and height on each side, plus its selection ring (scaled with it). The card's padding
 * around the grid must hold this so a grown tile at the edge is never clipped.
 */
export function dockGrowth(
  tile: { width: number; height: number },
  scale = DOCK_MAX_SCALE,
  ring = 2,
): { block: number; inline: number } {
  const extra = Math.max(0, scale - 1);
  return {
    block: (tile.height * extra) / 2 + ring * scale,
    inline: (tile.width * extra) / 2 + ring * scale,
  };
}

