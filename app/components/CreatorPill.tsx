"use client";

import { useEffect, useId, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import Link from "next/link";
import { Copy, Search } from "lucide-react";
import { nameInitials } from "@/lib/account-name";
import { isSystemCreatorName } from "@/lib/creator-merge-rules";
import { useDismiss } from "@/app/components/ui/useDismiss";

/**
 * One Creator in File details: initials and the display name, opening a small card with who it is
 * and what to do next. Only the display name is drawn, never an email, whoever is looking.
 * The card hangs from the nearest positioned parent (the Creator row), so it stays on a phone screen.
 */
export function CreatorPill({ name, account = null }: { name: string; account?: boolean | null }) {
  const [open, setOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const titleId = useId();
  const system = isSystemCreatorName(name);
  const kind = system ? "Recorded by ALMDAM" : account == null ? null : account ? "ALMDAM user" : "Not an ALMDAM user";

  function close() {
    setOpen(false);
    setCopied(false);
  }
  useDismiss(ref, open, close);
  useEffect(() => {
    if (open) panelRef.current?.querySelector<HTMLElement>("a, button")?.focus();
  }, [open]);

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape" && open) {
      close();
      buttonRef.current?.focus();
    }
  }

  function onBlur(event: FocusEvent) {
    const next = event.relatedTarget;
    if (next instanceof Node && !ref.current?.contains(next)) close();
  }

  async function copyName() {
    try {
      await navigator.clipboard.writeText(name);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <span ref={ref} className="inline-flex" onKeyDown={onKeyDown} onBlur={onBlur}>
      <button
        ref={buttonRef}
        type="button"
        className="creator-pill"
        data-creator-pill=""
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => (open ? close() : setOpen(true))}
      >
        <CreatorAvatar name={name} />
        <span className="min-w-0 truncate">{name}</span>
      </button>
      {open ? (
        <div
          ref={panelRef}
          id={panelId}
          role="dialog"
          aria-labelledby={titleId}
          className="card absolute right-0 top-full z-30 mt-1.5 w-64 max-w-[calc(100vw-2rem)] p-3 text-left shadow-pop sm:left-0 sm:right-auto"
        >
          <div className="flex min-w-0 items-center gap-3">
            <CreatorAvatar name={name} large />
            <div className="min-w-0">
              <p id={titleId} className="truncate text-sm font-semibold text-ink">
                {name}
              </p>
              {kind ? <p className="text-xs text-ink-muted">{kind}</p> : null}
            </div>
          </div>
          <div className="mt-3 flex flex-col gap-0.5 border-t border-border pt-2">
            {system ? null : (
              <Link href={`/?q=${encodeURIComponent(name)}`} className="btn btn-ghost btn-sm justify-start text-ink">
                <Search aria-hidden />
                <span className="truncate">Find files by {name}</span>
              </Link>
            )}
            <button type="button" className="btn btn-ghost btn-sm justify-start text-ink" onClick={() => void copyName()}>
              <Copy aria-hidden />
              {copied ? "Copied" : "Copy name"}
            </button>
            <span className="sr-only" role="status">
              {copied ? "Name copied" : ""}
            </span>
          </div>
        </div>
      ) : null}
    </span>
  );
}

function CreatorAvatar({ name, large = false }: { name: string; large?: boolean }) {
  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center rounded-full bg-secondary-tint font-semibold text-secondary ${
        large ? "h-9 w-9 text-sm" : "h-5 w-5 text-[10px]"
      }`}
      aria-hidden
    >
      {nameInitials(name)}
    </span>
  );
}
