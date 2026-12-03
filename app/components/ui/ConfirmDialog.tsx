"use client";

import { useEffect, useId, useRef, useSyncExternalStore, type FormEvent, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { AlertTriangle } from "lucide-react";
import { confirmKeyAction, confirmWording, type ConfirmRequest } from "@/lib/confirm-dialog-rules";

export type { ConfirmRequest } from "@/lib/confirm-dialog-rules";

/**
 * ALMDAM's own confirm dialog (Oct 27, 2026, item 5), in place of the browser's confirm(). Call
 * `confirmDialog({ title, body, confirmLabel, tone })` from any client code; it resolves true when
 * the person presses the main button and false on Cancel, Escape, or a click outside. Requests
 * made while one is open wait their turn. `ConfirmHost` (mounted once, in the root layout) draws it.
 */

type Pending = { id: number; request: ConfirmRequest; resolve: (ok: boolean) => void };

let queue: Pending[] = [];
let nextId = 1;
let hosts = 0;
const listeners = new Set<() => void>();

function emit() {
  for (const listener of listeners) listener();
}

export function confirmDialog(request: ConfirmRequest): Promise<boolean> {
  if (typeof window === "undefined" || hosts === 0) return Promise.resolve(false);
  return new Promise<boolean>((resolve) => {
    queue = [...queue, { id: nextId++, request, resolve }];
    emit();
  });
}

function settle(id: number, ok: boolean) {
  const item = queue.find((entry) => entry.id === id);
  if (!item) return;
  queue = queue.filter((entry) => entry.id !== id);
  emit();
  item.resolve(ok);
}

const confirmedForms = new WeakSet<HTMLFormElement>();

/**
 * For a form's onSubmit: holds this submit, asks, and submits the form again with the same button
 * when the person agrees (the second submit goes through untouched). Works with server-action
 * forms: the action only runs on the confirmed submit.
 */
export function confirmBeforeSubmit(event: FormEvent<HTMLFormElement>, request: ConfirmRequest): void {
  const form = event.currentTarget;
  if (confirmedForms.has(form)) {
    confirmedForms.delete(form);
    return;
  }
  event.preventDefault();
  const submitter = (event.nativeEvent as SubmitEvent).submitter;
  void confirmDialog(request).then((ok) => {
    if (!ok || !form.isConnected) return;
    confirmedForms.add(form);
    form.requestSubmit(submitter instanceof HTMLButtonElement || submitter instanceof HTMLInputElement ? submitter : undefined);
  });
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

/** The dialog itself, without the queue (also rendered on its own in tests). */
export function ConfirmDialogView({
  request,
  onConfirm,
  onCancel,
}: {
  request: ConfirmRequest;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const wording = confirmWording(request);
  const titleId = useId();
  const bodyId = useId();
  const panelRef = useRef<HTMLDivElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    confirmRef.current?.focus();
    return () => {
      // Back to whatever had focus before (the button that asked), if it is still on the page.
      if (before && before.isConnected) before.focus();
    };
  }, []);

  function onKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const focusable = [...(panelRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])];
    const target = event.target as HTMLElement;
    const action = confirmKeyAction({
      key: event.key,
      shiftKey: event.shiftKey,
      onCancelButton: target === cancelRef.current,
      onOtherButton: target instanceof HTMLButtonElement && target !== confirmRef.current && target !== cancelRef.current,
      atFirst: focusable[0] === target || target === panelRef.current,
      atLast: focusable[focusable.length - 1] === target,
    });
    if (!action) return;
    event.preventDefault();
    event.stopPropagation();
    if (action === "confirm") onConfirm();
    else if (action === "cancel") onCancel();
    else if (action === "focus-first") focusable[0]?.focus();
    else focusable[focusable.length - 1]?.focus();
  }

  const danger = wording.tone === "danger";
  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-scrim/70 p-4 backdrop-blur-sm"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
    >
      <div
        ref={panelRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={wording.body ? bodyId : undefined}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="confirm-dialog w-full max-w-md space-y-4 rounded-xl border border-border bg-surface p-5 shadow-pop outline-none"
      >
        <div className="flex items-start gap-3">
          {danger ? (
            <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-status-rejected-bg text-status-rejected-fg">
              <AlertTriangle className="h-4 w-4" aria-hidden />
            </span>
          ) : null}
          <div className="min-w-0 space-y-2">
            <h2 id={titleId} className="text-lg font-semibold text-ink">
              {wording.title}
            </h2>
            {wording.body ? (
              <p id={bodyId} className="text-sm text-ink-muted">
                {wording.body}
              </p>
            ) : null}
          </div>
        </div>
        <div className="flex flex-wrap justify-end gap-2">
          <button ref={cancelRef} type="button" className="btn btn-secondary btn-sm" onClick={onCancel}>
            {wording.cancelLabel}
          </button>
          <button
            ref={confirmRef}
            type="button"
            className={`btn btn-sm ${danger ? "btn-danger-solid" : "btn-primary"}`}
            onClick={onConfirm}
          >
            {wording.confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Draws the first waiting confirm request. Mounted once, in the root layout. */
export function ConfirmHost() {
  const current = useSyncExternalStore(
    subscribe,
    () => queue[0] ?? null,
    () => null,
  );
  useEffect(() => {
    hosts += 1;
    return () => {
      hosts -= 1;
    };
  }, []);
  if (!current) return null;
  return createPortal(
    <ConfirmDialogView
      key={current.id}
      request={current.request}
      onConfirm={() => settle(current.id, true)}
      onCancel={() => settle(current.id, false)}
    />,
    document.body,
  );
}
