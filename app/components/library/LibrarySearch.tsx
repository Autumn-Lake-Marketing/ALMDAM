"use client";

import { useCallback, useEffect, useId, useReducer, useRef, useState, useSyncExternalStore } from "react";
import { History, Search, TrendingUp, UserRound } from "lucide-react";
import { SearchSparkIcon } from "@/app/components/ui/SearchSparkIcon";
import { STRIP_CLOSED, stripOpen, stripReducer } from "@/lib/search-strip-rules";
import { SUGGESTION_KIND_LABEL, isSuggestionKind, type SuggestionKind } from "@/lib/search-suggest-rules";
import {
  PLACEHOLDER_FADE_MS,
  PLACEHOLDER_HOLD_MS,
  nextPlaceholderIndex,
  placeholderList,
  placeholderRotates,
} from "@/lib/search-placeholder-rules";

type SuggestItem = { text: string; kind: SuggestionKind | null };

/** Reads the suggest API: `items` (words and what each is), else the plain `suggestions` list. */
function suggestItems(data: { suggestions?: unknown; items?: unknown }): SuggestItem[] {
  if (Array.isArray(data.items)) {
    return data.items.flatMap((item): SuggestItem[] => {
      if (!item || typeof item !== "object") return [];
      const { text, kind } = item as { text?: unknown; kind?: unknown };
      return typeof text === "string" ? [{ text, kind: isSuggestionKind(kind) ? kind : null }] : [];
    });
  }
  if (!Array.isArray(data.suggestions)) return [];
  return data.suggestions.filter((text): text is string => typeof text === "string").map((text) => ({ text, kind: null }));
}

/** Wait this long after a keystroke before asking for suggestions. */
const SUGGEST_DELAY_MS = 120;

async function fetchSuggestions(q: string, signal: AbortSignal): Promise<SuggestItem[]> {
  const res = await fetch(`/api/search/suggest?q=${encodeURIComponent(q)}`, { signal });
  if (!res.ok) return [];
  return suggestItems((await res.json()) as { suggestions?: unknown; items?: unknown }).slice(0, 3);
}

/** Bold the part of a suggestion that completes what was typed (or nothing when it matched mid-word). */
function Completion({ text, typed }: { text: string; typed: string }) {
  const needle = typed.trim().toLowerCase();
  const at = needle ? text.toLowerCase().indexOf(needle) : -1;
  if (at < 0) return <span className="truncate">{text}</span>;
  return (
    <span className="truncate">
      {text.slice(0, at) ? <mark>{text.slice(0, at)}</mark> : null}
      {text.slice(at, at + needle.length)}
      {text.slice(at + needle.length) ? <mark>{text.slice(at + needle.length)}</mark> : null}
    </span>
  );
}

