/**
 * When the Library search bar's suggestion strip is open (phase 3, S3–S5; refocus and recent
 * searches, Oct 26, 2026, items 2 and 3). Pure, so the rule is tested without a browser;
 * `LibrarySearch` keeps this state with `useReducer`.
 *
 * - The strip opens once suggestions arrive for what is in the bar: after typing (S3), and again
 *   whenever the bar gets focus (clicking back into it): suggestions for the words already there,
 *   or, with nothing typed, the person's recent searches (at most three). No recent searches and
 *   nothing typed: nothing opens.
 * - Once open it stays, at a constant height, while there is text (S5: no bounce).
 * - A press outside (blur), Esc, Enter, or a pick closes it (S4); typing after Esc reopens it.
 * - Clearing the text closes the suggestions for the old words at once, even while the bar keeps
 *   focus (backspace to empty, select all and delete, the clear button), so no empty strip leaves a
 *   gap above the gallery. If the person has recent searches, those show instead.
 */

export type StripState = {
  focused: boolean;
  /** Suggestions (or recent searches) have arrived since the last close. */
  opened: boolean;
  /** Esc was pressed; typing again undoes it. */
  dismissed: boolean;
};

export type StripEvent =
  | { type: "focus" }
  | { type: "blur" }
  | { type: "type"; text: string }
  | { type: "suggestions"; count: number }
  | { type: "escape" }
  | { type: "close" };

export const STRIP_CLOSED: StripState = { focused: false, opened: false, dismissed: false };

export function stripReducer(state: StripState, event: StripEvent): StripState {
  switch (event.type) {
    case "focus":
      // Focus alone opens nothing; the bar asks for suggestions (or recent searches) and the
      // "suggestions" event that follows opens the strip.
      return { ...state, focused: true, dismissed: false };
    case "blur":
      return { focused: false, opened: false, dismissed: false };
    case "type":
      // Clearing the words closes the strip; it opens again with recent searches or the next suggestions.
      if (!event.text.trim()) return { ...state, opened: false, dismissed: false };
      return { ...state, dismissed: false };
    case "suggestions":
      return event.count > 0 && state.focused ? { ...state, opened: true } : state;
    case "escape":
      return { ...state, dismissed: true };
    case "close":
      return { ...state, opened: false };
  }
}

/**
 * Whether the strip shows. `text` is the bar's current value, so a value cleared from outside closes
 * the suggestions for it too. With nothing typed it shows only when there are recent searches
 * (`recentCount`) to show.
 */
export function stripOpen(state: StripState, text: string, recentCount = 0): boolean {
  if (!state.focused || !state.opened || state.dismissed) return false;
  return text.trim() !== "" || recentCount > 0;
}
