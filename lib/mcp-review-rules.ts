/**
 * Rules for the AI connector's Review tools (phase 3). Pure: no database, cookies, or network.
 *
 * - Status moves: which decisions a file can take from where it is. They are the moves the
 *   Review page and the file page offer, so an AI app cannot reach a status a person could not.
 * - Approval readiness: the blockers Approve checks, in the same order, for previews and the
 *   review queue. The decision itself re-checks everything on the server (lib/review-decisions.ts).
 * - Expiry changes that remove or shorten a file's life, and link edits that let more people in,
 *   for longer, or with more access. Both make a tool ask the person first.
 * - What changed between two file versions, for the reviewer.
 */

import { hasRole, type AppRole } from "./auth-rules";
import { hasLevel, type AiLevel } from "./ai-levels";
import { bulkActionsEnabled, type FeatureFlags } from "./feature-flags";
import { formatBytesShort } from "./originals-config";
import { PRIVACY_ITEM_LABELS, type PrivacyItem, type PrivacyState } from "./photo-release-rules";
import type { ShareGate } from "./share-access-rules";

// ---------------------------------------------------------------------------
// Status moves
// ---------------------------------------------------------------------------

export const REVIEW_DECISIONS = ["approve", "restrict", "reject", "lift"] as const;
export type ReviewDecision = (typeof REVIEW_DECISIONS)[number];

export type DecisionStatus = "approved" | "restricted" | "rejected";

export type DecisionTarget = { status: string; purged?: boolean };

export type TransitionResult = { ok: true; to: DecisionStatus } | { ok: false; reason: string };

/**
 * Where each decision may start. Review lists Pending and sent-back (Rejected) files with
 * Approve, Restrict, and Reject; the file page restricts an Approved file and lifts a Restricted
 * one. A sent-back file can be approved or restricted straight from Review ("un-reject"), or
 * rejected again with a new reason. Archived files are never decided here.
 */
export const DECISION_MOVES: Record<ReviewDecision, Readonly<Partial<Record<string, DecisionStatus>>>> = {
  approve: { pending: "approved", rejected: "approved" },
  restrict: { pending: "restricted", rejected: "restricted", approved: "restricted" },
  reject: { pending: "rejected", rejected: "rejected" },
  lift: { restricted: "approved" },
};

const ARCHIVED_REASON = "This file is archived. Archived files stay out of the library and are not reviewed here.";
const WAITING_ONLY = "Only files waiting in Review (Pending or sent back) can be rejected. Restrict an approved file instead.";

const DECISION_REFUSALS: Record<ReviewDecision, Readonly<Partial<Record<string, string>>> & { other: string }> = {
  approve: {
    approved: "This file is already Approved.",
    restricted: "This file is Restricted. Use lift_restriction to make it Approved again.",
    archived: ARCHIVED_REASON,
    other: "This file cannot be approved.",
  },
  restrict: {
    restricted: "This file is already Restricted.",
    archived: ARCHIVED_REASON,
    other: "This file cannot be restricted.",
  },
  reject: {
    approved: WAITING_ONLY,
    restricted: WAITING_ONLY,
    archived: ARCHIVED_REASON,
    other: "This file cannot be rejected.",
  },
  lift: { other: "This file is not restricted." },
};

export const PURGED_DECISION_REASON =
  "Its stored files were deleted 30 days after it was rejected. Ask for the file to be uploaded again.";

/** Whether a decision may run on a file in this status, and what status it ends in. */
export function reviewTransition(decision: ReviewDecision, target: DecisionTarget): TransitionResult {
  const to = DECISION_MOVES[decision][target.status];
  if (!to) {
    const refusals = DECISION_REFUSALS[decision];
    return { ok: false, reason: refusals[target.status] ?? refusals.other };
  }
  // A file whose stored copies are gone cannot go live again; re-rejecting it only edits the reason.
  if (target.purged && to !== "rejected") return { ok: false, reason: PURGED_DECISION_REASON };
  return { ok: true, to };
}

/** Review's "Approve all", "Restrict all", and "Reject all" exist only while bulk actions are on. */
export function decisionBatchRefusal(count: number, flags: FeatureFlags): string | null {
  if (count <= 1 || bulkActionsEnabled(flags)) return null;
  return "Bulk actions are turned off in ALMDAM, so decide one file at a time.";
}

/**
 * Access requests share a restricted file or lift its restriction: Review-level work, even
 * though fulfilling a file request only needs Contribute.
 */
export function accessFulfilRefusal(levels: readonly AiLevel[]): string | null {
  if (hasLevel(levels, "review")) return null;
  return "Access requests share a restricted file or lift its restriction, which needs the Review level. Connect the AI app again and allow Review, or handle it in ALMDAM.";
}

