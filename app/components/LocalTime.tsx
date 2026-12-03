"use client";

import { useSyncExternalStore } from "react";

function subscribe() {
  return () => undefined;
}

/** Renders a timestamptz in the viewer's local time after mount. */
export function LocalTime({ value }: { value: string }) {
  const client = useSyncExternalStore(subscribe, () => true, () => false);
  const date = new Date(value);
  const text =
    client && !Number.isNaN(date.getTime())
      ? new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(date)
      : value.replace("T", " ").slice(0, 16);
  return <time dateTime={value}>{text}</time>;
}
