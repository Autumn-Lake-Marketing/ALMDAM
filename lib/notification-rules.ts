/** Pure notification and Slack text rules. No database or network. */

import { SITE_ORIGIN } from "./site-origin";
import { hasRole, type AppRole } from "./auth-rules";
import { can, roleAccess, type Access, type Capability } from "./access-grant-rules";

export const NOTIFICATION_KINDS = [
  "review_pending",
  "asset_expiring",
  "asset_expired",
  "release_expiring",
  "release_expired",
  "share_link_opened",
  "request_update",
  "embed_blocked",
  "phi_flagged",
  "review_request",
  "review_request_update",
  "shared_with_you",
] as const;

export type NotificationKind = (typeof NOTIFICATION_KINDS)[number];

export const ALMDAM_ORIGIN = SITE_ORIGIN;

const ALLOWED_ORIGINS = new Set([ALMDAM_ORIGIN, "http://localhost:3000"]);

export function isNotificationKind(value: string): value is NotificationKind {
  return (NOTIFICATION_KINDS as readonly string[]).includes(value);
}

/** First 8 hex characters of an id. Safe to put in a title or Slack message. */
export function shortId(id: string): string {
  const hex = id.toLowerCase().replace(/[^a-f0-9]/g, "");
  return (hex || "unknown").slice(0, 8);
}

export type RequestNotice = "submitted" | "assigned" | "fulfilled" | "updated" | "due_tomorrow" | "overdue";

/** Bell title. Truncate staff-written names. Slack still uses shortId only. */
export function quoteTitle(value: string | null | undefined, max = 60): string | null {
  const clean = (value ?? "").replace(/\s+/g, " ").trim();
  if (!clean) return null;
  const cut = clean.length > max ? `${clean.slice(0, max - 1).trimEnd()}…` : clean;
  return `“${cut}”`;
}

export function notificationTitle(input: {
  kind: NotificationKind;
  entityId?: string | null;
  days?: number | null;
  openCount?: number | null;
  day?: string | null;
  requestNotice?: RequestNotice | null;
  displayTitle?: string | null;
  count?: number | null;
  host?: string | null;
}): string {
  const id = shortId(input.entityId ?? "");
  const quoted = quoteTitle(input.displayTitle);
  switch (input.kind) {
    case "review_pending":
      if ((input.count ?? 0) > 1) return reviewPendingTitle(input.count ?? 0);
      if (quoted) return `${quoted} is waiting for review`;
      return reviewPendingTitle(1);
    case "asset_expiring":
      return assetWhen(quoted ?? "An asset", "expires", input.days);
    case "asset_expired":
      return `${quoted ?? "An asset"} has expired`;
    case "release_expiring":
      return releaseWhen(input.days);
    case "release_expired":
      return "A photo release has expired";
    case "share_link_opened":
      if (input.openCount != null && input.openCount > 0) {
        const n = input.openCount;
        const when = input.day ? ` on ${input.day}` : " today";
        return `Share link ${id} opened ${n} time${n === 1 ? "" : "s"}${when}`;
      }
      return `Share link ${id} was opened`;
    case "request_update":
      return requestTitle(quoted ?? "A request", input.requestNotice);
    case "embed_blocked": {
      const host = (input.host ?? "").trim().replace(/^https?:\/\//, "").split("/")[0]?.slice(0, 80);
      return host ? `An embed was blocked on ${host}` : "An embed was blocked";
    }
    case "phi_flagged":
      return "Approved assets flagged for PHI review";
    case "review_request":
      return quoted ? `You were asked to review ${quoted}` : "You were asked to review a file";
    case "review_request_update":
      return quoted ? `Update on your review request for ${quoted}` : "Update on a review request";
    case "shared_with_you":
      return quoted ? `${quoted} was shared with you` : "Something was shared with you";
    default:
      return `${input.kind} ${id}`;
  }
}

function assetWhen(name: string, verb: "expires", days: number | null | undefined): string {
  if (days == null || days <= 0) return `${name} ${verb} today`;
  if (days === 1) return `${name} ${verb} in 1 day`;
  return `${name} ${verb} in ${days} days`;
}

function releaseWhen(days: number | null | undefined): string {
  if (days == null || days <= 0) return "A photo release expires today";
  if (days === 1) return "A photo release expires in 1 day";
  return `A photo release expires in ${days} days`;
}

function requestTitle(name: string, notice: RequestNotice | null | undefined): string {
  if (notice === "submitted") return `New request: ${name}`;
  if (notice === "assigned") return `${name} was assigned to you`;
  if (notice === "fulfilled") return `Your request ${name} is ready`;
  if (notice === "due_tomorrow") return `${name} is due tomorrow`;
  if (notice === "overdue") return `${name} is overdue`;
  return `Your request ${name} was updated`;
}

/** Same-origin app path, or null. Rejects absolute URLs and protocol-relative paths. */
export function safeNotificationPath(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith("/") || trimmed.startsWith("//") || trimmed.includes("\\") || trimmed.includes("://")) {
    return null;
  }
  return trimmed;
}

