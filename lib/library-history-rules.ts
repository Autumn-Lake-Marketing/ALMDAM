/**
 * Browser history for the Library's search (Oct 26, 2026, item 7). Pure, so the rule is tested
 * without a browser; LibraryHome applies it with pushState / replaceState (writeHistoryUrl).
 *
 * The words and filters live in the URL, and Back returns to the last search:
 * - While typing, the grid updates live. The first pause that changes the words pushes one "draft"
 *   entry; later pauses replace it. So the search before it stays one Back away, and typing never
 *   piles up an entry per letter.
 * - Submitting (Enter, the Search button, or picking a suggestion) settles the draft entry in place,
 *   or pushes a new entry when there was no draft (the words changed before any pause).
 * - Every filter, type, view, or page change pushes an entry.
 * - Back or Forward (popstate) lands on a settled entry; the page reads the words and filters from
 *   the URL, and the next typing pushes a new draft instead of overwriting it.
 */

export type HistoryEntry = "settled" | "draft";
export type HistoryWrite = "push" | "replace";
export type LibraryHistoryEvent = "typing" | "submit" | "filter" | "pop";

export function libraryHistoryStep(
  entry: HistoryEntry,
  event: LibraryHistoryEvent,
  changed: boolean,
): { write: HistoryWrite | null; entry: HistoryEntry } {
  switch (event) {
    case "typing":
      if (!changed) return { write: null, entry };
      return { write: entry === "draft" ? "replace" : "push", entry: "draft" };
    case "submit":
      if (!changed) return { write: null, entry: "settled" };
      return { write: entry === "draft" ? "replace" : "push", entry: "settled" };
    case "filter":
      return { write: changed ? "push" : null, entry: "settled" };
    case "pop":
      return { write: null, entry: "settled" };
  }
}

/**
 * Where the Library's first render takes its words, filters, and grid from (Oct 27, 2026, item 6).
 *
 * On a client Back or Forward, Next can render the page from an older entry of its cache (the
 * Library as first loaded, before the search), so the server's props and the address bar
 * disagree. The address bar wins:
 * - "props": they agree (or there is no address bar yet, on the server, or the render is the
 *   provisional grid shown while the real page streams): use the server's grid. When they agree
 *   but the grid this tab last showed for that search had more batches loaded, "snapshot".
 * - "snapshot": the grid this tab last showed is for the address bar's search (the usual Back
 *   from a file): paint it, then refresh it quietly.
 * - "fetch": neither matches: show the address bar's search and fetch its grid.
 */
export type LibraryStart = "props" | "snapshot" | "fetch";

export function libraryStartFrom(input: {
  propsKey: string;
  urlKey: string | null;
  snapshotKey: string | null;
  provisional: boolean;
  /** Files in the server's grid (its first batch). */
  propsLoaded?: number;
  /** Files in the grid this tab last showed (every batch it loaded; infinite scroll, Nov 10, 2026). */
  snapshotLoaded?: number;
}): LibraryStart {
  if (input.provisional || input.urlKey === null) return "props";
  if (input.urlKey === input.propsKey) {
    // Same search, but this tab had scrolled further than the server's first batch (Back from a
    // file): keep every batch it loaded, refreshed quietly.
    const more = (input.snapshotLoaded ?? 0) > (input.propsLoaded ?? 0);
    return more && input.snapshotKey === input.urlKey ? "snapshot" : "props";
  }
  if (input.snapshotKey !== null && input.snapshotKey === input.urlKey) return "snapshot";
  return "fetch";
}
