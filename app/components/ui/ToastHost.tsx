"use client";

import { useEffect, useState } from "react";

type ToastDetail = {
  text: string;
  actionLabel?: string;
  ttlMs?: number;
  tone?: "ok" | "danger";
};

type ToastItem = ToastDetail & { id: number; action?: () => void };

const EVENT = "almdam-toast";
/** How long the toast takes to fade out (`.toast-motion[data-leaving]` in app/globals.css). */
const TOAST_LEAVE_MS = 140;

export function showToast(detail: ToastDetail & { action?: () => void }): void {
  window.dispatchEvent(new CustomEvent(EVENT, { detail }));
}

export function ToastHost() {
  const [toast, setToast] = useState<ToastItem | null>(null);
  /** The toast on its way out (a short fade; item 15), then removed. */
  const [leaving, setLeaving] = useState<number | null>(null);

  useEffect(() => {
    function onToast(event: Event) {
      const detail = (event as CustomEvent<ToastItem>).detail;
      if (!detail?.text) return;
      const id = Date.now();
      setToast({ ...detail, id });
      setLeaving(null);
      window.setTimeout(() => {
        setLeaving(id);
        window.setTimeout(() => {
          setToast((current) => (current?.id === id ? null : current));
        }, TOAST_LEAVE_MS);
      }, detail.ttlMs ?? 4000);
    }
    window.addEventListener(EVENT, onToast);
    return () => window.removeEventListener(EVENT, onToast);
  }, []);

  if (!toast) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-leaving={leaving === toast.id ? "" : undefined}
      className="toast-motion fixed bottom-36 left-[calc((100%_-_var(--upload-rail-w,0px))/2)] z-50 flex -translate-x-1/2 items-center gap-3 rounded-lg border border-border bg-surface px-4 py-3 text-sm text-ink shadow-pop"
    >
      <p className={toast.tone === "danger" ? "text-danger" : undefined}>{toast.text}</p>
      {toast.actionLabel && toast.action ? (
        <button
          type="button"
          className="font-semibold text-primary-strong hover:underline"
          onClick={() => {
            const run = toast.action;
            setToast(null);
            run?.();
          }}
        >
          {toast.actionLabel}
        </button>
      ) : null}
    </div>
  );
}
