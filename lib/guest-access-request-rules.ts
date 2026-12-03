/**
 * Guests ask for access to files (batch 10-28, item 3). Pure: no database, cookies, or network.
 *
 * A Guest sees every Library file under the protected watermark and downloads nothing, except files
 * shared with them (lib/guest-share-rules.ts). From a file's page, or for several files selected in
 * the Library, a Guest asks for one of two levels with an optional message:
 *
 *   viewer   see it clean (no watermark), no downloads,
 *   full     see it clean and download it.
 *
 * The ask is one request in the Requests queue (type `guest_access`, one row per file in
 * asset_request_files). Everyone who works the queue (See Requests: Approvers and Admins by default)
 * gets a bell notice and approves or denies each file, or all of them at once. Approving shares the
 * file with the Guest at the asked level (the stronger level wins; nothing is ever lowered). Restricted
 * and expired files stay watermarked for the Guest even after approval, as for a Viewer; the queue
 * says so next to those files. When every file is decided, the request reads Fulfilled (at least one
 * approved) or Declined (all denied), and the Guest gets one bell notice with the outcome.
 *
 * A Guest never has two pending asks for the same file (a partial unique index backs this), and a
 * file already shared at the asked level (or higher) is not asked for again.
 */

import { parseAccessExpiry } from "./access-expiry-rules";
import { GUEST_SHARE_LEVEL_LABEL, isGuestShareLevel, type GuestShareLevel } from "./guest-share-rules";

export const GUEST_ACCESS_TYPE = "guest_access";

/** Most files one ask may carry (the Library's bulk limit). */
export const GUEST_ACCESS_MAX_FILES = 50;
/** Longest message a Guest may add. */
export const GUEST_ACCESS_MESSAGE_MAX = 1000;

export const GUEST_ACCESS_NOT_READY =
  "Asking for access needs the 20261101120000_guest_access_requests.sql migration. Ask the Director to apply it.";
export const GUEST_ACCESS_GUESTS_ONLY = "Only guests ask for access to files this way. Everyone else already sees every approved file.";

/** How a Guest's choice reads, in the request form and the queue. */
export const GUEST_ACCESS_LEVEL_LABEL: Record<GuestShareLevel, string> = {
  viewer: "See it clean",
  full: "See it clean and download it",
};

export type GuestAccessDecision = "pending" | "approved" | "denied";

export type GuestAccessInput = { assetIds: string[]; level: GuestShareLevel; message: string | null };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Body of POST /api/requests/guest-access: `{ asset_ids, level, message? }`. */
export function parseGuestAccessBody(body: unknown): { error: string } | { input: GuestAccessInput } {
  if (!body || typeof body !== "object") return { error: "Send the files you want to see." };
  const raw = body as { asset_ids?: unknown; level?: unknown; message?: unknown };
  if (!Array.isArray(raw.asset_ids)) return { error: "Send the files you want to see." };
  const ids: string[] = [];
  for (const value of raw.asset_ids) {
    if (typeof value !== "string" || !UUID_RE.test(value.trim())) return { error: "One of those files was not found." };
    const id = value.trim().toLowerCase();
    if (!ids.includes(id)) ids.push(id);
  }
  if (ids.length === 0) return { error: "Pick at least one file." };
  if (ids.length > GUEST_ACCESS_MAX_FILES) return { error: `Ask for at most ${GUEST_ACCESS_MAX_FILES} files at a time.` };
  if (!isGuestShareLevel(raw.level)) return { error: "Choose what you need: see it clean, or see it clean and download it." };
  let message: string | null = null;
  if (raw.message != null) {
    if (typeof raw.message !== "string") return { error: "The message must be text." };
    const clean = raw.message.replace(/\r\n/g, "\n").trim();
    if (clean.length > GUEST_ACCESS_MESSAGE_MAX) return { error: `Keep the message under ${GUEST_ACCESS_MESSAGE_MAX} characters.` };
    message = clean || null;
  }
  return { input: { assetIds: ids, level: raw.level, message } };
}

/** What the server knows about one asked-for file, for this Guest. */
export type GuestAccessCandidate = {
  id: string;
  /** Null when the file does not exist. */
  status: string | null;
  purged: boolean;
  /** The Guest's current level on it (direct share or a collection they were added to), or null. */
  shared: GuestShareLevel | null;
  /** The Guest already has a pending ask for it. */
  pending: boolean;
};

export type GuestAccessSkip = { id: string; reason: string };

