/**
 * Infinite scroll for the Library grid and list (Nov 10, 2026). Pure, so the batching rules are
 * tested without a browser or a database; LibraryHome and `GET /api/library` apply them.
 *
 * - The Library loads files in batches of 100 (`LIBRARY_BATCH_SIZE`). The first batch comes with
 *   the page; the next one is asked for (`offset`, `limit`) when the end of the grid comes within
 *   about two screens (`LIBRARY_PREFETCH_MARGIN`).
 * - The order is the ranked order with `a.created_at desc, a.id desc` as the last tiebreak, and
 *   every later batch is ranked as of the first batch's moment (`as_of`: newness and the download
 *   windows stand still), so batches line up. A file can still move when the files themselves
 *   change (approved, archived, or downloaded meanwhile), so each batch starts
 *   `LIBRARY_BATCH_OVERLAP` files early (`nextBatchWindow`) and is merged by id
 *   (`mergeLibraryBatch`): a file that shifted a little across the edge is neither shown twice nor
 *   skipped, and the next offset counts the rows the server sent, not the ones kept.
 * - A new search or filter starts again from the first batch (the grid's key changes).
 * - Back from a file shows every batch that was loaded and the same scroll position: the grid is
 *   kept in memory (snapshot.ts), and the loaded count is saved with the scroll position
 *   (scroll.ts), so after a full reload the same number of files is fetched in one request
 *   (`restoreLimit`, at most `LIBRARY_RESTORE_MAX`) before scrolling.
 * - `page=` still works on the API (and for AI apps): page N is offset (N − 1) × the page size.
 */

/** Files in one Library batch. */
export const LIBRARY_BATCH_SIZE = 100;
/** Most files one `/api/library` request returns (a restore after Back asks for every loaded file at once). */
export const LIBRARY_RESTORE_MAX = 500;
/** How far below the screen the next batch is asked for (about two screens). */
export const LIBRARY_PREFETCH_MARGIN = "0px 0px 1600px 0px";
/** Each later batch starts this many files before the end of the last one (merged away by id). */
export const LIBRARY_BATCH_OVERLAP = 20;
/** Oldest `as_of` a later batch may carry; older ones are ranked as of now. */
export const LIBRARY_AS_OF_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Where one Library request starts and how many files it returns, and (for later batches) the
 * moment the order is worked out for.
 */
export type LibraryWindow = {
  offset: number;
  limit: number;
  asOf?: string | null;
  /**
   * The total the first batch said (later batches send it back as `total`), so a later batch does
   * not count every match again. The count is redone when the search or filters change.
   */
  knownTotal?: number | null;
};

/** The next batch after `nextOffset` rows: starting `LIBRARY_BATCH_OVERLAP` early, a full batch past the end. */
export function nextBatchWindow(nextOffset: number, asOf?: string | null, knownTotal?: number | null): LibraryWindow {
  const back = Math.min(LIBRARY_BATCH_OVERLAP, Math.max(0, nextOffset));
  return {
    offset: Math.max(0, nextOffset) - back,
    limit: LIBRARY_BATCH_SIZE + back,
    ...(asOf ? { asOf } : {}),
    ...(knownTotal != null && Number.isSafeInteger(knownTotal) && knownTotal >= 0 ? { knownTotal } : {}),
  };
}

/**
 * `total` from a later batch's request: the first batch's count, a whole number, else null (the
 * server counts again). Only a display number: which files a batch returns never depends on it.
 */
export function parseKnownTotal(raw: string | null | undefined, offset: number): number | null {
  if (offset <= 0 || raw == null || !/^\d{1,9}$/.test(raw.trim())) return null;
  return Number(raw.trim());
}

/**
 * `as_of` from a later batch's request: an ISO time no later than a minute from now and no older
 * than a day, else null (ranked as of now).
 */
export function parseAsOf(raw: string | null | undefined, nowMs: number): string | null {
  if (!raw || raw.length > 40) return null;
  const at = Date.parse(raw);
  if (!Number.isFinite(at) || at > nowMs + 60_000 || at < nowMs - LIBRARY_AS_OF_MAX_AGE_MS) return null;
  return new Date(at).toISOString();
}

