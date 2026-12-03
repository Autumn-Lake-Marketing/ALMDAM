/**
 * Review's batch actions (Review page fixes, items 5 and 6). Pure: no browser or network.
 *
 * "Approve all" used to send PATCH /api/review/<id> without the row's "I checked the flagged areas"
 * tick, so the server (lib/review-decisions.ts, unchanged) refused every file with possible PHI and
 * the page only said "Skipped 3…" in small grey text. Now the tick travels with each file, files
 * that still need a tick (or the privacy checklist) are named before anything runs, the person can
 * approve the rest, and what was skipped is listed and highlighted.
 */

export const PHI_UNCHECKED_BLOCKER = "phi_flags_unreviewed";

export type BulkApproveCandidate = {
  id: string;
  filename: string;
  /** Possible PHI is open on the file and its "I checked the flagged areas" box is not ticked. */
  phiNeedsTick: boolean;
  /** The privacy checklist (or an ended photo release) blocks Approve while it is required. */
  checklistBlocked: boolean;
};

export type BulkApprovePlan = {
  /** Files Approve all can send now. */
  ready: string[];
  phiUnchecked: BulkApproveCandidate[];
  checklistBlocked: BulkApproveCandidate[];
};

export function planBulkApprove(items: readonly BulkApproveCandidate[]): BulkApprovePlan {
  const plan: BulkApprovePlan = { ready: [], phiUnchecked: [], checklistBlocked: [] };
  for (const item of items) {
    if (item.phiNeedsTick) plan.phiUnchecked.push(item);
    else if (item.checklistBlocked) plan.checklistBlocked.push(item);
    else plan.ready.push(item.id);
  }
  return plan;
}

export function bulkApproveBlocked(plan: BulkApprovePlan): number {
  return plan.phiUnchecked.length + plan.checklistBlocked.length;
}

function files(n: number): string {
  return n === 1 ? "1 file" : `${n} files`;
}

/** What the person reads before Approve all runs, or null when every file can be approved. */
export function bulkApproveWarning(plan: BulkApprovePlan): string | null {
  const parts: string[] = [];
  if (plan.phiUnchecked.length > 0) {
    const n = plan.phiUnchecked.length;
    parts.push(
      `${files(n)} ${n === 1 ? "has" : "have"} possible PHI that hasn't been checked: tick “I checked the flagged areas” on each, or approve the others.`,
    );
  }
  if (plan.checklistBlocked.length > 0) {
    const n = plan.checklistBlocked.length;
    parts.push(`${files(n)} ${n === 1 ? "needs" : "need"} the privacy checklist finished before ${n === 1 ? "it" : "they"} can be approved.`);
  }
  return parts.length > 0 ? parts.join(" ") : null;
}

export type ReviewDecision = "approve" | "restrict" | "reject";

/**
 * The PATCH /api/review/<id> body for one file, the same for a row's own button and the batch bar.
 * Labels go only for people with Edit tags; the file name and Creators only when they changed.
 */
export function reviewDecisionBody(input: {
  action: ReviewDecision;
  canEditLabels: boolean;
  facilityIds: readonly string[];
  tags: readonly string[];
  /** The typed name, when it differs from the file's. */
  filename?: string | null;
  /** The Creators, when they changed. */
  creators?: readonly unknown[] | null;
  rejectionReason?: string;
  phiChecked?: boolean;
}): Record<string, unknown> {
  const body: Record<string, unknown> = { action: input.action };
  if (input.canEditLabels) {
    body.facility_ids = [...input.facilityIds];
    body.tags = [...input.tags];
    if (input.filename) body.filename = input.filename;
  }
  if (input.creators && input.creators.length > 0) body.creators = [...input.creators];
  if (input.action === "reject") body.rejection_reason = input.rejectionReason ?? "";
  if (input.action === "approve") body.phi_checked = input.phiChecked === true;
  return body;
}

/** A refused file in the batch summary: the server's words, said plainly for PHI. */
export function skipReason(status: number, data: { error?: unknown; blockers?: unknown }): string {
  const blockers = Array.isArray(data.blockers) ? data.blockers.map(String) : [];
  if (blockers.includes(PHI_UNCHECKED_BLOCKER)) return "Possible PHI not checked yet: tick “I checked the flagged areas”.";
  if (typeof data.error === "string" && data.error.trim()) return data.error.trim();
  return status === 403 ? "You do not have access to that." : "Could not save this file. Try again.";
}

export type BulkSkip = { id: string; filename: string; reason: string };

/** The batch summary's first line. */
export function bulkResultLine(input: { action: ReviewDecision; done: number; skipped: number }): string {
  const verb = input.action === "approve" ? "Approved" : input.action === "restrict" ? "Restricted" : "Sent back";
  const head = `${verb} ${files(input.done)}.`;
  if (input.skipped === 0) return head;
  return `${head} ${files(input.skipped)} ${input.skipped === 1 ? "was" : "were"} not ${input.action === "approve" ? "approved" : "changed"}:`;
}

/** "3 selected · 5 left" for the batch bar. */
export function batchCountLine(selected: number, left: number): string {
  return `${selected} selected · ${left} left`;
}

/**
 * Batch decisions go to POST /api/review/decisions in one request (Nov 9, 2026): the files that
 * pass are decided together and the page removes them all at once. Bigger batches are sent in
 * parts of this many.
 */
export const REVIEW_DECISION_BATCH_MAX = 200;

/** Splits a list into parts of at most `size`. */
export function chunkList<T>(list: readonly T[], size: number): T[][] {
  const parts: T[][] = [];
  const step = Math.max(1, Math.floor(size));
  for (let i = 0; i < list.length; i += step) parts.push(list.slice(i, i + step));
  return parts;
}

/** The bottom toast after a batch: "34 approved", "34 restricted", "34 sent back", plus what was not. */
export function bulkToastLine(input: { action: ReviewDecision; done: number; skipped: number }): string {
  const word = input.action === "approve" ? "approved" : input.action === "restrict" ? "restricted" : "sent back";
  const head = `${input.done.toLocaleString("en-US")} ${word}`;
  if (input.skipped === 0) return head;
  return `${head} · ${input.skipped.toLocaleString("en-US")} not changed`;
}

/** What the bulk route sends for one file: the row's own part of its PATCH body (no action, no reason). */
export function reviewDecisionItem(id: string, body: Record<string, unknown>): Record<string, unknown> {
  const item: Record<string, unknown> = { id };
  for (const [key, value] of Object.entries(body)) {
    if (key !== "action" && key !== "rejection_reason") item[key] = value;
  }
  return item;
}

/** The bulk route's refusals as the batch summary lists them, with each file's name. */
export function bulkDecisionSkips(
  failed: readonly { id: string; error?: unknown; status?: unknown; blockers?: unknown }[],
  filenames: ReadonlyMap<string, string>,
): BulkSkip[] {
  return failed.map((row) => ({
    id: row.id,
    filename: filenames.get(row.id) ?? row.id,
    reason: skipReason(typeof row.status === "number" ? row.status : 400, { error: row.error, blockers: row.blockers }),
  }));
}
