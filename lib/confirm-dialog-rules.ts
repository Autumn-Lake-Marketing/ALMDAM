/**
 * ALMDAM's own confirm dialog (Oct 27, 2026, item 5). Pure: no DOM, so the keyboard rules are
 * tested without a browser; app/components/ui/ConfirmDialog.tsx draws the dialog.
 *
 * Every "are you sure?" and "leave without saving?" question is this in-app dialog, never the
 * browser's confirm(), alert(), or prompt() box ("assets.autumnlakemarketing.com says"). The only browser box
 * left is the one a browser shows by itself when a tab is closed or reloaded mid-upload
 * (beforeunload), which no page can replace.
 *
 * Keyboard: focus starts on the main button and stays inside the dialog (Tab and Shift+Tab wrap);
 * Enter presses the main button unless another button has focus; Escape cancels.
 */

export type ConfirmTone = "primary" | "danger";

export type ConfirmRequest = {
  title: string;
  /** One or two plain sentences under the title. */
  body?: string;
  /** The main button; "Continue" when not given. */
  confirmLabel?: string;
  cancelLabel?: string;
  /** "danger" for something that removes, revokes, or cannot be undone. */
  tone?: ConfirmTone;
};

export const CONFIRM_DEFAULT_LABEL = "Continue";
export const CANCEL_DEFAULT_LABEL = "Cancel";

/** The wording the dialog shows, defaults filled in. */
export function confirmWording(request: ConfirmRequest): Required<Omit<ConfirmRequest, "body">> & { body: string | null } {
  return {
    title: request.title.trim() || "Are you sure?",
    body: request.body?.trim() || null,
    confirmLabel: request.confirmLabel?.trim() || CONFIRM_DEFAULT_LABEL,
    cancelLabel: request.cancelLabel?.trim() || CANCEL_DEFAULT_LABEL,
    tone: request.tone ?? "primary",
  };
}

export type ConfirmKeyAction = "confirm" | "cancel" | "focus-first" | "focus-last" | null;

/**
 * What a key press inside the dialog does. `onCancelButton` / `onOtherButton`: focus is on the
 * Cancel button, or on a button that is neither (Enter then presses that button natively).
 * `atFirst` / `atLast`: focus is on the first or last focusable element (Tab wraps around).
 */
export function confirmKeyAction(input: {
  key: string;
  shiftKey: boolean;
  onCancelButton: boolean;
  onOtherButton: boolean;
  atFirst: boolean;
  atLast: boolean;
}): ConfirmKeyAction {
  if (input.key === "Escape") return "cancel";
  if (input.key === "Enter") return input.onCancelButton || input.onOtherButton ? null : "confirm";
  if (input.key === "Tab") {
    if (input.shiftKey && input.atFirst) return "focus-last";
    if (!input.shiftKey && input.atLast) return "focus-first";
  }
  return null;
}
