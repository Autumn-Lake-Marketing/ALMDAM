"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A Copy button with a visible "Copied" note that screen readers hear too (role="status"). Used
 * for the ALMDAM address, Cursor's settings, and personal keys on the AI apps pages and in Help.
 */
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const timer = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
    },
    [],
  );

  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setState("copied");
    } catch {
      setState("failed");
    }
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setState("idle"), 2500);
  }

  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <button type="button" className="btn btn-secondary btn-sm" onClick={() => void copy()}>
        {label}
      </button>
      <span role="status" className="text-xs font-medium text-ink-muted">
        {state === "copied" ? "Copied" : state === "failed" ? "Couldn’t copy. Select the text and copy it yourself." : ""}
      </span>
    </span>
  );
}
