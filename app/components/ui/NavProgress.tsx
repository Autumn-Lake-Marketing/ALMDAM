"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { startsPageLoad } from "@/lib/nav-progress";

/** Navigations answered from the browser cache finish before this, so the bar never flashes. */
const SHOW_AFTER_MS = 120;
/** A click that never turns into a navigation (a link that opened a dialog instead) stops here. */
const GIVE_UP_MS = 15_000;

type Phase = "idle" | "waiting" | "running" | "done";

/**
 * Thin orange bar at the top of the window while a page is on its way from the server. The page
 * the visitor is on stays on screen until the new one is ready (no full-page skeleton).
 *
 * Starts on clicks that Next's <Link> took over (it calls preventDefault), so plain anchors,
 * downloads, and new-tab clicks are left to the browser, and on Back and Forward. Finishes when
 * the address Next shows changes.
 */
export function NavProgress() {
  const pathname = usePathname();
  const search = useSearchParams()?.toString() ?? "";
  const location = `${pathname}?${search}`;
  const [phase, setPhase] = useState<Phase>("idle");
  const timers = useRef<number[]>([]);
  const startedAt = useRef<string | null>(null);
  const shown = useRef(location);

  function clearTimers() {
    timers.current.forEach((id) => window.clearTimeout(id));
    timers.current = [];
  }

  useEffect(() => {
    function onClick(event: MouseEvent) {
      const anchor = (event.target as Element | null)?.closest?.("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const click = {
        defaultPrevented: event.defaultPrevented,
        button: event.button,
        modifier: event.metaKey || event.ctrlKey || event.shiftKey || event.altKey,
        href: anchor.href,
        target: anchor.target,
        download: anchor.hasAttribute("download"),
      };
      if (!startsPageLoad(click, window.location)) return;
      start();
    }
    // Back and Forward are answered from the browser cache; after a refresh dropped it, they wait.
    function onPopState() {
      start();
    }
    function start() {
      clearTimers();
      startedAt.current = shown.current;
      setPhase("waiting");
      timers.current.push(
        window.setTimeout(() => setPhase((p) => (p === "waiting" ? "running" : p)), SHOW_AFTER_MS),
        window.setTimeout(() => setPhase("idle"), GIVE_UP_MS),
      );
    }
    document.addEventListener("click", onClick);
    window.addEventListener("popstate", onPopState);
    return () => {
      document.removeEventListener("click", onClick);
      window.removeEventListener("popstate", onPopState);
      clearTimers();
    };
  }, []);

  useEffect(() => {
    shown.current = location;
    if (startedAt.current === null || startedAt.current === location) return;
    startedAt.current = null;
    clearTimers();
    // The address changed, so the new page is on screen.
    setPhase((p) => (p === "running" ? "done" : "idle"));
    timers.current.push(window.setTimeout(() => setPhase("idle"), 300));
  }, [location]);

  if (phase === "idle" || phase === "waiting") return null;
  return (
    <div className="nav-progress" data-phase={phase} aria-hidden>
      <div className="nav-progress-bar" />
    </div>
  );
}
