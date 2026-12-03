"use client";

import { useEffect, useId, useRef, useState } from "react";
import { X } from "lucide-react";
import { creatorKey, MAX_CREATORS, parseCreatorList, type AssetCreator } from "@/lib/creator-rules";

/** The list a form sends: app users by id, everyone else by name (and email when typed). */
export function creatorPayload(creators: readonly AssetCreator[]) {
  return creators.map((c) => (c.user_id ? { user_id: c.user_id, name: c.name } : { name: c.name, email: c.email }));
}

function keyOf(c: AssetCreator): string {
  return creatorKey({ userId: c.user_id, email: c.email, name: c.name });
}

type Suggestion = AssetCreator & { match?: "exact" | "close" };

/** Accounts the typed text looks like, best first (the server marks them; lib/creator-merge-rules.ts). */
function lookAlike(suggestions: readonly Suggestion[]): Suggestion | null {
  return suggestions.find((s) => s.user_id && s.match === "exact") ?? suggestions.find((s) => s.user_id && s.match) ?? null;
}

async function fetchSuggestions(q: string, signal?: AbortSignal): Promise<Suggestion[]> {
  const res = await fetch(`/api/creators?q=${encodeURIComponent(q)}`, { signal, credentials: "include" });
  if (!res.ok) return [];
  const data = (await res.json()) as { suggestions?: Suggestion[] };
  return data.suggestions ?? [];
}

/** Typed text as a Creator: `Name <email>`, an email, or a name for someone outside ALMDAM. */
function fromText(text: string): AssetCreator | null {
  const parsed = parseCreatorList([text]);
  if (!parsed.ok) return null;
  const [draft] = parsed.creators;
  return { user_id: null, name: draft.name, email: draft.email };
}

/**
 * "Who made this?": one or more people. Suggests ALMDAM users and names typed before; Enter adds
 * the highlighted suggestion, or the typed text as a name. Backspace on an empty field removes the
 * last person. When a typed name looks like an ALMDAM account ("ari" for Ari Winters), the picker
 * says so under the field and offers the account instead, so one person is not credited twice.
 */