function KindIcon({ kind }: { kind: SuggestionKind | null }) {
  const className = "h-4 w-4 shrink-0 text-ink-faint";
  if (kind === "recent") return <History className={className} aria-hidden />;
  if (kind === "popular") return <TrendingUp className={className} aria-hidden />;
  if (kind === "creator") return <UserRound className={className} aria-hidden />;
  return <Search className={className} aria-hidden />;
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function subscribeReducedMotion(onChange: () => void): () => void {
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function subscribeVisibility(onChange: () => void): () => void {
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

/** True while the person prefers reduced motion (false on the server, so nothing moves before hydration). */
function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribeReducedMotion, () => window.matchMedia(REDUCED_MOTION).matches, () => false);
}

/** True while the tab is hidden. */
function useTabHidden(): boolean {
  return useSyncExternalStore(subscribeVisibility, () => document.visibilityState === "hidden", () => false);
}

/**
 * Example searches cycling in the empty bar (item 5): each stays PLACEHOLDER_HOLD_MS, then fades out
 * and the next fades in. Paused while the bar has focus or text and while the tab is hidden; with
 * reduced motion the first one (the plain instruction) just stays.
 */
function useRotatingPlaceholder(smart: boolean, empty: boolean, focused: boolean) {
  const list = placeholderList(smart);
  const reducedMotion = useReducedMotion();
  const [state, setState] = useState({ index: 0, shown: true });
  const hidden = useTabHidden();
  const rotates = placeholderRotates({ empty, focused, hidden, reducedMotion });
  useEffect(() => {
    if (!rotates) return;
    let fade = 0;
    const hold = window.setInterval(() => {
      setState((current) => ({ ...current, shown: false }));
      fade = window.setTimeout(() => {
        setState((current) => ({ index: nextPlaceholderIndex(current.index, list.length), shown: true }));
      }, PLACEHOLDER_FADE_MS);
    }, PLACEHOLDER_HOLD_MS);
    return () => {
      window.clearInterval(hold);
      window.clearTimeout(fade);
      // A pause mid-fade leaves the current example showing, never a blank bar.
      setState((current) => (current.shown ? current : { ...current, shown: true }));
    };
  }, [rotates, list.length]);
  const index = reducedMotion ? 0 : state.index % list.length;
  return { text: list[index], first: list[0], shown: reducedMotion || state.shown };
}

/**
 * The Library search bar.
 *
 * S3  Suggestions (text completions, at most three) appear after typing: the person's recent
 *     searches (at most two of the three while real matches remain), popular searches, and file
 *     names, tags, and creators, each labelled with which it is.
 *     Clicking back into the bar opens them again (item 2): suggestions for the words already there,
 *     or, with nothing typed, up to three of the person's recent searches (item 3: only ones worth
 *     repeating; no junk, gibberish, half-typed words, duplicates, or searches that found nothing).
 * S4  A press outside closes them; Esc closes them and typing again reopens; Enter runs the
 *     search (or the suggestion picked with the arrow keys); picking a suggestion fills the bar
 *     and runs it.
 * S5  They sit in the page flow under the bar and push the gallery down on the shared layout
 *     curve (X3), never over it. Once open, the strip keeps a constant three-line height while there
 *     is text, so the gallery does not bounce as suggestions change. Clearing the text closes the
 *     suggestions at once (recent searches show instead, if there are any)
 *     (lib/search-strip-rules.ts).
 * S7  A magnifying glass with a small star says search understands descriptions (signal only);
 *     since batch 10-29b (item 1) it is the bar's own Search button (SearchSparkIcon), there is no
 *     separate button beside the bar, and the suggestions sit in a dropdown-style panel like the
 *     header search's (item 2).
 *     The empty bar's placeholder cycles through example searches (item 5,
 *     lib/search-placeholder-rules.ts).
 */
export function LibrarySearch({
  value,
  smart,
  onType,
  onSubmit,
  onPick,
}: {
  value: string;
  /** Smart search is on: show the AI indicator and the "describe" placeholder. */
  smart: boolean;
  onType: (value: string) => void;
  onSubmit: () => void;
  onPick: (text: string) => void;
}) {
  const listId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  // The strip opens once suggestions (or recent searches) arrive, and stays until blur, Esc, Enter,
  // a pick, or the text is cleared.
  const [strip, dispatch] = useReducer(stripReducer, STRIP_CLOSED);
  const [found, setFound] = useState<{ q: string; items: SuggestItem[] }>({ q: "", items: [] });
  const [recents, setRecents] = useState<SuggestItem[]>([]);
  const [active, setActive] = useState(-1);
  const [focused, setFocused] = useState(false);
  const typedRef = useRef(false);
  const requestRef = useRef<AbortController | null>(null);

  const q = value.trim();
  // While new suggestions load the last ones stay, so the strip does not flicker.
  const items = q ? found.items : recents;
  const open = stripOpen(strip, value, recents.length);
  const placeholder = useRotatingPlaceholder(smart, value === "", focused);

  /** Asks for suggestions for `text` (recent searches when empty) and opens the strip if the bar still has focus. */
  const load = useCallback((text: string) => {
    requestRef.current?.abort();
    const ac = new AbortController();
    requestRef.current = ac;
    void fetchSuggestions(text, ac.signal)
      .then((next) => {
        if (ac.signal.aborted) return;
        if (text) setFound({ q: text, items: next });
        else setRecents(next);
        setActive(-1);
        if (document.activeElement === inputRef.current) dispatch({ type: "suggestions", count: next.length });
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    if (!typedRef.current || !q) return;
    const timer = window.setTimeout(() => load(q), SUGGEST_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [q, load]);

  useEffect(() => () => requestRef.current?.abort(), []);

  function close() {
    dispatch({ type: "close" });
    setActive(-1);
    typedRef.current = false;
  }

  function pick(text: string) {
    close();
    setFound({ q: text.trim(), items: [] });
    onPick(text);
  }

  return (
    <div>
      <div className="relative">
        <label htmlFor="library-search" className="sr-only">
          Search assets
        </label>
        {/* One bar (batch 10-29b, item 1): the icon is the bar's Search button; Enter works too. */}
        <button
          type="submit"
          aria-label="Search"
          className="library-search-icon absolute left-1.5 top-1/2 z-10 flex h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full"
        >
          <SearchSparkIcon sparkle={smart} className="h-5 w-5" />
        </button>
        {value === "" ? (
          <span
            aria-hidden
            data-search-placeholder
            data-shown={placeholder.shown ? "true" : "false"}
            className="search-placeholder pointer-events-none absolute inset-y-0 left-12 right-5 flex items-center truncate text-base text-ink-faint"
          >
            {placeholder.text}
          </span>
        ) : null}
        <input
          ref={inputRef}
          id="library-search"
          type="search"
          data-search-input
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listId}
          aria-activedescendant={open && active >= 0 ? `${listId}-${active}` : undefined}
          autoComplete="off"
          value={value}
          onFocus={() => {
            setFocused(true);
            dispatch({ type: "focus" });
            // Clicking back into the bar brings the suggestions back (item 2): the ones already found
            // for these words at once, refreshed in the background; recent searches when empty.
            if (q && found.q === q && found.items.length > 0) dispatch({ type: "suggestions", count: found.items.length });
            load(q);
          }}
          onBlur={() => {
            setFocused(false);
            requestRef.current?.abort();
            dispatch({ type: "blur" });
            setActive(-1);
            typedRef.current = false;
          }}
          onChange={(event) => {
            const text = event.target.value;
            typedRef.current = true;
            dispatch({ type: "type", text });
            if (!text.trim()) {
              // The next words start fresh: no old suggestions flash in when the strip reopens.
              setFound({ q: "", items: [] });
              setActive(-1);
              // Recent searches take their place, if the person has any.
              if (recents.length > 0) dispatch({ type: "suggestions", count: recents.length });
            }
            onType(text);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              if (open) {
                event.preventDefault();
                dispatch({ type: "escape" });
                setActive(-1);
              }
              return;
            }
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              if (!open || items.length === 0) return;
              event.preventDefault();
              const step = event.key === "ArrowDown" ? 1 : -1;
              setActive((current) => {
                const base = current < 0 ? (step > 0 ? -1 : items.length) : current;
                return (base + step + items.length) % items.length;
              });
              return;
            }
            if (event.key === "Enter") {
              event.preventDefault();
              const chosen = open && active >= 0 ? items[active] : undefined;
              if (chosen) {
                pick(chosen.text);
                return;
              }
              close();
              onSubmit();
            }
          }}
          placeholder={placeholder.first}
          className="field library-search-field search-field-rotating h-12 w-full pl-12 pr-5 text-base"
        />
      </div>
      <div className="layout-reveal" data-open={open ? "true" : "false"}>
        <div>
          <div
            id={listId}
            role="listbox"
            aria-label={q ? "Suggestions" : "Recent searches"}
            className="search-suggest"
            onMouseDown={(event) => event.preventDefault()}
          >
            {open && items.length > 0 ? (
              <div className="search-suggest-panel">
                {items.map(({ text, kind }, index) => (
                  <div
                    key={text}
                    id={`${listId}-${index}`}
                    role="option"
                    aria-selected={index === active}
                    className="search-suggest-row cursor-pointer"
                    onMouseEnter={() => setActive(index)}
                    onClick={() => pick(text)}
                  >
                    <KindIcon kind={kind} />
                    <Completion text={text} typed={value} />
                    {kind ? <span className="ml-auto shrink-0 pl-3 text-xs text-ink-faint">{SUGGESTION_KIND_LABEL[kind]}</span> : null}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
