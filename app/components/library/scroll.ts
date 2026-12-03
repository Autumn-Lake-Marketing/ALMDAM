const PREFIX = "almdam:library-scroll:";
/** How many files were loaded (infinite scroll), saved beside the scroll position. */
const LOADED_PREFIX = "almdam:library-loaded:";

export function saveLibraryScroll(queryString: string): void {
  try {
    sessionStorage.setItem(PREFIX + queryString, String(window.scrollY));
  } catch {
    /* private mode */
  }
}

/**
 * Remembers how many files this search had loaded, so Back after a full reload fetches that many
 * before scrolling back (lib/library-batches-rules.ts `restoreLimit`).
 */
export function saveLibraryLoaded(queryString: string, loaded: number): void {
  try {
    sessionStorage.setItem(LOADED_PREFIX + queryString, String(Math.max(0, Math.floor(loaded))));
  } catch {
    /* private mode */
  }
}

/** The loaded count saved for this search (0 when none). Read with the scroll position it belongs to. */
export function readLibraryLoaded(queryString: string): number {
  try {
    const n = Number(sessionStorage.getItem(LOADED_PREFIX + queryString) ?? "");
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}

/** Read the saved position without clearing it. The instant grid uses this; the real page consumes it. */
export function peekLibraryScroll(queryString: string): number | null {
  try {
    const raw = sessionStorage.getItem(PREFIX + queryString);
    if (raw == null) return null;
    const y = Number(raw);
    return Number.isFinite(y) && y >= 0 ? y : null;
  } catch {
    return null;
  }
}

export function consumeLibraryScroll(queryString: string): number | null {
  try {
    const raw = sessionStorage.getItem(PREFIX + queryString);
    if (raw == null) return null;
    sessionStorage.removeItem(PREFIX + queryString);
    const y = Number(raw);
    return Number.isFinite(y) && y >= 0 ? y : null;
  } catch {
    return null;
  }
}