export function CreatorPicker({
  value,
  onChange,
  disabled = false,
  labelledBy,
}: {
  value: readonly AssetCreator[];
  onChange: (next: AssetCreator[]) => void;
  disabled?: boolean;
  labelledBy?: string;
}) {
  const [text, setText] = useState("");
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [hint, setHint] = useState<{ typed: AssetCreator; account: Suggestion } | null>(null);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const full = value.length >= MAX_CREATORS;

  useEffect(() => {
    const q = text.trim();
    if (!q) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      fetchSuggestions(q, controller.signal)
        .then((list) => {
          const have = new Set(value.map(keyOf));
          setSuggestions(list.filter((s) => !have.has(keyOf(s))));
          setActive(-1);
        })
        .catch(() => undefined);
    }, 200);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [text, value]);

  function add(creator: AssetCreator | null) {
    if (!creator || full) return;
    const key = keyOf(creator);
    if (!value.some((c) => keyOf(c) === key)) onChange([...value, creator]);
    setText("");
    const loaded = suggestions;
    setSuggestions([]);
    setActive(-1);
    if (creator.user_id) {
      setHint(null);
    } else if (!creator.email) {
      // A typed name: does it look like someone with an account? Use what is loaded, else ask.
      const offer = (list: readonly Suggestion[]) => {
        const account = lookAlike(list);
        setHint(account ? { typed: creator, account } : null);
      };
      if (lookAlike(loaded)) offer(loaded);
      else fetchSuggestions(creator.name).then(offer).catch(() => undefined);
    }
  }

  // The hint is about one typed entry; it goes once that entry is removed or the account is in.
  const hintShown =
    hint &&
    value.some((c) => keyOf(c) === keyOf(hint.typed)) &&
    !value.some((c) => c.user_id && c.user_id === hint.account.user_id)
      ? hint
      : null;

  function switchToAccount() {
    if (!hintShown) return;
    const typedKey = keyOf(hintShown.typed);
    const account: AssetCreator = { user_id: hintShown.account.user_id, name: hintShown.account.name, email: hintShown.account.email };
    onChange(value.map((c) => (keyOf(c) === typedKey ? account : c)));
    setHint(null);
  }

  const shown = open && text.trim() ? suggestions : [];

  return (
    <div className="relative mt-1">
      <div className="flex min-h-[2.25rem] flex-wrap items-center gap-1 rounded-md border border-border-strong bg-surface px-2 py-1 focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus">
        {value.map((creator) => (
          <span
            key={keyOf(creator)}
            className="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-subtle py-0.5 pl-2 pr-1 text-xs font-medium text-ink"
          >
            <span className="truncate">{creator.name}</span>
            <button
              type="button"
              aria-label={`Remove ${creator.name}`}
              disabled={disabled}
              onClick={() => onChange(value.filter((c) => keyOf(c) !== keyOf(creator)))}
              className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-border hover:text-ink"
            >
              <X className="h-3 w-3" aria-hidden />
            </button>
          </span>
        ))}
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
          disabled={disabled || full}
          onChange={(e) => {
            setText(e.target.value);
            setOpen(true);
            if (!e.target.value.trim()) setSuggestions([]);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => {
            setOpen(false);
            if (text.trim()) add(fromText(text));
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" && shown.length > 0) {
              e.preventDefault();
              setActive((i) => (i + 1) % shown.length);
            } else if (e.key === "ArrowUp" && shown.length > 0) {
              e.preventDefault();
              setActive((i) => (i <= 0 ? shown.length - 1 : i - 1));
            } else if (e.key === "Enter" || e.key === "," || e.key === ";") {
              if (!text.trim() && e.key === "Enter") return;
              e.preventDefault();
              e.stopPropagation();
              add(active >= 0 && shown[active] ? shown[active] : fromText(text));
            } else if (e.key === "Escape" && shown.length > 0) {
              e.stopPropagation();
              setSuggestions([]);
            } else if (e.key === "Backspace" && text === "" && value.length > 0) {
              onChange(value.slice(0, -1));
            }
          }}
          placeholder={value.length === 0 ? "Type a name or email, Enter" : ""}
          className="min-w-[10rem] flex-1 bg-transparent py-0.5 text-sm outline-none ring-0 focus:outline-none focus-visible:outline-none!"
        />
      </div>
      {shown.length > 0 ? (
        <ul id={listId} role="listbox" className="absolute left-0 right-0 z-30 mt-1 max-h-60 overflow-auto rounded-md border border-border bg-surface py-1 shadow-pop">
          {shown.map((s, index) => (
            <li
              key={keyOf(s)}
              id={`${listId}-${index}`}
              role="option"
              aria-selected={index === active}
              className={`cursor-pointer px-3 py-1.5 text-sm ${index === active ? "bg-subtle text-ink" : "text-ink"}`}
              onMouseDown={(e) => {
                e.preventDefault();
                add(s);
                inputRef.current?.focus();
              }}
            >
              {s.name}
              {s.user_id ? <span className="ml-2 text-xs text-ink-muted">ALMDAM user</span> : null}
              {s.user_id && s.match ? <span className="ml-2 text-xs font-medium text-primary-strong">Looks like what you typed</span> : null}
            </li>
          ))}
        </ul>
      ) : null}
      {hintShown ? (
        <div className="mt-1.5 flex flex-wrap items-center gap-2 rounded-md bg-primary-tint px-2.5 py-1.5 text-xs text-ink" role="status">
          <span>
            “{hintShown.typed.name}” looks like <span className="font-semibold">{hintShown.account.name}</span>, who has an ALMDAM
            account.
          </span>
          <button type="button" onClick={switchToAccount} disabled={disabled} className="btn btn-secondary btn-xs">
            Use {hintShown.account.name}
          </button>
          <button type="button" onClick={() => setHint(null)} className="text-xs font-medium text-ink-muted underline underline-offset-2 hover:text-ink">
            Keep “{hintShown.typed.name}”
          </button>
        </div>
      ) : null}
    </div>
  );
}