export const SKIP_REASONS = {
  missing: "That file was not found.",
  unavailable: "This file can't be shared right now.",
  shared: "You already have this access.",
  pending: "You already asked for this file. An approver will answer soon.",
} as const;

/** Statuses a Guest may ask about: the ones a file share can be saved for (lib/guest-share-rules.ts). */
const ASKABLE = new Set(["approved", "restricted"]);

/** The stronger of two levels (null counts as none). */
export function strongerLevel(a: GuestShareLevel | null, b: GuestShareLevel | null): GuestShareLevel | null {
  if (a === "full" || b === "full") return "full";
  return a ?? b;
}

/** Whether `have` already covers `want`. */
export function levelCovers(have: GuestShareLevel | null, want: GuestShareLevel): boolean {
  return have === "full" || (have === "viewer" && want === "viewer");
}

/** Which asked-for files go into the request, and why the others do not. Order follows the ask. */
export function planGuestAccess(
  candidates: readonly GuestAccessCandidate[],
  level: GuestShareLevel,
): { ask: string[]; skipped: GuestAccessSkip[] } {
  const ask: string[] = [];
  const skipped: GuestAccessSkip[] = [];
  for (const file of candidates) {
    if (!file.status) skipped.push({ id: file.id, reason: SKIP_REASONS.missing });
    else if (file.purged || !ASKABLE.has(file.status)) skipped.push({ id: file.id, reason: SKIP_REASONS.unavailable });
    else if (levelCovers(file.shared, level)) skipped.push({ id: file.id, reason: SKIP_REASONS.shared });
    else if (file.pending) skipped.push({ id: file.id, reason: SKIP_REASONS.pending });
    else ask.push(file.id);
  }
  return { ask, skipped };
}

/** The request's title in the queue and the bell. */
export function guestAccessTitle(count: number, firstName: string | null): string {
  const name = (firstName ?? "").replace(/\s+/g, " ").trim();
  if (count === 1 && name) return `Access to ${name}`.slice(0, 160);
  return `Access to ${count} ${count === 1 ? "file" : "files"}`;
}

/** The request's status from its files: new until someone decides, then in progress, then closed. */
export function guestAccessStatus(decisions: readonly GuestAccessDecision[]): "new" | "in_progress" | "fulfilled" | "declined" {
  if (decisions.length === 0 || decisions.every((d) => d === "pending")) return "new";
  if (decisions.some((d) => d === "pending")) return "in_progress";
  return decisions.some((d) => d === "approved") ? "fulfilled" : "declined";
}

/** Body of POST /api/requests/[id]/files: `{ decisions: [{ asset_id, decision }] }` or `{ all: "approve" | "deny" }`. */
export type GuestAccessDecisionInput = { all: "approve" | "deny" } | { decisions: { assetId: string; decision: "approve" | "deny" }[] };

/**
 * `expires` (Oct 29, 2026, item 5): how long approved access lasts, "never" (default), "1d", "1w",
 * "1m", or the last day as YYYY-MM-DD (lib/access-expiry-rules.ts). `expiresAt` is null for Never.
 */
export function parseGuestDecisionBody(
  body: unknown,
  now: number = Date.now(),
): { error: string } | { input: GuestAccessDecisionInput; reason: string | null; expiresAt: string | null } {
  if (!body || typeof body !== "object") return { error: "Choose Approve or Deny." };
  const raw = body as { all?: unknown; decisions?: unknown; reason?: unknown; expires?: unknown };
  let reason: string | null = null;
  if (raw.reason != null) {
    if (typeof raw.reason !== "string") return { error: "The note must be text." };
    reason = raw.reason.trim().slice(0, 2000) || null;
  }
  const expiry = parseAccessExpiry(raw.expires ?? "never", now);
  if (!expiry.ok) return { error: expiry.error };
  const expiresAt = expiry.unchanged ? null : expiry.expiresAt;
  if (raw.all === "approve" || raw.all === "deny") return { input: { all: raw.all }, reason, expiresAt };
  if (!Array.isArray(raw.decisions) || raw.decisions.length === 0) return { error: "Choose Approve or Deny." };
  const decisions: { assetId: string; decision: "approve" | "deny" }[] = [];
  for (const item of raw.decisions) {
    const row = item as { asset_id?: unknown; decision?: unknown } | null;
    const assetId = row && typeof row.asset_id === "string" ? row.asset_id.trim().toLowerCase() : "";
    if (!row || !UUID_RE.test(assetId)) return { error: "One of those files was not found." };
    if (row.decision !== "approve" && row.decision !== "deny") return { error: "Choose Approve or Deny." };
    if (decisions.some((d) => d.assetId === assetId)) continue;
    decisions.push({ assetId, decision: row.decision });
  }
  if (decisions.length > GUEST_ACCESS_MAX_FILES) return { error: `Decide at most ${GUEST_ACCESS_MAX_FILES} files at a time.` };
  return { input: { decisions }, reason, expiresAt };
}

