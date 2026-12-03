/**
 * Per-file review requests (decisions of Oct 25, 2026, item 9). Pure: no database or network.
 *
 * The Review tab and the full Review queue are for Approvers and Admins only. To have someone else
 * (a Contributor or Viewer) look at a file, an Approver or Admin asks that person to review that one
 * file, from the file page or from Review. The person gets a bell notice with a Review button that
 * opens just that file, where they can approve it, send it back (reject, with a reason), or reply
 * with feedback (a comment back to whoever asked).
 *
 * While the request is open, that file opens for them as for someone with the Review queue (the
 * file page, its clean picture, its privacy checklist, More like this, and the AI app's get_asset,
 * view_asset, and find_similar). Every other file waiting for review stays refused. Closing the
 * request ends that: the reviewer approved or sent it back (done), someone else decided the file
 * (done), the person who asked marked it done, or an Approver or Admin withdrew it.
 *
 * Downloads of a file waiting for review stay with the Review queue: a reviewer sees the file on
 * its page, but does not download it.
 */

import { hasRole, type AppRole } from "./auth-rules";
import { can, type Access } from "./access-grant-rules";

export const REVIEW_REQUEST_STATUSES = ["open", "done", "withdrawn"] as const;
export type ReviewRequestStatus = (typeof REVIEW_REQUEST_STATUSES)[number];

export const REVIEW_REQUEST_OUTCOMES = ["approved", "rejected", "decided_elsewhere", "marked_done", "withdrawn"] as const;
export type ReviewRequestOutcome = (typeof REVIEW_REQUEST_OUTCOMES)[number];

export type ReviewRequestComment = { id: string; author_email: string; body: string; created_at: string };

export type ReviewRequestRow = {
  id: string;
  asset_id: string;
  reviewer_user_id: string;
  reviewer_email: string;
  requested_by_user_id: string | null;
  requested_by_email: string;
  message: string | null;
  status: ReviewRequestStatus;
  outcome: ReviewRequestOutcome | null;
  created_at: string;
  closed_at: string | null;
  closed_by_email: string | null;
  comments: ReviewRequestComment[];
};

export const REVIEW_MESSAGE_MAX = 1000;
export const REVIEW_COMMENT_MAX = 2000;

export const REVIEW_REQUESTS_MIGRATION_MESSAGE =
  "Review requests are not in the database yet. Apply 20261025120200_review_requests.sql, then try again.";

/** Who may ask someone to review a file: Approvers and Admins who use the Review queue. */
export function canAskForReview(access: Access): boolean {
  return hasRole(access.role, "approver") && can(access, "review_queue");
}

/** Who may be asked: any active person who is not a Guest (Guests only browse watermarked pictures). */
export function canBeAskedToReview(person: { role: AppRole; active: boolean }): boolean {
  return person.active && person.role !== "guest";
}

/** A file someone can be asked to review: waiting for review (Pending or sent back) with its stored files. */
export function reviewRequestTargetOk(file: { status: string; purged: boolean }): boolean {
  return (file.status === "pending" || file.status === "rejected") && !file.purged;
}

export type ReviewerAction = "approve" | "reject" | "comment";
export type RequestAction = ReviewerAction | "withdraw" | "done";

export function isRequestAction(value: unknown): value is RequestAction {
  return value === "approve" || value === "reject" || value === "comment" || value === "withdraw" || value === "done";
}

/**
 * What a person may do on one request. The reviewer (the person asked) approves, sends back, or
 * comments while it is open. The person who asked, and any Approver or Admin with the Review
 * queue, comments, marks it done, or withdraws it.
 */
export function requestActionAllowed(input: {
  action: RequestAction;
  status: ReviewRequestStatus;
  isReviewer: boolean;
  isAsker: boolean;
  access: Access;
}): boolean {
  if (input.status !== "open") return false;
  const manager = input.isAsker || canAskForReview(input.access);
  switch (input.action) {
    case "approve":
    case "reject":
      return input.isReviewer;
    case "comment":
      return input.isReviewer || manager;
    case "withdraw":
    case "done":
      return manager;
  }
}

