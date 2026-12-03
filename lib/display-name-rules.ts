/**
 * Display names (Review page fixes, item 11). Pure: no database or network.
 *
 * Every person has a name people see instead of their email: in the header, on Creators linked to
 * them, and in "Who made this?". It is asked for the first time they use the app after it ships
 * (the staff layout shows a form until it is set), they can change it on Account, and admins can
 * set it in Admin → Access. Nothing fills it in on its own.
 */

import { creatorNameKey } from "./creator-rules";

export const DISPLAY_NAME_MAX = 80;

export const DISPLAY_NAME_REQUIRED = "Enter the name people know you by.";
export const DISPLAY_NAME_TOO_LONG = `Keep your name to ${DISPLAY_NAME_MAX} characters or fewer.`;
export const DISPLAY_NAME_NOT_EMAIL = "Enter a name, not an email address.";
export const DISPLAY_NAME_NO_BRACKETS = "Names cannot contain < or >.";
export const DISPLAY_NAMES_NOT_READY =
  "Display names are not in the database yet. Apply 20261026120000_review_page_fixes.sql, then try again.";

export type ParsedDisplayName = { ok: true; name: string } | { ok: false; error: string };

export function parseDisplayName(value: unknown): ParsedDisplayName {
  if (typeof value !== "string") return { ok: false, error: DISPLAY_NAME_REQUIRED };
  const name = Array.from(value)
    .filter((char) => char.charCodeAt(0) >= 0x20 && char.charCodeAt(0) !== 0x7f)
    .join("")
    .trim()
    .replace(/\s+/g, " ");
  if (!name || !/\p{L}/u.test(name)) return { ok: false, error: DISPLAY_NAME_REQUIRED };
  if (name.length > DISPLAY_NAME_MAX) return { ok: false, error: DISPLAY_NAME_TOO_LONG };
  if (name.includes("@")) return { ok: false, error: DISPLAY_NAME_NOT_EMAIL };
  if (/[<>]/.test(name)) return { ok: false, error: DISPLAY_NAME_NO_BRACKETS };
  return { ok: true, name };
}

/** The staff pages wait for a name: the column exists and this person has none yet. */
export function needsDisplayName(displayName: string | null | undefined, ready: boolean): boolean {
  return ready && !(displayName ?? "").trim();
}

/**
 * Admin → Access: typed Creator names (no ALMDAM account linked) that are this person's display
 * name, compared without case or extra spaces. Offered to an admin to confirm or dismiss; never
 * linked on their own.
 */
export function isPossibleCreatorMatch(displayName: string | null | undefined, typedName: string): boolean {
  const key = creatorNameKey(displayName ?? "");
  return Boolean(key) && key === creatorNameKey(typedName);
}

export function possibleMatchLine(files: number, name: string): string {
  return `Possible match: ${files} ${files === 1 ? "file" : "files"} credited to “${name}”`;
}
