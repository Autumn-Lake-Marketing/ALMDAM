/**
 * The search box in the staff header on every page but the Library (Oct 27, 2026, item 12). Pure:
 * no network, so it is tested without a browser; app/components/ui/HeaderSearch.tsx draws it.
 *
 * Typing shows a dropdown like Dropbox's: a "Search the Library for …" row, up to three suggested
 * searches, and up to five files that match (only files this person may open, with their small
 * picture). Enter (or the Search row) opens the Library with the words (`/?q=…`); picking a file
 * opens its page; picking a suggestion searches the Library for it. The Library page keeps its own
 * full search bar and has no header search. Typing here is not recorded as a search; the Library
 * records the search the person lands on, as for any Library search.
 */

import { libraryHref, DEFAULT_LIBRARY_QUERY } from "./library-query";

export const HEADER_SEARCH_FILES = 5;
export const HEADER_SEARCH_SUGGESTIONS = 3;
/** Words shorter than this show no dropdown (one letter matches almost everything). */
export const HEADER_SEARCH_MIN_CHARS = 2;
/** Pause after typing before asking for matches. */
export const HEADER_SEARCH_DELAY_MS = 200;

/** Whether the header shows its search box on this page: everywhere but the Library itself. */
export function showsHeaderSearch(pathname: string | null | undefined): boolean {
  return (pathname ?? "/") !== "/";
}

/** The Library address for these words. */
export function headerSearchHref(words: string): string {
  return libraryHref({ ...DEFAULT_LIBRARY_QUERY, q: words.trim().slice(0, 200) });
}

/** Whether to ask for matches for what is typed. */
export function headerSearchReady(words: string): boolean {
  return words.trim().length >= HEADER_SEARCH_MIN_CHARS;
}

export type HeaderSearchOption =
  | { kind: "search"; id: string; text: string; href: string }
  | { kind: "suggestion"; id: string; text: string; href: string }
  | { kind: "file"; id: string; text: string; href: string };

/** The dropdown's rows, in order: search the Library, suggestions (not repeating the words), files. */
export function headerSearchOptions(
  words: string,
  suggestions: readonly string[],
  files: readonly { id: string; filename: string; href: string }[],
): HeaderSearchOption[] {
  const typed = words.trim();
  if (!typed) return [];
  const seen = new Set([typed.toLowerCase()]);
  const options: HeaderSearchOption[] = [{ kind: "search", id: "search", text: typed, href: headerSearchHref(typed) }];
  for (const text of suggestions) {
    const key = text.trim().toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    options.push({ kind: "suggestion", id: `s:${key}`, text, href: headerSearchHref(text) });
    if (options.length > HEADER_SEARCH_SUGGESTIONS) break;
  }
  for (const file of files.slice(0, HEADER_SEARCH_FILES)) {
    options.push({ kind: "file", id: `f:${file.id}`, text: file.filename, href: file.href });
  }
  return options;
}

/** Arrow keys move through the rows and wrap; -1 means "the box itself" (nothing picked). */
export function nextHeaderOption(current: number, count: number, key: "ArrowDown" | "ArrowUp"): number {
  if (count === 0) return -1;
  if (key === "ArrowDown") return current >= count - 1 ? 0 : current + 1;
  return current <= 0 ? count - 1 : current - 1;
}
