/**
 * Tooltip timing for icon-only controls (app/components/ui/Tooltip.tsx).
 *
 * Values are Radix UI Tooltip's defaults (Tooltip.Provider: delayDuration 700, skipDelayDuration
 * 300), the established accessible tooltip primitive. The WAI-ARIA Authoring Practices tooltip
 * pattern asks for "a small delay" on hover and none on keyboard focus, without a number.
 * The close grace keeps the tooltip open while the pointer crosses onto it (WCAG 1.4.13, hoverable).
 */
export const TOOLTIP_OPEN_DELAY_MS = 700;
export const TOOLTIP_SKIP_DELAY_MS = 300;
export const TOOLTIP_CLOSE_GRACE_MS = 100;

/**
 * How long a hover waits before the tooltip shows. Zero while another tooltip is showing, or
 * within the skip window after one closed, so moving along a row of icons reads each at once.
 */
export function tooltipOpenDelay(now: number, lastClosedAt: number, anotherOpen: boolean): number {
  if (anotherOpen) return 0;
  return now - lastClosedAt < TOOLTIP_SKIP_DELAY_MS ? 0 : TOOLTIP_OPEN_DELAY_MS;
}

/** Fixed position for a tooltip under its trigger (above when there is no room), kept on screen. */
export function placeTooltip(
  trigger: { top: number; bottom: number; left: number; width: number },
  tip: { width: number; height: number },
  viewport: { width: number; height: number },
  gap = 6,
  margin = 8,
): { top: number; left: number } {
  let top = trigger.bottom + gap;
  if (top + tip.height > viewport.height - margin) {
    const above = trigger.top - gap - tip.height;
    if (above >= margin) top = above;
  }
  const centred = trigger.left + trigger.width / 2 - tip.width / 2;
  const left = Math.max(margin, Math.min(centred, viewport.width - margin - tip.width));
  return { top, left };
}
