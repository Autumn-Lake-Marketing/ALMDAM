/**
 * The Library search bar's rotating placeholder (Oct 26, 2026, item 5). Pure, so it is tested
 * without a browser; `LibrarySearch` shows it.
 *
 * While the bar is empty, its placeholder cycles through example searches with a gentle fade, so
 * people see what they can type. The first entry is the plain instruction, which is also the
 * input's real placeholder (read by screen readers, and what shows without motion). Rotation pauses
 * while the bar has focus or text and while the tab is hidden, and never runs with reduced motion:
 * then the first entry simply stays.
 */

/** Smart search on: plain sentences work, so the examples describe things. */
export const SMART_PLACEHOLDERS: readonly string[] = Object.freeze([
  "Search or describe what you're looking for",
  "“residents gardening outside”",
  "“holiday party flyer”",
  "“Alice Manor logo”",
  "“flyers Joe made”",
  "“staff smiling at an event”",
]);

/** Smart search off: words in names, tags, facilities, and creators. */
export const KEYWORD_PLACEHOLDERS: readonly string[] = Object.freeze([
  "Search by name, tag, facility, or creator",
  "“Alice Manor”",
  "“flyer”",
  "“logo”",
  "“garden party”",
]);

/** How long each example stays, then how long the fade out (and in) takes. */
export const PLACEHOLDER_HOLD_MS = 4000;
export const PLACEHOLDER_FADE_MS = 350;

export function placeholderList(smart: boolean): readonly string[] {
  return smart ? SMART_PLACEHOLDERS : KEYWORD_PLACEHOLDERS;
}

/** Whether the placeholder may move on to the next example right now. */
export function placeholderRotates(input: { empty: boolean; focused: boolean; hidden: boolean; reducedMotion: boolean }): boolean {
  return input.empty && !input.focused && !input.hidden && !input.reducedMotion;
}

export function nextPlaceholderIndex(index: number, length: number): number {
  return length > 0 ? (index + 1) % length : 0;
}
