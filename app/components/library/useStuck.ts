"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Whether a `position: sticky` element is stuck at its `top` right now. Put `sentinelRef` on an
 * empty element just before it: once that scrolls above the sticky line (the element's computed
 * `top`), the element is stuck. One IntersectionObserver, no scroll handler.
 */
export function useStuck<T extends HTMLElement>(
  /** Changes when the element's sticky `top` changes (it is read again then). */
  topKey: string | number = 0,
) {
  const stickyRef = useRef<T>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const sticky = stickyRef.current;
    const sentinel = sentinelRef.current;
    if (!sticky || !sentinel || typeof IntersectionObserver === "undefined") return;
    const top = Math.round(parseFloat(getComputedStyle(sticky).top) || 0);
    const observer = new IntersectionObserver(
      ([entry]) => setStuck(!entry.isIntersecting && entry.boundingClientRect.top < top + 1),
      { rootMargin: `-${top}px 0px 0px 0px`, threshold: 0 },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [topKey]);
  return { stickyRef, sentinelRef, stuck };
}