// ---------------------------------------------------------------------------
// Approval readiness
// ---------------------------------------------------------------------------

export const PHI_CHECK_BLOCKER = "Possible private health information was flagged. A person must check the flagged areas (phi_checked) before approving.";

export type ApprovalInput = {
  status: string;
  purged?: boolean;
  /** Message from approveExpiryBlock, or null. */
  expiryBlock: string | null;
  /** A live link to an expired or revoked photo release, while that blocks Approve. */
  releaseBlocked: boolean;
  /** The privacy checklist is required (both photo-release toggles on). */
  checklistRequired: boolean;
  gate: { canApprove: boolean; blockers: readonly string[] } | null;
  /** An open PHI flag that needs review (only while PHI flags are on). */
  phiOpen: boolean;
};

export type ApprovalReadiness = {
  ready: boolean;
  blockers: string[];
  /** Only the PHI check is missing: approve_assets with phi_checked can go ahead after confirmation. */
  onlyPhiCheck: boolean;
};

/** What stands between a file and Approve, in the order the server checks it. */
export function approvalReadiness(input: ApprovalInput): ApprovalReadiness {
  const blockers: string[] = [];
  const move = reviewTransition("approve", { status: input.status, purged: input.purged });
  if (!move.ok) blockers.push(move.reason);
  if (input.expiryBlock) blockers.push(input.expiryBlock);
  if (input.releaseBlocked) blockers.push("A linked photo release has expired or was revoked. Unlink it before approving.");
  if (input.checklistRequired && input.gate && !input.gate.canApprove) {
    blockers.push(...input.gate.blockers.map((text) => `Privacy checklist: ${text}`));
  }
  const otherCount = blockers.length;
  if (input.phiOpen) blockers.push(PHI_CHECK_BLOCKER);
  return { ready: blockers.length === 0, blockers, onlyPhiCheck: input.phiOpen && otherCount === 0 };
}

// ---------------------------------------------------------------------------
// Privacy marks
// ---------------------------------------------------------------------------

export type PrivacyCheckEffect = "same" | "stricter" | "clears" | "attests";

/**
 * What one checklist answer does to Approve:
 * - "clears": unticks a ticked item, or answers that no identifiable people are shown (which drops
 *   the photo-release requirement);
 * - "attests": ticks an item, saying a person checked the file;
 * - "stricter": answers Yes to identifiable people, which only adds requirements;
 * - "same": the answer is already recorded.
 * Clearing and attesting both ask the person first, so an AI app never unblocks Approve alone.
 */
export function privacyCheckEffect(
  check: { item: PrivacyItem; checked: boolean; intended_uses?: readonly string[] | null },
  state: PrivacyState,
): PrivacyCheckEffect {
  const current = state[check.item]?.checked;
  if (current === check.checked) {
    // Ticking "Scope matches" again for different uses is a new answer about the file.
    const before = [...(state[check.item]?.intended_uses ?? [])].sort().join(",");
    const after = [...(check.intended_uses ?? [])].sort().join(",");
    return check.item === "scope_matches" && check.checked && before !== after ? "attests" : "same";
  }
  if (check.item === "contains_people") return check.checked ? "stricter" : "clears";
  if (check.checked) return "attests";
  return current ? "clears" : "same";
}

/** Plain words for one checklist answer. */
export function privacyCheckLabel(check: { item: PrivacyItem; checked: boolean }): string {
  if (check.item === "contains_people") {
    return `${PRIVACY_ITEM_LABELS.contains_people}: ${check.checked ? "Yes" : "No"}`;
  }
  return `${check.checked ? "Tick" : "Untick"} “${PRIVACY_ITEM_LABELS[check.item]}”`;
}

// ---------------------------------------------------------------------------
// Expiry changes
// ---------------------------------------------------------------------------

function timeOf(iso: string | null | undefined): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  return Number.isNaN(t) ? null : t;
}

function dayOf(t: number): string {
  return new Date(t).toISOString().slice(0, 10);
}

/**
 * Why an expiry change needs the person to agree: it removes the date, moves it earlier, makes
 * the file expire right away, or switches what happens on the date to archive (downloads off for
 * everyone). Setting a first date in the future, or a later one, is not a cut.
 */
