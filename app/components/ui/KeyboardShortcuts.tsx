"use client";

import { confirmLeaveIfUploading } from "@/app/components/UploadManager";
import { useEffect, useState } from "react";
import { safeLibraryReturnHref } from "@/lib/library-query";
import { isTypingTarget } from "@/lib/typing-target";

function isTyping(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return isTypingTarget({
    tagName: target.tagName,
    type: target instanceof HTMLInputElement ? target.type : null,
    isContentEditable: target.isContentEditable,
    role: target.getAttribute("role"),
  });
}

function cards(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>("[data-library-card]")];
}

function columnCount(list: HTMLElement[]): number {
  if (list.length === 0) return 1;
  const top = list[0].getBoundingClientRect().top;
  let count = 0;
  for (const card of list) {
    if (Math.abs(card.getBoundingClientRect().top - top) < 8) count += 1;
    else break;
  }
  return Math.max(1, count);
}

function focusCard(list: HTMLElement[], index: number): void {
  const next = list[index];
  if (!next) return;
  for (const card of list) card.removeAttribute("data-kbd-focus");
  next.setAttribute("data-kbd-focus", "true");
  next.focus({ preventScroll: false });
  next.scrollIntoView({ block: "nearest" });
}

// "/" (focus search) is left out on purpose: it is an undocumented convenience with no visible hint.
const HELP = [
  ["j / k or arrows", "Move between assets"],
  ["Enter", "Open the focused asset"],
  ["Esc", "Close the asset, or clear focus"],
  ["x", "Select or clear the focused asset"],
  ["Shift+click", "Select a range"],
  ["?", "Show these shortcuts"],
];

/** `/` focuses the Library search (never while typing in a field). Other keys move through the library when keyboard navigation is on. */
export function KeyboardShortcuts({ navigationEnabled = true }: { navigationEnabled?: boolean }) {
  const [help, setHelp] = useState(false);

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.metaKey || event.ctrlKey || event.altKey || event.defaultPrevented) return;
      if (event.key === "/" && !event.shiftKey) {
        if (isTyping(event.target)) return;
        // The page's own search box first (Library, Settings); else the header search (item 12).
        const input =
          document.querySelector<HTMLInputElement>("[data-search-input]") ??
          document.querySelector<HTMLInputElement>("[data-header-search-input]");
        if (!input) return;
        event.preventDefault();
        input.focus();
        input.select();
        return;
      }
      if (!navigationEnabled || isTyping(event.target)) return;
      if (event.key === "?" || (event.key === "/" && event.shiftKey)) {
        event.preventDefault();
        setHelp((open) => !open);
        return;
      }
      if (event.key === "Escape") {
        setHelp(false);
        const path = window.location.pathname;
        const onAsset = path.startsWith("/assets/") || path.startsWith("/branding/");
        const from = new URLSearchParams(window.location.search).get("from");
        if (onAsset && from) {
          event.preventDefault();
          void confirmLeaveIfUploading().then((ok) => {
            if (ok) window.location.assign(safeLibraryReturnHref(from));
          });
          return;
        }
        const current = cards().find((card) => card.getAttribute("data-kbd-focus") === "true");
        if (current && !document.querySelector("[role='menu']")) {
          event.preventDefault();
          current.removeAttribute("data-kbd-focus");
          current.blur();
          window.dispatchEvent(new CustomEvent("almdam-clear-selection"));
        }
        return;
      }
      const list = cards();
      if (list.length === 0) return;
      const index = list.findIndex((card) => card.getAttribute("data-kbd-focus") === "true");
      if (event.key === "Enter" && index >= 0) {
        const link = list[index].querySelector<HTMLAnchorElement>("a[href]");
        if (!link) return;
        event.preventDefault();
        link.click();
        return;
      }
      if (event.key === "x" && index >= 0 && !event.shiftKey) {
        const box = list[index].querySelector<HTMLInputElement>("[data-select-asset]");
        if (!box) return;
        event.preventDefault();
        box.click();
        return;
      }
      const cols = columnCount(list);
      let delta = 0;
      if (event.key === "ArrowRight" || event.key === "j") delta = 1;
      else if (event.key === "ArrowLeft" || event.key === "k") delta = -1;
      else if (event.key === "ArrowDown") delta = cols;
      else if (event.key === "ArrowUp") delta = -cols;
      else return;
      event.preventDefault();
      const start = index < 0 ? (delta > 0 ? 0 : list.length - 1) : index + delta;
      const next = Math.max(0, Math.min(list.length - 1, start));
      focusCard(list, next);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [navigationEnabled]);

  if (!help) return null;
  return (
    <div className="fixed bottom-6 right-[calc(1.5rem_+_var(--upload-rail-w,0px))] z-50 w-72 rounded-lg border border-border bg-surface p-4 text-sm shadow-pop" role="dialog" aria-label="Keyboard shortcuts">
      <div className="mb-2 flex items-center justify-between">
        <p className="font-semibold text-ink">Shortcuts</p>
        <button type="button" className="text-xs text-ink-muted hover:text-ink" onClick={() => setHelp(false)}>
          Close
        </button>
      </div>
      <ul className="space-y-1.5">
        {HELP.map(([key, label]) => (
          <li key={key} className="flex items-baseline justify-between gap-3">
            <span className="text-ink-muted">{label}</span>
            <kbd className="kbd shrink-0">{key}</kbd>
          </li>
        ))}
      </ul>
    </div>
  );
}
