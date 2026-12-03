"use client";

import { confirmDialog } from "@/app/components/ui/ConfirmDialog";

let formDirty = false;

/** Search and other non-link navigation can ask before leaving a dirty section. */
export function settingsFormIsDirty(): boolean {
  return formDirty;
}

export function setSettingsFormDirty(dirty: boolean): void {
  formDirty = dirty;
}

/** "Leave without saving?" in ALMDAM's own dialog (item 5); true when the person chooses to leave. */
export function confirmLeaveSettings(): Promise<boolean> {
  return confirmDialog({
    title: "Leave without saving?",
    body: "You have unsaved changes in this section. They are lost if you leave now.",
    confirmLabel: "Leave without saving",
    cancelLabel: "Stay",
    tone: "danger",
  });
}