export function expiryChangeReasons(input: {
  current: { expiresAt: string | null; action: string | null };
  next: { expiresAt: string | null; action: "restrict" | "archive" };
  now?: number;
}): string[] {
  const now = input.now ?? Date.now();
  const current = timeOf(input.current.expiresAt);
  const next = timeOf(input.next.expiresAt);
  const reasons: string[] = [];
  if (current !== null && next === null) {
    reasons.push(`It removes the expiry date (${dayOf(current)}), so the file no longer expires.`);
  }
  if (next !== null && dayOf(next) <= dayOf(now)) {
    reasons.push("The new date is today or earlier, so the file expires right away.");
  } else if (current !== null && next !== null && next < current) {
    reasons.push(`It moves the expiry date earlier, from ${dayOf(current)} to ${dayOf(next)}.`);
  }
  const wasArchive = input.current.action === "archive" && current !== null;
  if (next !== null && input.next.action === "archive" && !wasArchive) {
    reasons.push("On the expiry date the file will be archived, which turns downloads off for everyone.");
  }
  return reasons;
}

// ---------------------------------------------------------------------------
// Link widening
// ---------------------------------------------------------------------------

/** How far a link reaches: link only (anyone with it) > password (anyone who knows it) > sign-in. */
const GATE_REACH: Record<ShareGate, number> = { login: 0, password: 1, link: 2 };

export type ShareLinkState = {
  active: boolean;
  gate: ShareGate;
  allowedEmails: readonly string[];
  allowedMinRole: AppRole | null;
  expiresAt: string | null;
  /** Gallery links: visitors may download a ZIP. */
  allowDownload?: boolean;
  /** Share links: full files or watermarked copies. */
  delivery?: "full" | "watermarked";
};

function lower(list: readonly string[]): string[] {
  return list.map((item) => item.trim().toLowerCase()).filter(Boolean);
}

/** Sign-in links: does the new audience include anyone the old one did not? */
function signInAudienceWidening(before: ShareLinkState, after: ShareLinkState): string[] {
  const beforeEmails = lower(before.allowedEmails);
  const afterEmails = lower(after.allowedEmails);
  const beforeAnyone = beforeEmails.length === 0 && !before.allowedMinRole;
  if (beforeAnyone) return [];
  if (afterEmails.length === 0 && !after.allowedMinRole) {
    return ["Any signed-in ALMDAM person could open it, not only the people or roles listed now."];
  }
  const out: string[] = [];
  if (after.allowedMinRole && (!before.allowedMinRole || !hasRole(after.allowedMinRole, before.allowedMinRole))) {
    out.push(`Everyone with the ${after.allowedMinRole} role or higher could open it.`);
  }
  const added = afterEmails.filter((email) => !beforeEmails.includes(email));
  if (added.length > 0) out.push(`It adds people who may open it: ${added.join(", ")}.`);
  return out;
}

/**
 * Ways an edit lets more people in, for longer, or with more access: turning a link back on,
 * removing a password or sign-in, widening a sign-in list, extending or removing the expiry,
 * allowing downloads, or sending full files instead of watermarked copies.
 */
export function shareLinkWidening(before: ShareLinkState, after: ShareLinkState): string[] {
  const out: string[] = [];
  if (!before.active && after.active) out.push("It turns the link back on.");
  if (GATE_REACH[after.gate] > GATE_REACH[before.gate]) {
    out.push(
      after.gate === "link"
        ? "Anyone with the link could open it, with no password or sign-in."
        : "Anyone with the link and the password could open it, not only signed-in ALMDAM people.",
    );
  } else if (before.gate === "login" && after.gate === "login") {
    out.push(...signInAudienceWidening(before, after));
  }
  const beforeEnd = timeOf(before.expiresAt);
  const afterEnd = timeOf(after.expiresAt);
  if (beforeEnd !== null && afterEnd === null) out.push("It would no longer expire.");
  else if (beforeEnd !== null && afterEnd !== null && afterEnd > beforeEnd) {
    out.push(`It stays open longer, until ${dayOf(afterEnd)}.`);
  }
  if (!before.allowDownload && after.allowDownload) out.push("It lets visitors download the files.");
  if (before.delivery === "watermarked" && after.delivery === "full") {
    out.push("It shares the full files instead of watermarked copies.");
  }
  return out;
}

export const UPLOAD_ACCESS_MODES = ["open", "password", "invite_only"] as const;
export type UploadAccessMode = (typeof UPLOAD_ACCESS_MODES)[number];

/** Open (anyone with the link) > password > invite only (listed emails). */
const UPLOAD_REACH: Record<UploadAccessMode, number> = { invite_only: 0, password: 1, open: 2 };

export type UploadLinkState = {
  active: boolean;
  expiresAt: string | null;
  accessMode: UploadAccessMode;
  inviteEmails: readonly string[];
  autoApprove: boolean;
  sharedGallery: boolean;
  /** Top-level types, like "image". Empty means every type. */
  allowedTypes: readonly string[];
  maxFileBytes: number | null;
  maxFiles: number | null;
};

function limitRaised(before: number | null, after: number | null): boolean {
  if (before === null) return false;
  return after === null || after > before;
}