function wholeNumber(raw: string | null | undefined): number | null {
  if (raw == null || !/^\d+$/.test(raw.trim())) return null;
  const n = Number(raw.trim());
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * The window `GET /api/library` reads: `offset` and `limit` when given (limit 1..500, default 100),
 * else `page` (1-based) in pages of `pageSize` (default 100). Bad values fall back to the defaults.
 */
export function libraryWindowFrom(
  params: { offset?: string | null; limit?: string | null },
  page: number,
  pageSize: number = LIBRARY_BATCH_SIZE,
): LibraryWindow {
  const rawLimit = wholeNumber(params.limit);
  const limit = rawLimit == null || rawLimit < 1 ? pageSize : Math.min(rawLimit, LIBRARY_RESTORE_MAX);
  const rawOffset = wholeNumber(params.offset);
  if (rawOffset != null) return { offset: rawOffset, limit };
  const safePage = Number.isFinite(page) && page >= 1 ? Math.floor(page) : 1;
  return { offset: (safePage - 1) * pageSize, limit };
}

/** The page number a window falls on (for answers that still say `page`). */
export function pageOfWindow(window: LibraryWindow, pageSize: number = LIBRARY_BATCH_SIZE): number {
  return Math.floor(window.offset / Math.max(1, pageSize)) + 1;
}

/**
 * Adds one batch to the files already shown: files already there stay where they are (the newer
 * copy replaces their data), new ones go at the end in the server's order. `added` is how many
 * were new.
 */
export function mergeLibraryBatch<T extends { id: string }>(shown: readonly T[], batch: readonly T[]): { items: T[]; added: number } {
  const index = new Map<string, number>();
  const items = shown.slice();
  items.forEach((item, i) => index.set(item.id, i));
  let added = 0;
  for (const item of batch) {
    const at = index.get(item.id);
    if (at !== undefined) {
      items[at] = item;
      continue;
    }
    index.set(item.id, items.length);
    items.push(item);
    added += 1;
  }
  return { items, added };
}

/** The same list with any repeated id dropped (first one kept). */
export function uniqueById<T extends { id: string }>(items: readonly T[]): T[] {
  return mergeLibraryBatch([], items).items;
}

/**
 * Where the next batch starts: after every row the server has sent for this search, counted
 * from the requests (not the files kept after merging), so a duplicate never makes a file skipped.
 */
export function nextBatchOffset(requestedOffset: number, received: number): number {
  return Math.max(0, requestedOffset) + Math.max(0, received);
}

/**
 * Whether there is more to ask for after a batch: the server says so, and the batch was not empty
 * (an empty batch with `hasMore` would ask again forever).
 */
export function batchHasMore(serverHasMore: boolean, received: number): boolean {
  return serverHasMore && received > 0;
}

/** Whether the sentinel should ask for the next batch now. */
export function shouldLoadNextBatch(state: {
  hasMore: boolean;
  loading: boolean;
  failed: boolean;
  /** The first batch for a new search is still on its way. */
  busy: boolean;
}): boolean {
  return state.hasMore && !state.loading && !state.failed && !state.busy;
}

/** The query string for one batch: the search's own query plus `offset` and `limit`. */
export function libraryBatchQuery(searchQuery: string, window: LibraryWindow): string {
  const params = new URLSearchParams(searchQuery);
  params.delete("page");
  params.delete("offset");
  params.delete("limit");
  params.delete("as_of");
  params.delete("total");
  if (window.offset > 0) params.set("offset", String(window.offset));
  params.set("limit", String(window.limit));
  if (window.asOf) params.set("as_of", window.asOf);
  if (window.offset > 0 && window.knownTotal != null) params.set("total", String(window.knownTotal));
  return params.toString();
}

/**
 * How many files to fetch in one request to show everything that was loaded before (Back after a
 * full reload, or a quiet refresh): at least one batch, at most `LIBRARY_RESTORE_MAX`.
 */
export function restoreLimit(loaded: number): number {
  if (!Number.isFinite(loaded) || loaded <= LIBRARY_BATCH_SIZE) return LIBRARY_BATCH_SIZE;
  return Math.min(Math.ceil(loaded), LIBRARY_RESTORE_MAX);
}

/** "That's everything" shows once more than one batch was loaded and nothing is left. */
export function showsEndOfList(state: { loaded: number; hasMore: boolean }): boolean {
  return !state.hasMore && state.loaded > LIBRARY_BATCH_SIZE;
}

/** The Select all label: it selects the files loaded so far, never ones not yet loaded. */
export function selectAllLabel(loaded: number, total: number): string {
  if (loaded >= total) return loaded === 1 ? "Select all" : `Select all ${loaded.toLocaleString("en-US")}`;
  return `Select all ${loaded.toLocaleString("en-US")} loaded`;
}