/** A message or comment, trimmed; null when empty or too long. */
export function parseReviewText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\r\n/g, "\n").trim();
  if (!text || text.length > max) return null;
  return text;
}

export const REVIEW_REQUEST_STATUS_WORD: Record<ReviewRequestStatus, string> = {
  open: "Waiting for review",
  done: "Done",
  withdrawn: "Withdrawn",
};

export const REVIEW_REQUEST_OUTCOME_WORD: Record<ReviewRequestOutcome, string> = {
  approved: "Approved by the reviewer",
  rejected: "Sent back by the reviewer",
  decided_elsewhere: "Decided in Review",
  marked_done: "Marked done",
  withdrawn: "Withdrawn",
};

// ---------------------------------------------------------------------------------------------
// The Review queue's view of requests (Oct 27, 2026, item 4)
// ---------------------------------------------------------------------------------------------

/**
 * Where one request stands, as the Review queue shows it: still waiting for the person asked, they
 * replied with feedback, they decided the file themselves, or it was closed another way.
 */
export type ReviewAskState = "waiting" | "answered" | "approved" | "sent_back" | "done" | "withdrawn";

export const REVIEW_ASK_STATE_WORD: Record<ReviewAskState, string> = {
  waiting: "Waiting for an answer",
  answered: "Answered",
  approved: "Approved by them",
  sent_back: "Sent back by them",
  done: "Closed",
  withdrawn: "Withdrawn",
};

/** One request on a Review card: who was asked, by whom, when, and whether they answered. */
export type ReviewAskView = {
  id: string;
  assetId: string;
  /** The person asked: their display name, else the part of their email before the @. */
  reviewer: string;
  askedBy: string;
  askedAt: string;
  state: ReviewAskState;
  /** When the person asked last replied or decided; null while they have not. */
  answeredAt: string | null;
};

/** The state of a request from its status, outcome, and who wrote its comments. */
export function reviewAskState(row: {
  status: ReviewRequestStatus;
  outcome: ReviewRequestOutcome | null;
  reviewer_email: string;
  closed_at: string | null;
  comments: readonly { author_email: string; created_at: string }[];
}): { state: ReviewAskState; answeredAt: string | null } {
  const reviewer = row.reviewer_email.trim().toLowerCase();
  const replies = row.comments.filter((c) => c.author_email.trim().toLowerCase() === reviewer);
  const lastReply = replies.length > 0 ? replies[replies.length - 1].created_at : null;
  if (row.outcome === "approved") return { state: "approved", answeredAt: row.closed_at ?? lastReply };
  if (row.outcome === "rejected") return { state: "sent_back", answeredAt: row.closed_at ?? lastReply };
  if (row.status === "withdrawn" || row.outcome === "withdrawn") return { state: "withdrawn", answeredAt: lastReply };
  if (row.status === "done") return { state: lastReply ? "answered" : "done", answeredAt: lastReply };
  return lastReply ? { state: "answered", answeredAt: lastReply } : { state: "waiting", answeredAt: null };
}

/** A short name for a person: their display name, else the part of the email before the @. */
export function askPersonName(displayName: string | null | undefined, email: string): string {
  const name = (displayName ?? "").trim();
  if (name) return name;
  const at = email.indexOf("@");
  return at > 0 ? email.slice(0, at) : email;
}

/** Open requests first (waiting, then answered), then the rest; newest first within each. */
export function sortReviewAsks<T extends { state: ReviewAskState; askedAt: string }>(asks: readonly T[]): T[] {
  const rank: Record<ReviewAskState, number> = { waiting: 0, answered: 1, approved: 2, sent_back: 2, done: 3, withdrawn: 4 };
  return [...asks].sort((a, b) => rank[a.state] - rank[b.state] || (a.askedAt < b.askedAt ? 1 : a.askedAt > b.askedAt ? -1 : 0));
}

/** One line for an upload's card in the Review list: "Asked Dana · Waiting for an answer". */
export function reviewAskLine(ask: Pick<ReviewAskView, "reviewer" | "state">): string {
  return `Asked ${ask.reviewer} · ${REVIEW_ASK_STATE_WORD[ask.state]}`;
}
