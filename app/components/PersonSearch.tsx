"use client";

import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { ROLE_WORD } from "@/lib/access-grant-rules";
import type { AppRole } from "@/lib/auth-rules";
import { GUEST_SHARE_LINE } from "@/lib/guest-share-rules";

export type PersonOption = { id: string; email: string; name: string; role: AppRole };

/**
 * Type a name or email; pick one person from `searchUrl` (the server decides who is offered and
 * leaves out people already added). Guests are marked with what sharing gives them.
 */
export function PersonSearch({
  searchUrl,
  labelledBy,
  picked,
  exclude,
  disabled,
  onPick,
  placeholder = "Type a name or email",
}: {
  searchUrl: (query: string) => string;
  labelledBy: string;
  picked: PersonOption | null;
  exclude: readonly string[];
  disabled: boolean;
  onPick: (person: PersonOption | null) => void;
  placeholder?: string;
}) {
  const [text, setText] = useState("");
  const [results, setResults] = useState<PersonOption[]>([]);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  // People already added are left out of the results; a string so the effect does not rerun each render.
  const excludeKey = [...exclude].sort().join(",");

  useEffect(() => {
    const q = text.trim();
    if (!q || picked) return;
    const skip = new Set(excludeKey ? excludeKey.split(",") : []);
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetch(searchUrl(q), { signal: controller.signal })
        .then((res) => (res.ok ? res.json() : { people: [] }))
        .then((data: { people?: PersonOption[] }) => {
          setResults((data.people ?? []).filter((person) => !skip.has(person.id)));
          setActive(-1);
        })
        .catch(() => undefined);
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
    // searchUrl is rebuilt each render; the address it makes only changes with the text.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text, picked, excludeKey]);

  if (picked) {
    return (
      <div className="flex min-h-[2.25rem] items-center gap-2 rounded-md border border-border-strong bg-surface px-2 py-1 text-sm">
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium text-ink">{picked.name}</span>
          <span className="ml-2 text-xs text-ink-muted">
            {picked.email} · {ROLE_WORD[picked.role]}
          </span>
        </span>
        <button
          type="button"
          aria-label={`Clear ${picked.name}`}
          disabled={disabled}
          onClick={() => {
            onPick(null);
            setText("");
            window.setTimeout(() => inputRef.current?.focus(), 0);
          }}
          className="flex h-5 w-5 items-center justify-center rounded-full text-ink-muted hover:bg-border hover:text-ink"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>
    );
  }

  const shown = open && text.trim() ? results : [];
  const choose = (person: PersonOption) => {
    onPick(person);
    setResults([]);
    setActive(-1);
  };

  return (
    <div className="relative">
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-labelledby={labelledBy}
        aria-expanded={shown.length > 0}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={active >= 0 && shown[active] ? `${listId}-${active}` : undefined}
        value={text}
        disabled={disabled}
        placeholder={placeholder}
        className="field w-full"
        onChange={(e) => {
          setText(e.target.value);
          setOpen(true);
          if (!e.target.value.trim()) setResults([]);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && shown.length > 0) {
            e.preventDefault();
            setActive((i) => (i + 1) % shown.length);
          } else if (e.key === "ArrowUp" && shown.length > 0) {
            e.preventDefault();
            setActive((i) => (i <= 0 ? shown.length - 1 : i - 1));
          } else if (e.key === "Enter" && shown.length > 0) {
            e.preventDefault();
            choose(shown[active >= 0 ? active : 0]);
          } else if (e.key === "Escape" && shown.length > 0) {
            e.stopPropagation();
            setResults([]);
          }
        }}
      />
      {shown.length > 0 ? (
        <ul id={listId} role="listbox" className="absolute left-0 right-0 z-30 mt-1 max-h-60 overflow-auto rounded-md border border-border bg-surface py-1 shadow-pop">
          {shown.map((person, index) => (
            <li
              key={person.id}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              className={`cursor-pointer px-3 py-1.5 text-sm ${index === active ? "bg-subtle text-ink" : "text-ink"}`}
              onMouseDown={(e) => {
                e.preventDefault();
                choose(person);
              }}
            >
              {person.name}
              <span className="ml-2 text-xs text-ink-muted">
                {person.email} · {ROLE_WORD[person.role]}
              </span>
              {person.role === "guest" ? <span className="block text-xs text-ink-muted">{GUEST_SHARE_LINE}</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
