/**
 * Pure helpers for the upload rail graphic: the eased fill level, how many file tiles fit in the
 * collapsed strip, and the wave shapes drawn on top of the fill. No DOM here, so it is testable.
 */

export type LevelState = { value: number; velocity: number };

/** Seconds the fill takes to settle on a new target, roughly. Small files still rise, never jump. */
export const LEVEL_SMOOTH_TIME = 0.45;
/** Fastest the fill moves, in percent per second, so 0 → 100 on a tiny file takes about two seconds. */
export const LEVEL_MAX_SPEED = 70;
/** Longest frame the spring integrates in one go (a background tab resumes gently, not in one leap). */
const MAX_FRAME_SECONDS = 1 / 15;

/**
 * One frame of a critically damped spring toward `target` (the "SmoothDamp" from Game Programming
 * Gems 4). Eases in and out, never overshoots, and caps speed at `maxSpeed` percent per second.
 */
export function stepLevel(
  state: LevelState,
  target: number,
  dtSeconds: number,
  smoothTime = LEVEL_SMOOTH_TIME,
  maxSpeed = LEVEL_MAX_SPEED,
): LevelState {
  const dt = Math.min(Math.max(dtSeconds, 0), MAX_FRAME_SECONDS);
  if (dt === 0) return state;
  const omega = 2 / smoothTime;
  const x = omega * dt;
  const decay = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const maxChange = maxSpeed * smoothTime;
  const change = Math.max(-maxChange, Math.min(maxChange, state.value - target));
  const limitedTarget = state.value - change;
  const temp = (state.velocity + omega * change) * dt;
  let velocity = (state.velocity - omega * temp) * decay;
  let value = limitedTarget + (change + temp) * decay;
  // Never pass the real target.
  if ((target > state.value) === (value > target)) {
    value = target;
    velocity = 0;
  }
  return { value, velocity };
}

/** Close enough to stop the animation loop. */
export function levelSettled(state: LevelState, target: number): boolean {
  return Math.abs(target - state.value) < 0.02 && Math.abs(state.velocity) < 0.05;
}

/**
 * The number shown next to the fill. Follows the eased level but never reads higher than the real
 * percent, so 100% appears only when every file is done.
 */
export function shownPercent(level: number, target: number): number {
  return Math.max(0, Math.min(Math.round(level), Math.round(target), 100));
}

/**
 * Vertical offset of the fill layer for a level from 0 to 100. The layer is as tall as the strip and
 * the wave hangs above its top edge, so 0 hides the wave below the bottom and 100 pushes it above the top.
 */
export function fillTransform(level: number, waveHeightPx: number): string {
  const rest = 1 - Math.max(0, Math.min(100, level)) / 100;
  const pct = +(rest * 100).toFixed(3);
  const px = +(rest * waveHeightPx).toFixed(3);
  return `translate3d(0, calc(${pct}% + ${px}px), 0)`;
}

/**
 * How many file tiles the collapsed strip shows. When they do not all fit, the last slot becomes a
 * "+N" tile for the rest, so `shown + (hidden > 0 ? 1 : 0)` never exceeds the room.
 */
export function stripSlots(
  count: number,
  availablePx: number,
  slotPx: number,
  gapPx: number,
): { shown: number; hidden: number } {
  const total = Math.max(0, Math.floor(count));
  const capacity = Math.max(1, Math.floor((Math.max(0, availablePx) + gapPx) / (slotPx + gapPx)));
  if (total <= capacity) return { shown: total, hidden: 0 };
  const shown = capacity - 1;
  return { shown, hidden: total - shown };
}

/**
 * One period of a wave, `width` wide and `height` tall, filled below the curve. The left and right
 * edges match in height and slope, so the tile repeats seamlessly along x.
 * `crest` is the distance from the top of the tile to the highest point of the curve.
 */
export function wavePath(width: number, height: number, amplitude: number, crest: number, steps = 48): string {
  const mid = crest + amplitude;
  const points: string[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const x = (width * i) / steps;
    const y = mid - amplitude * Math.cos((2 * Math.PI * i) / steps);
    points.push(`${+x.toFixed(2)} ${+y.toFixed(2)}`);
  }
  return `M${points[0]}L${points.slice(1).join("L")}L${width} ${height}L0 ${height}Z`;
}

/** The same curve as `wavePath`, as an open line for the light rim on the crest. */
export function waveLine(width: number, amplitude: number, crest: number, steps = 48): string {
  const mid = crest + amplitude;
  const points: string[] = [];
  for (let i = 0; i <= steps; i += 1) {
    const x = (width * i) / steps;
    const y = mid - amplitude * Math.cos((2 * Math.PI * i) / steps);
    points.push(`${+x.toFixed(2)} ${+y.toFixed(2)}`);
  }
  return `M${points[0]}L${points.slice(1).join("L")}`;
}

/** A CSS mask image (data URI) for a wave tile. Masks keep the color in CSS, so failed can turn red. */
export function waveMaskUrl(width: number, height: number, d: string, stroke?: number): string {
  const body = stroke
    ? `<path d="${d}" fill="none" stroke="#000" stroke-width="${stroke}" stroke-linecap="round"/>`
    : `<path d="${d}" fill="#000"/>`;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${body}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}
