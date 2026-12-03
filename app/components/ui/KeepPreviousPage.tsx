"use client";

import { use, useEffect, useState, type ReactNode } from "react";

/** Never settles: suspending on it hands the wait to the navigation that is in progress. */
const pending: Promise<never> = new Promise(() => {});
let hydrated = false;

/** Rendered once in the staff layout. Marks the end of the first page load in this tab. */
export function PageHydrated() {
  useEffect(() => {
    hydrated = true;
  }, []);
  return null;
}

/**
 * Loading fallback that keeps the page the visitor is on. During a client navigation it suspends,
 * so React keeps the current screen (NavProgress shows the top bar meanwhile) instead of swapping
 * in a skeleton. On a full page load there is nothing to keep, so it renders `fallback`.
 */
export function KeepPreviousPage({ fallback }: { fallback: ReactNode }) {
  // Read once: a fallback drawn during the first load must not suspend when hydration ends.
  const [hold] = useState(() => hydrated);
  if (hold) use(pending);
  return fallback;
}
