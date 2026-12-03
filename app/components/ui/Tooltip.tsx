"use client";

import {
  cloneElement,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactElement,
} from "react";
import { createPortal } from "react-dom";
import {
  TOOLTIP_CLOSE_GRACE_MS,
  placeTooltip,
  tooltipOpenDelay,
} from "@/lib/tooltip-timing";

type TriggerProps = {
  "aria-label"?: string;
  onPointerEnter?: (event: PointerEvent<HTMLElement>) => void;
  onPointerLeave?: (event: PointerEvent<HTMLElement>) => void;
  onPointerDown?: (event: PointerEvent<HTMLElement>) => void;
  onFocus?: (event: FocusEvent<HTMLElement>) => void;
  onBlur?: (event: FocusEvent<HTMLElement>) => void;
  onClick?: (event: MouseEvent<HTMLElement>) => void;
};

/** Shared across every tooltip on the page: one shows at a time, and neighbours skip the delay. */
let lastClosedAt = -Infinity;
let closeShowing: (() => void) | null = null;

const emptySubscribe = () => () => {};

/**
 * Tooltip for a control with no visible text (X2: tooltips only on icon-only controls). The label
 * is also the control's accessible name (aria-label), so the tip itself is not announced twice.
 * Hover opens after a short delay, keyboard focus opens at once; mouse leave, Esc, scroll,
 * pressing the control, or blur close it. Never uses the browser's title attribute.
 */
export function Tooltip({
  label,
  ariaLabel,
  children,
}: {
  label: string;
  /** Accessible name when it must say more than the tip (for example an unread count). */
  ariaLabel?: string;
  children: ReactElement<TriggerProps>;
}) {
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const anchorRef = useRef<HTMLElement | null>(null);
  const tipRef = useRef<HTMLSpanElement>(null);
  const openTimer = useRef(0);
  const closeTimer = useRef(0);
  const tipId = useId();

  const clearTimers = useCallback(() => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
  }, []);

  const hide = useCallback(() => {
    clearTimers();
    setOpen((was) => {
      if (was) lastClosedAt = performance.now();
      return false;
    });
    setPos(null);
  }, [clearTimers]);

  const show = useCallback(() => {
    clearTimers();
    if (closeShowing && closeShowing !== hide) closeShowing();
    closeShowing = hide;
    setOpen(true);
  }, [clearTimers, hide]);

  useEffect(
    () => () => {
      clearTimers();
      if (closeShowing === hide) closeShowing = null;
    },
    [clearTimers, hide],
  );

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") hide();
    }
    document.addEventListener("keydown", onKey, true);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      if (closeShowing === hide) closeShowing = null;
    };
  }, [open, hide]);

  useLayoutEffect(() => {
    if (!open) return;
    const anchor = anchorRef.current;
    const tip = tipRef.current;
    if (!anchor || !tip || !anchor.isConnected) return;
    const rect = anchor.getBoundingClientRect();
    const tipRect = tip.getBoundingClientRect();
    setPos(
      placeTooltip(rect, { width: tipRect.width, height: tipRect.height }, { width: window.innerWidth, height: window.innerHeight }),
    );
  }, [open]);

  const scheduleClose = () => {
    window.clearTimeout(openTimer.current);
    window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(hide, TOOLTIP_CLOSE_GRACE_MS);
  };

  const child = children.props;
  // These handlers only run on pointer and focus events, never during render; the compiler
  // cannot tell that through cloneElement.
  /* eslint-disable react-hooks/refs, react-hooks/purity */
  const trigger = cloneElement(children, {
    "aria-label": ariaLabel ?? label,
    onPointerEnter(event: PointerEvent<HTMLElement>) {
      child.onPointerEnter?.(event);
      if (event.pointerType === "touch") return;
      anchorRef.current = event.currentTarget;
      window.clearTimeout(closeTimer.current);
      if (open) return;
      const another = closeShowing !== null && closeShowing !== hide;
      const delay = tooltipOpenDelay(performance.now(), lastClosedAt, another);
      window.clearTimeout(openTimer.current);
      if (delay === 0) show();
      else openTimer.current = window.setTimeout(show, delay);
    },
    onPointerLeave(event: PointerEvent<HTMLElement>) {
      child.onPointerLeave?.(event);
      if (event.pointerType === "touch") return;
      scheduleClose();
    },
    onPointerDown(event: PointerEvent<HTMLElement>) {
      child.onPointerDown?.(event);
      hide();
    },
    onClick(event: MouseEvent<HTMLElement>) {
      child.onClick?.(event);
      hide();
    },
    onFocus(event: FocusEvent<HTMLElement>) {
      child.onFocus?.(event);
      // Keyboard focus only: a mouse click focuses the control too, but is not focus-visible.
      let keyboard = true;
      try {
        keyboard = event.currentTarget.matches(":focus-visible");
      } catch {
        /* very old browsers: treat focus as keyboard */
      }
      if (!keyboard) return;
      anchorRef.current = event.currentTarget;
      show();
    },
    onBlur(event: FocusEvent<HTMLElement>) {
      child.onBlur?.(event);
      hide();
    },
  });
  /* eslint-enable react-hooks/refs, react-hooks/purity */

  const tip =
    open && mounted
      ? createPortal(
          <span
            ref={tipRef}
            id={tipId}
            role="tooltip"
            aria-hidden
            style={{ position: "fixed", top: pos?.top ?? -9999, left: pos?.left ?? -9999, visibility: pos ? "visible" : "hidden" }}
            className="z-[90] whitespace-nowrap rounded-md bg-ink px-2 py-1 text-xs font-medium leading-4 text-surface shadow-pop"
            onPointerEnter={() => window.clearTimeout(closeTimer.current)}
            onPointerLeave={scheduleClose}
          >
            {label}
          </span>,
          document.body,
        )
      : null;

  return (
    <>
      {trigger}
      {tip}
    </>
  );
}
