/**
 * Writes the Library's words and filters into the address bar (Oct 27, 2026, item 6).
 *
 * Passing `null` lets Next's patched pushState / replaceState copy its own history state and
 * move its router to the new URL (no server request; checked on Next 16.3). Passing Next's own
 * state (`__NA`) instead, as before, skipped that: Next kept the address it last navigated to, so
 * a `router.refresh()` (after a bulk action or Undo) put the old address back, and Back from a
 * file restored the Library as first loaded, losing the search. LibraryHome also reads the
 * address bar when it mounts, because Next can still hand back an older render on Back.
 */
export function writeHistoryUrl(url: string, mode: "push" | "replace"): void {
  if (mode === "push") window.history.pushState(null, "", url);
  else window.history.replaceState(null, "", url);
}
