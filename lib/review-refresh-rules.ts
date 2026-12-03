/**
 * When the Review pages fetch fresh data (Review page fixes, item 1). Pure: no browser or network.
 *
 * No Realtime. The Review list and an upload's files refresh (router.refresh()) when the tab comes
 * back into view or gets focus, and every 45 seconds while it is visible; never while it is hidden,
 * and never on other pages. An upload finishing in the same tab refreshes whatever page is open
 * (lib/../app/components/reviewRefresh.ts). While the person has unsaved edits on a row (labels,
 * file name, Creator, a reason being typed) or a bulk action is running, the page is not refreshed:
 * the server is only asked whether the list changed, and a small "New uploads – Refresh" notice
 * offers the refresh instead.
 */

export const REVIEW_POLL_MS = 45_000;
/** Focus and "became visible" usually fire together; one check is enough. */
export const REVIEW_REFOCUS_MIN_MS = 5_000;

export type ReviewRefreshTrigger = "poll" | "focus" | "visible" | "upload";

/** skip: nothing to do. refresh: fetch the page again. check: ask the server, show a notice if it changed. */
export type ReviewRefreshDecision = "skip" | "refresh" | "check";

export function decideReviewRefresh(input: {
  trigger: ReviewRefreshTrigger;
  /** document.visibilityState === "visible" */
  visible: boolean;
  /** Unsaved edits on the page, or a bulk action running (reviewRefreshHold). */
  hold: boolean;
  now: number;
  /** When the page last refreshed or checked (client ms). */
  lastAt: number;
}): ReviewRefreshDecision {
  if (!input.visible && input.trigger !== "upload") return "skip";
  if ((input.trigger === "focus" || input.trigger === "visible") && input.now - input.lastAt < REVIEW_REFOCUS_MIN_MS) return "skip";
  return input.hold ? "check" : "refresh";
}

/** Hold refreshes while anything typed is not saved yet or a bulk action is running. */
export function reviewRefreshHold(input: { dirtyRows: number; bulkDraft: boolean; bulkRunning: boolean }): boolean {
  return input.dirtyRows > 0 || input.bulkDraft || input.bulkRunning;
}

/** One row's edits compared with what the server sent. */
export type ReviewRowDraftState = {
  facilityIds: readonly string[];
  tags: readonly string[];
  /** Text in the tag box that is not a tag yet. */
  tagInput?: string;
  filename?: string;
  /** Creator keys, in order. */
  creators?: readonly string[];
  /** A reject reason being typed (the box is open with text). */
  rejectReason?: string | null;
};

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  const left = [...a].sort();
  const right = [...b].sort();
  return left.every((value, index) => value === right[index]);
}

/** True when the row has something the person typed that a refresh could make them lose track of. */
export function reviewRowDirty(saved: ReviewRowDraftState, draft: ReviewRowDraftState): boolean {
  if (!sameSet(saved.facilityIds, draft.facilityIds)) return true;
  if (!sameSet(saved.tags.map((t) => t.toLowerCase()), draft.tags.map((t) => t.toLowerCase()))) return true;
  if ((draft.tagInput ?? "").trim()) return true;
  if (draft.filename !== undefined && draft.filename.trim() !== (saved.filename ?? "").trim()) return true;
  if (draft.creators !== undefined && (draft.creators.length !== (saved.creators ?? []).length || draft.creators.some((key, i) => key !== saved.creators?.[i]))) {
    return true;
  }
  return Boolean((draft.rejectReason ?? "").trim());
}

/** The notice's words: new files, or other changes (someone else decided a file, the AI finished reading). */
export function reviewChangedNotice(input: { renderedLatest: string | null; latest: string | null }): string {
  const newer = Boolean(input.latest && (!input.renderedLatest || input.latest > input.renderedLatest));
  return newer ? "New uploads" : "This list changed";
}