/** The pending files a decision body touches (files already decided are left alone). */
export function decisionsFor(
  input: GuestAccessDecisionInput,
  pending: readonly string[],
): { assetId: string; decision: "approve" | "deny" }[] {
  if ("all" in input) return pending.map((assetId) => ({ assetId, decision: input.all }));
  const open = new Set(pending);
  return input.decisions.filter((d) => open.has(d.assetId));
}

/**
 * Why approving still leaves this file watermarked for the Guest (shown to approvers next to the
 * file), or null when approving makes it clean.
 */
export function staysWatermarkedNote(file: { status: string; expired: boolean }): string | null {
  if (file.expired) return "Expired: stays watermarked for the guest even if you approve.";
  if (file.status === "restricted") return "Restricted: stays watermarked for the guest even if you approve.";
  return null;
}

/** The Guest's bell notice once every file is decided. */
export function guestAccessAnswerTitle(input: { approved: number; denied: number }): string {
  const { approved, denied } = input;
  if (approved > 0 && denied === 0) return approved === 1 ? "Your access request was approved" : `Your access request for ${approved} files was approved`;
  if (approved === 0) return denied === 1 ? "Your access request was declined" : `Your access request for ${denied} files was declined`;
  return `Your access request: ${approved} approved, ${denied} declined`;
}

/** How one file's answer reads to the Guest. */
export function guestDecisionLabel(decision: GuestAccessDecision, level: GuestShareLevel): string {
  if (decision === "pending") return "Waiting for an answer";
  if (decision === "denied") return "Declined";
  return level === "full" ? "Approved: see it clean and download it" : "Approved: see it clean";
}

export { GUEST_SHARE_LEVEL_LABEL };

/** One file of a guest's access request as the request page shows it (lib/guest-access-views.ts). */
export type GuestAccessFileView = {
  assetId: string;
  filename: string;
  /** Signed grid picture for the person looking, or "" (file-type card). */
  thumb: string;
  /** "See it clean" / "See it clean and download it". */
  asked: string;
  decision: "pending" | "approved" | "denied";
  /** "Approved by jane · Oct 28" and the like; null while pending. */
  decided: string | null;
  /** Restricted or expired: approving still leaves it watermarked for the guest. */
  note: string | null;
  /** What the guest already has on it, e.g. "Already sees it clean". */
  current: string | null;
  /**
   * For an approved file (Oct 29, 2026, item 5): "live" while the guest's share counts, with its end
   * (`accessEnds`, ISO, null for never); "ended" once the share ended or was removed.
   */
  access?: "live" | "ended";
  accessEnds?: string | null;
};

// ---------------------------------------------------------------------------------------------
// "Only files I can fully use" (the Library filter)
// ---------------------------------------------------------------------------------------------

/**
 * A file this person can fully use: they see it clean and may download it. Viewers and up: approved
 * and not expired (restricted and expired files are watermarked or have downloads off). A Guest:
 * the same, and shared with them with Full access (directly or through a collection).
 */
export function fullyUsable(
  who: { role: string; guestFiles?: readonly { assetId: string; level: GuestShareLevel }[] },
  file: { id: string; status: string; expired_at?: string | null },
): boolean {
  if (file.status !== "approved" || file.expired_at) return false;
  if (who.role !== "guest") return true;
  return (who.guestFiles ?? []).some((grant) => grant.assetId === file.id && grant.level === "full");
}

/** The id limit for the filter's SQL: a Guest's Full-access files, or null (no id limit) for everyone else. */
export function usableOnlyIds(who: { role: string; guestFiles?: readonly { assetId: string; level: GuestShareLevel }[] }): string[] | null {
  if (who.role !== "guest") return null;
  return [...new Set((who.guestFiles ?? []).filter((grant) => grant.level === "full").map((grant) => grant.assetId))];
}

/** Show the filter when some matching file is limited for this person, or when it is already on. */
export function showUsableFilter(input: { limited: number | null | undefined; on: boolean }): boolean {
  return input.on || (input.limited ?? 0) > 0;
}
