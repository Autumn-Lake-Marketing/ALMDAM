"use client";

import { useEffect, useId, useRef, useState } from "react";
import { usePathname, useRouter } from "next/navigation";
import { FileText, Search } from "lucide-react";
import {
  HEADER_SEARCH_DELAY_MS,
  headerSearchHref,
  headerSearchOptions,
  headerSearchReady,
  nextHeaderOption,
  showsHeaderSearch,
} from "@/lib/header-search-rules";

type PeekFile = { id: string; filename: string; mime_type: string; thumb: string; href: string };
type Peek = { words: string; suggestions: string[]; files: PeekFile[]; total: number };

/**
 * The search box in the staff header on every page but the Library (Oct 27, 2026, item 12; rules
 * in lib/header-search-rules.ts). Typing shows the top matches in a dropdown (GET
 * /api/search/peek); Enter or the Search button opens the Library with the words. A combobox:
 * arrow keys move through the rows, Enter opens the picked row, Escape closes the dropdown.
 */
export function HeaderSearch() {
  const pathname = usePathname();
  const router = useRouter();
  const listId = useId();
  const [words, setWords] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(-1);
  const [peek, setPeek] = useState<Peek | null>(null);
  const [loading, setLoading] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const ready = headerSearchReady(words);
  useEffect(() => {
    if (!ready) return;
    const typed = words.trim();
    const ac = new AbortController();
    const timer = window.setTimeout(() => {
      setLoading(true);
      void fetch(`/api/search/peek?q=${encodeURIComponent(typed)}`, { signal: ac.signal })
        .then((res) => (res.ok ? res.json() : null))
        .then((data: { suggestions?: string[]; files?: PeekFile[]; total?: number } | null) => {
          if (ac.signal.aborted) return;
          setPeek({ words: typed, suggestions: data?.suggestions ?? [], files: data?.files ?? [], total: data?.total ?? 0 });
          setLoading(false);
        })
        .catch(() => {
          if (!ac.signal.aborted) setLoading(false);
        });
    }, HEADER_SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
  }, [words, ready]);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: PointerEvent) {
      if (boxRef.current && event.target instanceof Node && !boxRef.current.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  // A new page: the box empties and the dropdown closes.
  const [seenPath, setSeenPath] = useState(pathname);
  if (seenPath !== pathname) {
    setSeenPath(pathname);
    setWords("");
    setOpen(false);
    setActive(-1);
    setPeek(null);
  }

  if (!showsHeaderSearch(pathname)) return null;

  const current = peek && peek.words === words.trim() ? peek : null;
  const filesById = new Map((current?.files ?? []).map((file) => [file.id, file]));
  const options = ready ? headerSearchOptions(words, current?.suggestions ?? [], current?.files ?? []) : [];
  const show = open && options.length > 0;

  function go(href: string) {
    setOpen(false);
    setActive(-1);
    inputRef.current?.blur();
    router.push(href);
  }

  function submit() {
    const typed = words.trim();
    if (!typed) {
      inputRef.current?.focus();
      return;
    }
    const picked = active >= 0 ? options[active] : null;
    go(picked ? picked.href : headerSearchHref(typed));
  }

  return (
    <div ref={boxRef} className="header-search relative hidden min-w-0 max-w-xl flex-1 md:block">
      <form
        role="search"
        aria-label="Search the Library"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        className="flex items-center"
      >
        <label htmlFor={`${listId}-input`} className="sr-only">
          Search the Library
        </label>
        <Search className="header-search-icon pointer-events-none absolute left-3 h-4 w-4" aria-hidden />
        <input
          ref={inputRef}
          id={`${listId}-input`}
          type="search"
          role="combobox"
          aria-expanded={show}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={show && active >= 0 ? `${listId}-${active}` : undefined}
          autoComplete="off"
          enterKeyHint="search"
          value={words}
          placeholder="Search the Library"
          className="header-search-field"
          data-header-search-input
          onChange={(event) => {
            setWords(event.target.value);
            setActive(-1);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setOpen(true);
              setActive((index) => nextHeaderOption(index, options.length, event.key as "ArrowDown" | "ArrowUp"));
            } else if (event.key === "Escape") {
              if (show) {
                event.preventDefault();
                setOpen(false);
                setActive(-1);
              } else {
                inputRef.current?.blur();
              }
            }
          }}
        />
        <button type="submit" className="header-search-button" aria-label="Search">
          Search
        </button>
      </form>
      {show ? (
        <div className="header-search-panel absolute top-full right-0 left-0 z-50 mt-1.5 overflow-hidden rounded-xl border border-border bg-surface text-ink shadow-pop">
          <ul id={listId} role="listbox" aria-label="Top matches" className="max-h-[70vh] overflow-y-auto py-1">
            {options.map((option, index) => {
              const file = option.kind === "file" ? filesById.get(option.id.slice(2)) : null;
              const first = option.kind === "file" && options[index - 1]?.kind !== "file";
              return (
                <li key={option.id} role="presentation">
                  {first ? (
                    <p className="px-3 pt-2 pb-1 text-[10px] font-medium tracking-wide text-ink-faint uppercase" aria-hidden>
                      Files
                    </p>
                  ) : null}
                  <div
                    id={`${listId}-${index}`}
                    role="option"
                    aria-selected={active === index}
                    tabIndex={-1}
                    className={`flex cursor-pointer items-center gap-3 px-3 py-2 text-sm ${active === index ? "bg-primary-tint" : "hover:bg-subtle"}`}
                    onMouseEnter={() => setActive(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => go(option.href)}
                  >
                    {option.kind === "file" ? (
                      file?.thumb ? (
                        // eslint-disable-next-line @next/next/no-img-element -- the server-signed grid picture
                        <img src={file.thumb} alt="" className="h-9 w-12 shrink-0 rounded border border-border bg-subtle object-cover" />
                      ) : (
                        <span className="flex h-9 w-12 shrink-0 items-center justify-center rounded border border-border bg-subtle">
                          <FileText className="h-4 w-4 text-ink-faint" aria-hidden />
                        </span>
                      )
                    ) : (
                      <Search className="h-4 w-4 shrink-0 text-ink-faint" aria-hidden />
                    )}
                    <span className="min-w-0 flex-1 truncate">
                      {option.kind === "search" ? (
                        <>
                          Search the Library for <span className="font-semibold">“{option.text}”</span>
                        </>
                      ) : (
                        option.text
                      )}
                    </span>
                    {option.kind === "suggestion" ? <span className="text-xs text-ink-faint">Suggested</span> : null}
                  </div>
                </li>
              );
            })}
          </ul>
          <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs text-ink-muted" aria-live="polite">
            <span>{loading ? "Searching…" : current ? `${current.total.toLocaleString()} ${current.total === 1 ? "file matches" : "files match"}` : ""}</span>
            <span>
              <span className="kbd">Enter</span> to see all in the Library
            </span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
