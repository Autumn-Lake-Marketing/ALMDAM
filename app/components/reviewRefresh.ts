"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { decideReviewRefresh, REVIEW_POLL_MS, reviewChangedNotice, type ReviewRefreshTrigger } from "@/lib/review-refresh-rules";

/*
 * Review pages keep themselves current without Realtime (Review page fixes, item 1; rules in
 * lib/review-refresh-rules.ts): on focus, when the tab becomes visible, every 45 seconds while it is
 * visible, and when an upload finishes in this tab. While the page holds unsaved edits or a bulk
 * action runs, it asks GET /api/review/stamp instead and shows a "New uploads – Refresh" notice.
 */

const UPLOAD_FINISHED = "almdam:upload-finished";

/** The open Review page's answer to "may the page refresh now?" (null: no Review page open). */
let holdCheck: (() => boolean) | null = null;

/**
 * An upload finished in this tab (UploadManager): fetch the page again so Review lists, counts, and
 * the header's Review badge are current. A Review page holding unsaved edits shows a notice instead.
 */
export function refreshAfterUpload(router: { refresh(): void }): void {
  if (holdCheck?.()) {
    window.dispatchEvent(new Event(UPLOAD_FINISHED));
    return;
  }
  router.refresh();
}

export function useReviewAutoRefresh({ stamp, latest, hold }: { stamp: string; latest: string | null; hold: boolean }) {
  const router = useRouter();
  const holdRef = useRef(hold);
  const stampRef = useRef(stamp);
  const latestRef = useRef(latest);
  const lastAt = useRef(0);
  const [notice, setNotice] = useState<string | null>(null);
  const [noticeStamp, setNoticeStamp] = useState(stamp);
  // A fresh page from the server answers the notice.
  if (noticeStamp !== stamp) {
    setNoticeStamp(stamp);
    setNotice(null);
  }

  useEffect(() => {
    holdRef.current = hold;
    stampRef.current = stamp;
    latestRef.current = latest;
  });

  useEffect(() => {
    lastAt.current = Date.now();
    const check = () => holdRef.current;
    holdCheck = check;
    let timer: number | null = null;
    let live = true;

    async function run(trigger: ReviewRefreshTrigger) {
      const decision = decideReviewRefresh({
        trigger,
        visible: document.visibilityState === "visible",
        hold: holdRef.current,
        now: Date.now(),
        lastAt: lastAt.current,
      });
      if (decision === "skip") return;
      lastAt.current = Date.now();
      if (decision === "refresh") {
        router.refresh();
        return;
      }
      try {
        const res = await fetch("/api/review/stamp", { cache: "no-store", credentials: "include" });
        if (!res.ok || !live) return;
        const data = (await res.json()) as { stamp?: string; latest?: string | null };
        if (data.stamp && data.stamp !== stampRef.current) {
          setNotice(reviewChangedNotice({ renderedLatest: latestRef.current, latest: data.latest ?? null }));
        }
      } catch {
        // Offline or signed out: the next check tries again.
      }
    }

    const start = () => {
      if (timer === null) timer = window.setInterval(() => void run("poll"), REVIEW_POLL_MS);
    };
    const stop = () => {
      if (timer !== null) window.clearInterval(timer);
      timer = null;
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        start();
        void run("visible");
      } else {
        stop();
      }
    };
    const onFocus = () => void run("focus");
    const onUpload = () => void run("upload");

    if (document.visibilityState === "visible") start();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", onFocus);
    window.addEventListener(UPLOAD_FINISHED, onUpload);
    return () => {
      live = false;
      stop();
      if (holdCheck === check) holdCheck = null;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener(UPLOAD_FINISHED, onUpload);
    };
  }, [router]);

  return {
    notice,
    refresh: () => {
      setNotice(null);
      lastAt.current = Date.now();
      router.refresh();
    },
  };
}