export function notificationOrigin(value: string | null | undefined): string {
  if (!value) return ALMDAM_ORIGIN;
  const trimmed = value.trim().replace(/\/$/, "");
  return ALLOWED_ORIGINS.has(trimmed) ? trimmed : ALMDAM_ORIGIN;
}

/**
 * Slack body. Only the kind, a short id, and an absolute ALMDAM link.
 * Extra fields on the input are ignored so names and filenames cannot leak.
 */
export function buildSlackText(input: {
  kind: string;
  entityId?: string | null;
  linkPath?: string | null;
  origin?: string | null;
}): string {
  const kind = input.kind.trim() || "notice";
  const id = shortId(input.entityId ?? "");
  const origin = notificationOrigin(input.origin);
  const path = safeNotificationPath(input.linkPath);
  const url = path ? `${origin}${path}` : origin;
  return `${kind} ${id} ${url}`;
}

export function reviewPendingTitle(count: number): string {
  if (count <= 1) return "1 new upload is waiting for review";
  return `${count} new uploads are waiting for review`;
}

/** Preference row key. Several bell kinds share one switch. */
export function preferenceKey(kind: NotificationKind, notice?: RequestNotice | null): string {
  if (kind === "asset_expiring" || kind === "asset_expired") return "asset_expiry";
  if (kind === "release_expiring" || kind === "release_expired") return "release_expiry";
  if (kind === "request_update") {
    if (notice === "submitted") return "request_new";
    if (notice === "assigned") return "request_assigned";
    if (notice === "due_tomorrow" || notice === "overdue") return "request_due";
    return "request_mine";
  }
  return kind;
}

/**
 * Kinds someone can receive, and so turn off on /account. `capability` kinds go to whoever can do
 * that right now (role default or access grant): the Review queue, See Requests. `min` kinds follow
 * the role.
 */
export const NOTIFICATION_PREFERENCES = [
  { key: "review_pending", label: "New upload waiting for review", min: "approver", capability: "review_queue" },
  { key: "asset_expiry", label: "Asset expiring / expired", min: "contributor" },
  { key: "release_expiry", label: "Photo release expiring / expired", min: "approver" },
  { key: "request_new", label: "New request", min: "approver", capability: "requests" },
  { key: "request_assigned", label: "Request assigned to me", min: "approver", capability: "requests" },
  { key: "request_mine", label: "My request updated / fulfilled", min: "viewer" },
  { key: "request_due", label: "Request due / overdue", min: "approver", capability: "requests" },
  { key: "embed_blocked", label: "Embed blocked", min: "approver" },
  { key: "phi_flagged", label: "PHI flag", min: "approver", capability: "review_queue" },
  { key: "review_request", label: "Asked to review a file", min: "viewer" },
  { key: "review_request_update", label: "Reply to a review I asked for", min: "approver", capability: "review_queue" },
  { key: "shared_with_you", label: "A file or collection shared with me", min: "guest" },
] as const satisfies readonly { key: string; label: string; min: AppRole; capability?: Capability }[];

export type NotificationPreferenceKey = (typeof NOTIFICATION_PREFERENCES)[number]["key"];

/** A role alone means that role's defaults (no access grants). */
export function preferencesForRole(who: AppRole | Access): (typeof NOTIFICATION_PREFERENCES)[number][] {
  const access = typeof who === "string" ? roleAccess(who) : who;
  return NOTIFICATION_PREFERENCES.filter((item) =>
    // Only Guests are shared with one file or collection at a time (lib/guest-share-rules.ts).
    item.key === "shared_with_you"
      ? access.role === "guest"
      : "capability" in item
        ? can(access, item.capability)
        : hasRole(access.role, item.min),
  );
}

export function isPreferenceKey(value: string): value is NotificationPreferenceKey {
  return NOTIFICATION_PREFERENCES.some((item) => item.key === value);
}

/** How many of a day's opens belong in the roll-up (excludes the first-ever open). */
export function shareRollupCount(input: {
  dayCount: number;
  day: string;
  firstOpenedOn: string | null;
}): number {
  if (input.dayCount <= 0) return 0;
  if (input.firstOpenedOn && input.firstOpenedOn === input.day) {
    return Math.max(0, input.dayCount - 1);
  }
  return input.dayCount;
}

export function dedupeKey(kind: NotificationKind, parts: readonly string[]): string {
  return [kind, ...parts].join(":");
}

/**
 * Bell rows worth sending. Share-link opens and generic "updated" churn stay
 * in the activity log (and share_link_opens) and do not create a notification.
 * Due reminders still notify.
 */
export function shouldSendBell(input: {
  kind: NotificationKind;
  requestNotice?: RequestNotice | null;
}): boolean {
  if (input.kind === "share_link_opened") return false;
  if (input.kind === "request_update") {
    return (
      input.requestNotice === "submitted" ||
      input.requestNotice === "assigned" ||
      input.requestNotice === "fulfilled" ||
      input.requestNotice === "due_tomorrow" ||
      input.requestNotice === "overdue"
    );
  }
  return true;
}
