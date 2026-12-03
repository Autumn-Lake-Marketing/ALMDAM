"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";

const WAIT_MS = 8000;
const RING = ["ring-2", "ring-ink", "rounded-lg"];

/**
 * Scrolls to the hash and rings it briefly. Reduced motion skips the smooth scroll.
 *
 * Works for links to another settings page (the section streams in after a loading screen,
 * so it waits for the element) and for links on the same page (Next.js changes the hash with
 * pushState, which fires no `hashchange`, so same-page hash link clicks are handled here too).
 */
export function HashHighlight({ offset = "center" }: { offset?: "center" | "header" }) {
  const pathname = usePathname();

  useEffect(() => {
    let timer = 0;
    let giveUp = 0;
    let observer: MutationObserver | null = null;
    let ringed: HTMLElement | null = null;

    function scrollAndRing(el: HTMLElement) {
      const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      if (offset === "header") {
        const header = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        const raw = getComputedStyle(document.documentElement).getPropertyValue("--header-h");
        const probe = document.createElement("div");
        probe.style.height = raw.trim() || "0px";
        probe.style.position = "absolute";
        probe.style.visibility = "hidden";
        document.body.appendChild(probe);
        const headerPx = probe.getBoundingClientRect().height || header * 6;
        probe.remove();
        const top = el.getBoundingClientRect().top + window.scrollY - headerPx - 12;
        window.scrollTo({ top: Math.max(0, top), behavior: reduce ? "auto" : "smooth" });
      } else {
        el.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" });
      }
      ringed?.classList.remove(...RING);
      el.classList.add(...RING);
      ringed = el;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        el.classList.remove(...RING);
        if (ringed === el) ringed = null;
      }, 2000);
    }

    function stopWaiting() {
      observer?.disconnect();
      observer = null;
      window.clearTimeout(giveUp);
    }

    function highlightId(rawId: string) {
      stopWaiting();
      const id = decodeURIComponent(rawId.replace(/^#/, ""));
      if (!id) return;
      const found = document.getElementById(id);
      if (found) {
        scrollAndRing(found);
        return;
      }
      // The section may still be loading: ring it as soon as it appears.
      observer = new MutationObserver(() => {
        const el = document.getElementById(id);
        if (!el) return;
        stopWaiting();
        scrollAndRing(el);
      });
      observer.observe(document.body, { childList: true, subtree: true });
      giveUp = window.setTimeout(stopWaiting, WAIT_MS);
    }

    function fromLocation() {
      highlightId(window.location.hash);
    }

    function onClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0) return;
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const target = event.target instanceof Element ? event.target.closest("a[href]") : null;
      if (!(target instanceof HTMLAnchorElement) || target.target === "_blank") return;
      const url = new URL(target.href, window.location.href);
      if (url.origin !== window.location.origin || url.pathname !== window.location.pathname || !url.hash) return;
      // Same page: no navigation and no hashchange, so ring it here.
      highlightId(url.hash);
    }

    fromLocation();
    window.addEventListener("hashchange", fromLocation);
    document.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("hashchange", fromLocation);
      document.removeEventListener("click", onClick);
      stopWaiting();
      window.clearTimeout(timer);
    };
  }, [pathname, offset]);

  return null;
}
