"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * A page shown from the browser cache (staleTimes in next.config.ts) whose data is older than this
 * is refreshed in the background. Newer than this, a return visit is the cached page alone.
 */
export const QUIET_REFRESH_AFTER_MS = 60_000;

/** Client clock minus server clock, measured on the first page load (null until then). */
let clockOffset: number | null = null;
/** When each address was last refreshed in the background (client ms). */
const lastRefresh = new Map<string, number>();

/** Rendered once in the staff layout with the server's time, so ages do not depend on the PC's clock. */
export function ServerClock({ now }: { now: number }) {
  useEffect(() => {
    if (clockOffset === null) clockOffset = Date.now() - now;
  }, [now]);
  return null;
}

/** How old data rendered at `renderedAt` (server ms) is now, or null before the clock is known. */
export function renderedAgeMs(renderedAt: number): number | null {
  if (clockOffset === null) return null;
  return Date.now() - clockOffset - renderedAt;
}

export function isStaleRender(renderedAt: number): boolean {
  const age = renderedAgeMs(renderedAt);
  return age !== null && age > QUIET_REFRESH_AFTER_MS;
}

/**
 * Put on a server page with the time it was rendered. When the page came out of the browser cache
 * and its data is over a minute old, the server page is fetched again in the background; the
 * cached page stays on screen and is swapped for the fresh one when it arrives.
 */
export function QuietRefresh({ renderedAt }: { renderedAt: number }) {
  const router = useRouter();
  useEffect(() => {
    if (!isStaleRender(renderedAt)) return;
    // At most once a minute per page, so a slow or skewed answer cannot start a loop.
    const path = window.location.pathname + window.location.search;
    const last = lastRefresh.get(path);
    if (last !== undefined && Date.now() - last < QUIET_REFRESH_AFTER_MS) return;
    const id = window.setTimeout(() => {
      lastRefresh.set(path, Date.now());
      router.refresh();
    }, 200);
    return () => window.clearTimeout(id);
  }, [renderedAt, router]);
  return null;
}
