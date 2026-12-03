/**
 * Access that ends on a date (Oct 29, 2026, item 5). Pure: no database or network.
 *
 * Approving a guest's access request (one file or all of them) and the file page's Share dialog
 * (a person's share, and the "Anyone with the link" link) take the same choice: 1 day, 1 week,
 * 1 month, a date, or Never (the default). The end time is stored on the grant itself:
 * `asset_guest_shares.expires_at` for a person, `library_share_links.expires_at` for a link.
 *
 * After it passes, the grant simply stops counting, on the server, on every request: the Guest's
 * files are read with `expires_at > now()` (lib/guest-shares.ts), so the file goes back to the
 * watermark and no downloads (file page, Library, search, "Only files I can fully use", the download
 * routes); an expired share link answers like any other expired link (the page is not found and its
 * downloads stop). Nothing is deleted; the row keeps its date.
 */

import { expiresAtFromDate } from "./asset-expiry-rules";

export const ACCESS_EXPIRY_CHOICES = ["never", "1d", "1w", "1m", "date"] as const;
export type AccessExpiryChoice = (typeof ACCESS_EXPIRY_CHOICES)[number];

export const ACCESS_EXPIRY_LABEL: Record<AccessExpiryChoice, string> = {
  never: "Never",
  "1d": "1 day",
  "1w": "1 week",
  "1m": "1 month",
  date: "Choose a date",
};

export const ACCESS_EXPIRY_MIGRATION =
  "Access that ends on a date needs the 20261102120000_access_expiry.sql migration. Ask the Director to apply it, or choose Never.";

const DAY_MS = 24 * 60 * 60 * 1000;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isAccessExpiryChoice(value: unknown): value is AccessExpiryChoice {
  return typeof value === "string" && (ACCESS_EXPIRY_CHOICES as readonly string[]).includes(value);
}

/** One calendar month later (UTC), clamped to the month's last day (Jan 31 → Feb 28). */
function addMonthUtc(at: Date): Date {
  const year = at.getUTCFullYear();
  const month = at.getUTCMonth() + 1;
  const last = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return new Date(
    Date.UTC(year, month, Math.min(at.getUTCDate(), last), at.getUTCHours(), at.getUTCMinutes(), at.getUTCSeconds(), at.getUTCMilliseconds()),
  );
}

/**
 * When access given now with `choice` ends (ISO), or null for Never. A date (YYYY-MM-DD) means
 * access lasts through that whole day (UTC): it ends at the start of the next day. Errors are plain
 * words for the person choosing.
 */
export function accessExpiresAt(
  choice: AccessExpiryChoice,
  date: string | null | undefined,
  now: number = Date.now(),
): { ok: true; expiresAt: string | null } | { ok: false; error: string } {
  switch (choice) {
    case "never":
      return { ok: true, expiresAt: null };
    case "1d":
      return { ok: true, expiresAt: new Date(now + DAY_MS).toISOString() };
    case "1w":
      return { ok: true, expiresAt: new Date(now + 7 * DAY_MS).toISOString() };
    case "1m":
      return { ok: true, expiresAt: addMonthUtc(new Date(now)).toISOString() };
    case "date": {
      const day = typeof date === "string" ? date.trim() : "";
      const start = DATE_RE.test(day) ? expiresAtFromDate(day) : null;
      if (!start) return { ok: false, error: "Choose the last day of access." };
      const end = new Date(Date.parse(start) + DAY_MS);
      if (end.getTime() <= now) return { ok: false, error: "That date has passed. Choose today or later." };
      if (end.getTime() > now + 5 * 366 * DAY_MS) return { ok: false, error: "Choose a date within five years, or Never." };
      return { ok: true, expiresAt: end.toISOString() };
    }
  }
}

const ISO_TIME_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?(Z|[+-]\d{2}:\d{2})$/;