/**
 * Ways an upload-link edit lets more people send files, for longer, or with less review:
 * reopening it, extending or removing its expiry, loosening who may use it, adding invitees,
 * auto-approve, the shared gallery, more file types, or higher limits.
 */
export function uploadLinkWidening(before: UploadLinkState, after: UploadLinkState): string[] {
  const out: string[] = [];
  if (!before.active && after.active) out.push("It reopens the link, so people can send files again.");
  const beforeEnd = timeOf(before.expiresAt);
  const afterEnd = timeOf(after.expiresAt);
  if (beforeEnd !== null && afterEnd === null) out.push("It would no longer expire.");
  else if (beforeEnd !== null && afterEnd !== null && afterEnd > beforeEnd) {
    out.push(`It stays open longer, until ${dayOf(afterEnd)}.`);
  }
  if (UPLOAD_REACH[after.accessMode] > UPLOAD_REACH[before.accessMode]) {
    out.push(
      after.accessMode === "open"
        ? "Anyone with the link could send files, with no password or invite."
        : "Anyone with the link and the password could send files, not only invited people.",
    );
  } else if (before.accessMode === "invite_only" && after.accessMode === "invite_only") {
    const was = lower(before.inviteEmails);
    const added = lower(after.inviteEmails).filter((email) => !was.includes(email));
    if (added.length > 0) out.push(`It invites more people: ${added.join(", ")}.`);
  }
  if (!before.autoApprove && after.autoApprove) {
    out.push("Files sent through it could be approved without review while the privacy checklist is off.");
  }
  if (!before.sharedGallery && after.sharedGallery) out.push("Visitors would see the files sent through this link.");
  const beforeTypes = lower(before.allowedTypes);
  const afterTypes = lower(after.allowedTypes);
  if (beforeTypes.length > 0 && (afterTypes.length === 0 || afterTypes.some((type) => !beforeTypes.includes(type)))) {
    out.push("It accepts more kinds of files.");
  }
  if (limitRaised(before.maxFileBytes, after.maxFileBytes)) out.push("It accepts bigger files.");
  if (limitRaised(before.maxFiles, after.maxFiles)) out.push("It accepts more files.");
  return out;
}

// ---------------------------------------------------------------------------
// Who can open a link (tool words <-> ALMDAM gates)
// ---------------------------------------------------------------------------

export const LINK_OPENERS = ["anyone_with_link", "password", "signed_in"] as const;
export type LinkOpener = (typeof LINK_OPENERS)[number];

export function gateFromOpener(opener: LinkOpener): ShareGate {
  if (opener === "password") return "password";
  if (opener === "signed_in") return "login";
  return "link";
}

export function openerFromGate(gate: ShareGate): LinkOpener {
  if (gate === "password") return "password";
  if (gate === "login") return "signed_in";
  return "anyone_with_link";
}

// ---------------------------------------------------------------------------
// Versions
// ---------------------------------------------------------------------------

/** Sizes for people: bytes and KB for small files, then MB and GB. */
export function sizeWords(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 bytes";
  if (bytes < 1024) return `${Math.round(bytes)} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return formatBytesShort(bytes);
}

export type VersionLite = {
  version_number: number;
  filename: string;
  mime_type: string;
  file_size_bytes: number;
  uploaded_by: string | null;
  created_at: string;
};

/** What changed from the previous file to the current one, in plain lines. */
export function versionDiff(previous: VersionLite | null | undefined, current: VersionLite | null | undefined): {
  from: number | null;
  to: number | null;
  changes: string[];
} {
  if (!current) return { from: null, to: null, changes: ["No file versions are recorded."] };
  if (!previous) return { from: null, to: current.version_number, changes: ["This is the first file. There is nothing to compare."] };
  const changes: string[] = [];
  if (previous.filename !== current.filename) changes.push(`File name changed from “${previous.filename}” to “${current.filename}”.`);
  if (previous.mime_type !== current.mime_type) changes.push(`File type changed from ${previous.mime_type} to ${current.mime_type}.`);
  const before = Number(previous.file_size_bytes) || 0;
  const after = Number(current.file_size_bytes) || 0;
  if (before !== after) {
    const sign = after > before ? "+" : "−";
    changes.push(`Size changed from ${sizeWords(before)} to ${sizeWords(after)} (${sign}${sizeWords(Math.abs(after - before))}).`);
  }
  if ((previous.uploaded_by ?? "") !== (current.uploaded_by ?? "")) {
    changes.push(`Uploaded by ${current.uploaded_by ?? "someone"} (the previous file was from ${previous.uploaded_by ?? "someone"}).`);
  }
  if (changes.length === 0) changes.push("Same name, type, and size as the previous file. The picture itself may still differ.");
  return { from: previous.version_number, to: current.version_number, changes };
}
