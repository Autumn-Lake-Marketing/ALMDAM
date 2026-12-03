"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef } from "react";
import { accessCheckDue, accessRefreshNeeded } from "@/lib/access-watch";

/**
 * Keeps an open tab in step with the person's role and access grants (M4). Rendered once in the
 * staff layout with the stamp the server rendered it for. After each navigation, and when the tab
 * comes back into view, it asks for the current stamp; when it differs, it refreshes the router,
 * which re-renders the layout (tabs, Upload) and the page and drops the browser's page cache.
 * See lib/access-watch.ts.
 */
export function AccessWatcher({ stamp }: { stamp: string }) {
  const router = useRouter();
  const pathname = usePathname();
  const rendered = useRef(stamp);
  const lastCheck = useRef<number | null>(null);
  const lastRefresh = useRef<number | null>(null);
  const firstPath = useRef(true);

  useEffect(() => {
    rendered.current = stamp;
  }, [stamp]);

  useEffect(() => {
    async function check() {
      const now = Date.now();
      if (!accessCheckDue(lastCheck.current, now)) return;
      lastCheck.current = now;
      let answer: { status: number; stamp?: string | null };
      try {
        const res = await fetch("/api/account/access", { cache: "no-store", credentials: "same-origin" });
        const body = res.ok ? ((await res.json().catch(() => ({}))) as { stamp?: string }) : {};
        answer = { status: res.status, stamp: body.stamp ?? null };
      } catch {
        return;
      }
      if (accessRefreshNeeded({ rendered: rendered.current, answer, lastRefreshAt: lastRefresh.current, now: Date.now() })) {
        lastRefresh.current = Date.now();
        router.refresh();
      }
    }

    if (firstPath.current) {
      firstPath.current = false;
    } else {
      void check();
    }

    const onVisible = () => {
      if (document.visibilityState === "visible") void check();
    };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("focus", onVisible);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [pathname, router]);

  return null;
}
