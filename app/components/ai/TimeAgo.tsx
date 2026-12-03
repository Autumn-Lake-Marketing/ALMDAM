"use client";

import { useSyncExternalStore } from "react";
import { timeAgo } from "@/lib/ai-apps-page-rules";

/** Ticks once a minute so "5 minutes ago" stays true while the page is open. */
function subscribeMinute(onChange: () => void) {
  const id = window.setInterval(onChange, 60_000);
  return () => window.clearInterval(id);
}

function minuteNow(): number {
  return Math.floor(Date.now() / 60_000) * 60_000;
}

/**
 * "2 days ago" in the viewer's browser (the server render shows the date until then). `never` is
 * what an empty value reads as.
 */
export function TimeAgo({ value, never = "Never" }: { value: string | null | undefined; never?: string }) {
  const now = useSyncExternalStore(subscribeMinute, minuteNow, () => 0);
  if (!value) return <>{never}</>;
  const text = now === 0 ? value.slice(0, 10) : timeAgo(value, now, never);
  return <time dateTime={value}>{text}</time>;
}