/**
 * The `expires` field of a request body: absent means "leave it as it is" (`unchanged`); otherwise
 * "never", "1d", "1w", "1m", a date (YYYY-MM-DD, the last day, through its end in UTC), or an exact
 * end time (ISO with a zone; the pages send the end of the chosen day in the browser's time zone).
 */
export function parseAccessExpiry(
  value: unknown,
  now: number = Date.now(),
): { ok: true; unchanged: true } | { ok: true; unchanged: false; expiresAt: string | null } | { ok: false; error: string } {
  if (value === undefined) return { ok: true, unchanged: true };
  if (value === null) return { ok: true, unchanged: false, expiresAt: null };
  if (typeof value !== "string") return { ok: false, error: "Choose how long access lasts." };
  const raw = value.trim();
  if (ISO_TIME_RE.test(raw)) {
    const at = Date.parse(raw);
    if (Number.isNaN(at)) return { ok: false, error: "Choose the last day of access." };
    if (at <= now) return { ok: false, error: "That date has passed. Choose today or later." };
    if (at > now + 5 * 366 * DAY_MS) return { ok: false, error: "Choose a date within five years, or Never." };
    return { ok: true, unchanged: false, expiresAt: new Date(at).toISOString() };
  }
  if (DATE_RE.test(raw)) {
    const parsed = accessExpiresAt("date", raw, now);
    return parsed.ok ? { ok: true, unchanged: false, expiresAt: parsed.expiresAt } : parsed;
  }
  if (!isAccessExpiryChoice(raw) || raw === "date") return { ok: false, error: "Choose how long access lasts." };
  const parsed = accessExpiresAt(raw, null, now);
  return parsed.ok ? { ok: true, unchanged: false, expiresAt: parsed.expiresAt } : parsed;
}

/** Whether a grant ending at `expiresAt` still counts at `now` (null: never ends). */
export function accessLive(expiresAt: string | null | undefined, now: number = Date.now()): boolean {
  if (!expiresAt) return true;
  const at = Date.parse(expiresAt);
  return Number.isNaN(at) || at > now;
}

/** "Never expires", or "Until Oct 30, 2026, 3:15 PM" (the browser's own time zone when run there). */
export function accessExpiryLabel(expiresAt: string | null | undefined, options: { timeZone?: string } = {}): string {
  if (!expiresAt) return "Never expires";
  const at = new Date(expiresAt);
  if (Number.isNaN(at.getTime())) return "Never expires";
  const words = at.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
    ...(options.timeZone ? { timeZone: options.timeZone } : {}),
  });
  return `Until ${words}`;
}

/** The last day of access as YYYY-MM-DD (UTC) for a date field, or "" for Never. */
export function accessExpiryDateValue(expiresAt: string | null | undefined): string {
  if (!expiresAt) return "";
  const at = Date.parse(expiresAt);
  if (Number.isNaN(at)) return "";
  return new Date(at - 1).toISOString().slice(0, 10);
}

type Level = "viewer" | "full";

/**
 * Approving a guest's request when they may already have a share of this file. Never lowers what
 * they have now: a stronger level wins; a weaker ask changes nothing. At the same level the later
 * end wins (Never is latest). A stronger ask brings its own end date (the approver chose it for
 * that level). An expired share counts as none.
 */
export function mergeGuestGrant(
  current: { level: Level; expiresAt: string | null } | null,
  asked: { level: Level; expiresAt: string | null },
  now: number = Date.now(),
): { level: Level; expiresAt: string | null } {
  const live = current && accessLive(current.expiresAt, now) ? current : null;
  if (!live) return { ...asked };
  if (live.level === asked.level) {
    if (!live.expiresAt || !asked.expiresAt) return { level: live.level, expiresAt: null };
    return { level: live.level, expiresAt: Date.parse(asked.expiresAt) > Date.parse(live.expiresAt) ? asked.expiresAt : live.expiresAt };
  }
  if (live.level === "full") return { ...live };
  return { ...asked };
}
