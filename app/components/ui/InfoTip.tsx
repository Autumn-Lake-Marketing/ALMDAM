"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { Info } from "lucide-react";
import { helpArticle } from "@/lib/help-content";

type TipSnap = { key: string | null; pinned: boolean };

let tipSnap: TipSnap = { key: null, pinned: false };
const tipListeners = new Set<() => void>();

function emitTip(next: TipSnap) {
  if (tipSnap.key === next.key && tipSnap.pinned === next.pinned) return;
  tipSnap = next;
  tipListeners.forEach((listener) => listener());
}

function subscribeTip(listener: () => void) {
  tipListeners.add(listener);
  return () => tipListeners.delete(listener);
}

function useTipSnap(): TipSnap {
  return useSyncExternalStore(subscribeTip, () => tipSnap, () => tipSnap);
}

const emptySubscribe = () => () => {};

function useMounted() {
  return useSyncExternalStore(emptySubscribe, () => true, () => false);
}

/** One info tip at a time. Hover opens; click pins; the popover is portaled so cards cannot clip it. */
export function InfoTip({ id, label = "About this" }: { id: string; label?: string }) {
  const article = helpArticle(id);
  const key = useId();
  const snap = useTipSnap();
  const mounted = useMounted();
  const open = snap.key === key;
  const pinned = open && snap.pinned;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const closeTimer = useRef(0);
  const pointerKind = useRef<string>("mouse");
  const tipId = useId();
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);

  const clearClose = useCallback(() => {
    window.clearTimeout(closeTimer.current);
  }, []);

  const scheduleClose = useCallback(() => {
    clearClose();
    closeTimer.current = window.setTimeout(() => {
      if (tipSnap.key === key && !tipSnap.pinned) emitTip({ key: null, pinned: false });
    }, 150);
  }, [clearClose, key]);

  const close = useCallback(() => {
    clearClose();
    if (tipSnap.key === key) emitTip({ key: null, pinned: false });
  }, [clearClose, key]);

  useEffect(() => () => clearClose(), [clearClose]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      close();
    }
    function onPointer(event: PointerEvent) {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (buttonRef.current?.contains(target) || tipRef.current?.contains(target)) return;
      close();
    }
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open, close]);

  useLayoutEffect(() => {
    if (!open) return;
    function place() {
      const button = buttonRef.current;
      const tip = tipRef.current;
      if (!button || !tip) return;
      const rect = button.getBoundingClientRect();
      const tipRect = tip.getBoundingClientRect();
      const margin = 8;
      const width = Math.min(288, window.innerWidth - margin * 2);
      let left = rect.left;
      if (left + width > window.innerWidth - margin) left = window.innerWidth - margin - width;
      if (left < margin) left = margin;
      let top = rect.bottom + 6;
      if (top + tipRect.height > window.innerHeight - margin) {
        const above = rect.top - tipRect.height - 6;
        if (above >= margin) top = above;
      }
      setPos({ top, left, width });
    }
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open]);

  if (!article) return null;

  function openHover() {
    clearClose();
    emitTip({ key, pinned: false });
  }

  function onClick() {
    if (pointerKind.current === "touch") {
      if (open) close();
      else emitTip({ key, pinned: true });
      return;
    }
    if (open && pinned) close();
    else emitTip({ key, pinned: true });
  }

  const tip =
    open && mounted
      ? createPortal(
          <span
            ref={tipRef}
            id={tipId}
            role="tooltip"
            style={{
              position: "fixed",
              top: pos?.top ?? -9999,
              left: pos?.left ?? 0,
              width: pos?.width ?? "18rem",
              maxWidth: "18rem",
            }}
            className="z-[80] rounded-md border border-border bg-surface p-3 text-left text-sm font-normal normal-case text-ink shadow-pop"
            onPointerEnter={(event) => {
              if (event.pointerType === "mouse") clearClose();
            }}
            onPointerLeave={(event) => {
              if (event.pointerType === "mouse") scheduleClose();
            }}
          >
            <span className="block leading-snug">{article.popover}</span>
            <a
              href={`/help#${article.id}`}
              target="_blank"
              rel="noopener"
              className="link mt-2 inline-flex text-xs"
            >
              Learn more
            </a>
          </span>,
          document.body,
        )
      : null;

  return (
    <span className="relative inline-flex align-middle">
      <button
        ref={buttonRef}
        type="button"
        className="inline-flex h-5 w-5 items-center justify-center rounded text-ink-muted hover:bg-subtle hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? tipId : undefined}
        onPointerDown={(event) => {
          pointerKind.current = event.pointerType;
        }}
        onClick={onClick}
        onPointerEnter={(event) => {
          if (event.pointerType === "mouse") openHover();
        }}
        onPointerLeave={(event) => {
          if (event.pointerType === "mouse") scheduleClose();
        }}
        onFocus={() => {
          if (pointerKind.current !== "touch") openHover();
        }}
        onBlur={(event) => {
          if (pinned) return;
          const next = event.relatedTarget;
          if (next instanceof Node && tipRef.current?.contains(next)) return;
          close();
        }}
      >
        <Info className="h-3.5 w-3.5" aria-hidden />
      </button>
      {tip}
    </span>
  );
}
