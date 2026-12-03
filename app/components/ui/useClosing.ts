"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** How long an overlay takes to fade out before it is removed (`.overlay-motion[data-closing]`). */
export const OVERLAY_CLOSE_MS = 120;

/**
 * A short close for overlays (lightbox, PDF viewer, dialogs; Nov 12 speed list, item 18): the
 * first call marks it closing (CSS fades it out), then `onClose` runs. Under reduced motion it
 * closes at once. Later calls while closing do nothing.
 */
export function useClosing<A extends unknown[]>(onClose: (...args: A) => void): { closing: boolean; close: (...args: A) => void } {
  const [closing, setClosing] = useState(false);
  const closeRef = useRef(onClose);
  const timer = useRef<number | null>(null);
  useEffect(() => {
    closeRef.current = onClose;
  });
  useEffect(() => () => {
    if (timer.current != null) window.clearTimeout(timer.current);
  }, []);
  const close = useCallback((...args: A) => {
    if (timer.current != null) return;
    const reduced = typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (reduced) {
      closeRef.current(...args);
      return;
    }
    setClosing(true);
    timer.current = window.setTimeout(() => closeRef.current(...args), OVERLAY_CLOSE_MS);
  }, []);
  return { closing, close };
}
