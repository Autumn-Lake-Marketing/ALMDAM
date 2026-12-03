"use client";

import { useEffect, useId, useRef, useSyncExternalStore, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { X } from "lucide-react";
import { Tooltip } from "@/app/components/ui/Tooltip";

const emptySubscribe = () => () => {};
const FOCUSABLE =
  'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * A dialog over the page (batch 10-28: the Share dialog and Request access): labelled by its title,
 * focus moves in when it opens and is kept inside (Tab wraps), Escape or a click on the backdrop
 * closes it, and focus goes back to what had it. Under the md breakpoint it fills the width.
 */
export function Modal({
  title,
  description,
  onClose,
  children,
  wide = false,
}: {
  title: string;
  description?: ReactNode;
  onClose: () => void;
  children: ReactNode;
  /** 40rem instead of 32rem. */
  wide?: boolean;
}) {
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const titleId = useId();
  const descriptionId = useId();
  const boxRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  useEffect(() => {
    closeRef.current = onClose;
  });

  useEffect(() => {
    if (!mounted) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const box = boxRef.current;
    const first = box?.querySelector<HTMLElement>("[data-autofocus]") ?? box?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? box)?.focus();
    function onKey(event: KeyboardEvent) {
      // A dialog opened on top (ALMDAM's confirm box) handles its own keys.
      if (box && event.target instanceof Node && !box.contains(event.target) && event.target !== document.body) return;
      if (event.key === "Escape") {
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab" || !box) return;
      const items = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      if (items.length === 0) return;
      const head = items[0];
      const tail = items[items.length - 1];
      if (event.shiftKey && document.activeElement === head) {
        event.preventDefault();
        tail.focus();
      } else if (!event.shiftKey && document.activeElement === tail) {
        event.preventDefault();
        head.focus();
      }
    }
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      if (before?.isConnected) before.focus();
    };
  }, [mounted]);

  if (!mounted) return null;
  return createPortal(
    <div
      className="overlay-motion fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-scrim/40 p-3 sm:items-center sm:p-4"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={boxRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        tabIndex={-1}
        className={`overlay-panel-motion card my-6 w-full ${wide ? "max-w-2xl" : "max-w-lg"} p-5 shadow-pop outline-none`}
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id={titleId} className="text-lg font-semibold text-ink">
              {title}
            </h2>
            {description ? (
              <div id={descriptionId} className="mt-0.5 text-sm text-ink-muted">
                {description}
              </div>
            ) : null}
          </div>
          <Tooltip label="Close">
            <button type="button" className="btn btn-ghost btn-sm -mr-2 -mt-1 shrink-0" onClick={onClose}>
              <X aria-hidden />
            </button>
          </Tooltip>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}
