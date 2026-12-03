/**
 * Typed Creator names and ALMDAM accounts. Pure: no database or network.
 *
 * A Creator typed as a name ("ari") is a different entry from the account it may belong to
 * ("Ari Winters", arwinters@…), so the Creator filter listed both. Two things close the gap:
 *
 *   - "Who made this?" says when typed text looks like an account (`closeAccountMatch`), so the
 *     person can pick the account instead.
 *   - Admin → Creator names lists typed names with no account and lets an admin link one to an
 *     account. Every file credited to that typed name then lists the account instead, so the filter
 *     and search show the account's display name once. Nothing links on its own.
 */

import { CORE_IMPORT_CREATOR, creatorNameKey } from "./creator-rules";

export type AccountMatch = "exact" | "close";

export type MatchAccount = { displayName?: string | null; email: string };

/** Names the app writes for files with no person behind them. They are never linked to an account. */
const SYSTEM_NAMES = new Set([creatorNameKey(CORE_IMPORT_CREATOR), "unknown", "dropbox"]);
const OUTSIDE_UPLOAD_PREFIX = "outside upload:";

export function isSystemCreatorName(name: string): boolean {
  const key = creatorNameKey(name);
  return SYSTEM_NAMES.has(key) || key.startsWith(OUTSIDE_UPLOAD_PREFIX);
}

/** Letters and digits only, lower case: "Ari Winters" → "ariwinters", "a.winters" → "awinters". */
function squash(value: string): string {
  return value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
}

/** Edit distance, stopping early once it is over `max`. */
function withinEdits(a: string, b: string, max: number): boolean {
  if (Math.abs(a.length - b.length) > max) return false;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      rowMin = Math.min(rowMin, current[j]);
    }
    if (rowMin > max) return false;
    previous = current;
  }
  return previous[b.length] <= max;
}

/**
 * Whether a typed Creator name looks like this account:
 *   exact  the display name, case and spaces ignored (what Admin → Access offers as a possible match)
 *   close  the display name without spaces or dots, its first name ("ari" for "Ari Winters"), the
 *          email before the @ or one part of it ("arwinters", "jane" for jane.doe@…), or the display
 *          name with one letter off when the name is at least 6 letters ("Ari Winterz")
 * Emails, system names, and one-letter names never match.
 */
export function closeAccountMatch(typed: string, account: MatchAccount): AccountMatch | null {
  const key = creatorNameKey(typed);
  if (!key || key.includes("@") || isSystemCreatorName(key)) return null;
  const flat = squash(key);
  if (flat.length < 2) return null;
  const display = creatorNameKey(account.displayName ?? "");
  if (display && display === key) return "exact";
  const handle = account.email.toLowerCase().split("@")[0] ?? "";
  const displayFlat = squash(display);
  if (displayFlat && displayFlat === flat) return "close";
  if (squash(handle) === flat) return "close";
  const firstName = squash(display.split(" ")[0] ?? "");
  if (firstName.length >= 2 && firstName === flat && display.includes(" ")) return "close";
  if (flat.length >= 3 && handle.split(/[._+-]+/).some((part) => part.length >= 3 && part === flat)) return "close";
  if (displayFlat.length >= 6 && flat.length >= 6 && withinEdits(flat, displayFlat, 1)) return "close";
  return null;
}

/** Accounts a typed name looks like, exact matches first, then by display name. At most `limit`. */
export function rankAccountMatches<T extends MatchAccount>(
  typed: string,
  accounts: readonly T[],
  limit = 3,
): (T & { match: AccountMatch })[] {
  const out: (T & { match: AccountMatch })[] = [];
  for (const account of accounts) {
    const match = closeAccountMatch(typed, account);
    if (match) out.push({ ...account, match });
  }
  out.sort(
    (a, b) =>
      (a.match === "exact" ? 0 : 1) - (b.match === "exact" ? 0 : 1) ||
      (a.displayName ?? a.email).localeCompare(b.displayName ?? b.email),
  );
  return out.slice(0, limit);
}

export const LINK_NAME_GONE = "That name is no longer listed. Reload the page.";
export const LINK_PERSON_MISSING = "That person was not found.";
export const LINK_PERSON_INACTIVE = "That person's account is turned off. Turn it back on first, or pick someone else.";
export const LINK_SYSTEM_NAME = "That name is written by ALMDAM itself and cannot be linked to a person.";

/** The answer after linking: "Linked. 3 files credited to “ari” now show Ari Winters." */
export function linkedLine(files: number, typedName: string, personName: string): string {
  return `Linked. ${files} ${files === 1 ? "file" : "files"} credited to “${typedName}” now ${files === 1 ? "shows" : "show"} ${personName}.`;
}
