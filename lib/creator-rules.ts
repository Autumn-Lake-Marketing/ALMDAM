/**
 * Creator ("Who made this?") rules. Pure: no database, cookies, or network.
 *
 * Every file has one or more Creators. A Creator is an app user (linked by id and email) or a
 * typed name for someone outside the app (a freelancer or an agency). Creator is set at upload on
 * every path (staff Upload, Dropbox, Branding upload, AI apps, outside upload links) and is never
 * blank; after upload Approvers, Admins, and the person asked to review that file change it
 * (`canChangeCreators`, Review page fixes item 9).
 * Creator is not Source: Source (manual, upload link, Dropbox, …) stays on the asset.
 *
 * `creatorFromUploadedBy` mirrors `asset_library.creator_from_uploader` in
 * supabase/migrations/20261023120000_asset_creators.sql, which backfilled existing files and fills
 * in the uploader for any file that reaches commit with no Creator.
 */

import { hasRole } from "./auth-rules";
import { can, hasReviewRequest, type Access } from "./access-grant-rules";

export const MAX_CREATORS = 10;
export const CREATOR_NAME_MAX = 120;
export const CORE_IMPORT_CREATOR = "Branding import";

/** A Creator as the app sends it to pages and AI apps. */
export type AssetCreator = {
  name: string;
  email: string | null;
  user_id: string | null;
};

/** One "Who made this?" entry after parsing, before the user link is checked. */
export type CreatorDraft = {
  userId: string | null;
  name: string;
  email: string | null;
};

export type ParsedCreators = { ok: true; creators: CreatorDraft[] } | { ok: false; error: string };

export const CREATORS_REQUIRED = "Who made this? needs at least one person.";
export const CREATORS_TOO_MANY = `Who made this? can list at most ${MAX_CREATORS} people.`;
export const CREATOR_NAME_TOO_LONG = `Names in Who made this? must be ${CREATOR_NAME_MAX} characters or fewer.`;
export const CREATOR_BAD_ENTRY = "Each person in Who made this? needs a name, an email, or an ALMDAM user.";
export const CREATOR_UNKNOWN_USER = "Someone in Who made this? is not an ALMDAM user.";
export const CREATORS_REVIEWERS_ONLY =
  "Only approvers, admins, and the person reviewing this file can change who made it.";
export const CREATOR_USER_NOT_ALLOWED = "Outside upload links take names, not ALMDAM accounts, in Who made this?";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^<>\s@]+@[^<>\s@]+$/;
const NAMED_EMAIL_RE = /^(.*?)\s*<\s*([^<>\s@]+@[^<>\s@]+)\s*>$/;

function cleanName(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

/** `uploaded_by` → the Creator the database fills in (see the migration). */
export function creatorFromUploadedBy(
  uploadedBy: string | null | undefined,
  linkName?: string | null,
): { name: string; email: string | null } {
  const raw = (uploadedBy ?? "").trim();
  if (!raw) {
    const link = (linkName ?? "").trim();
    return { name: link ? `Outside upload: ${link}`.slice(0, CREATOR_NAME_MAX) : "Unknown", email: null };
  }
  if (raw === "core-folder-import") return { name: CORE_IMPORT_CREATOR, email: null };
  const named = NAMED_EMAIL_RE.exec(raw);
  if (named) {
    const email = named[2].toLowerCase();
    return { name: (named[1].trim() || email).slice(0, CREATOR_NAME_MAX), email };
  }
  if (EMAIL_RE.test(raw)) return { name: raw.toLowerCase().slice(0, CREATOR_NAME_MAX), email: raw.toLowerCase() };
  return { name: raw.slice(0, CREATOR_NAME_MAX).trim(), email: null };
}

/** Same person twice in one list is listed once: the user, else the email, else the name. */
export function creatorKey(creator: { userId?: string | null; email?: string | null; name: string }): string {
  if (creator.userId) return `u:${creator.userId.toLowerCase()}`;
  if (creator.email) return `e:${creator.email.toLowerCase()}`;
  return `n:${cleanName(creator.name).toLowerCase()}`;
}

function parseEntry(item: unknown): CreatorDraft | string {
  if (typeof item === "string") {
    const text = cleanName(item);
    if (!text) return CREATOR_BAD_ENTRY;
    const named = NAMED_EMAIL_RE.exec(text);
    if (named) return { userId: null, name: cleanName(named[1]) || named[2].toLowerCase(), email: named[2].toLowerCase() };
    if (EMAIL_RE.test(text)) return { userId: null, name: text.toLowerCase(), email: text.toLowerCase() };
    return { userId: null, name: text, email: null };
  }
  if (!item || typeof item !== "object") return CREATOR_BAD_ENTRY;
  const record = item as Record<string, unknown>;
  const rawUser = record.user_id ?? record.userId;
  const userId = typeof rawUser === "string" && rawUser.trim() ? rawUser.trim() : null;
  if (userId && !UUID_RE.test(userId)) return CREATOR_BAD_ENTRY;
  const rawEmail = typeof record.email === "string" ? record.email.trim().toLowerCase() : "";
  if (rawEmail && !EMAIL_RE.test(rawEmail)) return CREATOR_BAD_ENTRY;
  const email = rawEmail || null;
  const name = cleanName(typeof record.name === "string" ? record.name : "") || email || "";
  if (!name && !userId) return CREATOR_BAD_ENTRY;
  return { userId, name, email };
}

/**
 * A "Who made this?" list from a form or an API caller: names, emails, `Name <email>`, or
 * `{ user_id, name, email }`. Empty items are refused, duplicates collapse, order is kept.
 * A user entry's name and email are confirmed against app_users before they are stored.
 */
export function parseCreatorList(value: unknown): ParsedCreators {
  if (!Array.isArray(value)) return { ok: false, error: CREATORS_REQUIRED };
  const creators: CreatorDraft[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    const entry = parseEntry(item);
    if (typeof entry === "string") return { ok: false, error: entry };
    if (entry.name.length > CREATOR_NAME_MAX) return { ok: false, error: CREATOR_NAME_TOO_LONG };
    const key = creatorKey(entry);
    if (seen.has(key)) continue;
    seen.add(key);
    creators.push(entry);
  }
  if (creators.length === 0) return { ok: false, error: CREATORS_REQUIRED };
  if (creators.length > MAX_CREATORS) return { ok: false, error: CREATORS_TOO_MANY };
  return { ok: true, creators };
}

/**
 * Upload requests: no `creators` field means the uploader made it (the default); a field that is
 * present must name at least one person.
 */
export function creatorsForUpload(value: unknown, uploader: CreatorDraft): ParsedCreators {
  if (value === undefined || value === null) return { ok: true, creators: [uploader] };
  return parseCreatorList(value);
}

/**
 * The signed-in uploader as a Creator: the name they gave at upload, else the display name on
 * their profile (`profileName`, Review page fixes item 11), else their email. `displayName` may
 * also be the stored `uploaded_by` label ("Jane Doe <jane@…>").
 */
export function uploaderCreator(
  user: { id: string; email: string },
  displayName?: string | null,
  profileName?: string | null,
): CreatorDraft {
  const email = user.email.trim().toLowerCase();
  const text = cleanName(displayName ?? "");
  const parsed = text ? creatorFromUploadedBy(text) : null;
  const name = !parsed || (parsed.email && parsed.email !== email) ? email : parsed.name;
  let usable = name && name.toLowerCase() !== "dropbox" ? name : email;
  const profile = cleanName(profileName ?? "");
  if (usable === email && profile && !EMAIL_RE.test(profile)) usable = profile;
  return { userId: user.id, name: usable.slice(0, CREATOR_NAME_MAX), email };
}

/**
 * The uploader's own entry ("you", sent with only their user id or email as the name) takes the
 * display name they gave at upload, the same name the no-list default uses.
 */
export function withUploaderName(creators: readonly CreatorDraft[], uploader: CreatorDraft): CreatorDraft[] {
  return creators.map((creator) => {
    if (!uploader.userId || creator.userId !== uploader.userId) return creator;
    const plain = !creator.name || creator.name.toLowerCase() === (uploader.email ?? "").toLowerCase();
    return plain ? { ...creator, name: uploader.name } : creator;
  });
}

/**
 * After upload: Approvers and Admins (anyone with the Review queue is one of them), and the person
 * asked to review this one file while the request is open. Contributors, Viewers, and Guests cannot,
 * their own uploads included.
 */
export function canChangeCreators(access: Access, assetId?: string | null): boolean {
  if (access.role === "guest") return false;
  return hasRole(access.role, "approver") || can(access, "review_queue") || hasReviewRequest(access, assetId);
}

/**
 * Outside upload links: "Who made this?" takes typed names (or `Name <email>`), never an ALMDAM
 * account, and a typed email is not linked to anyone (an admin can confirm a match later).
 */
export function parsePublicCreators(value: unknown): ParsedCreators {
  if (Array.isArray(value)) {
    for (const item of value) {
      if (item && typeof item === "object" && ("user_id" in item || "userId" in item)) {
        return { ok: false, error: CREATOR_USER_NOT_ALLOWED };
      }
    }
  }
  return parseCreatorList(value);
}

/** Nothing typed: missing, an empty list, or only blank names. */
function blankCreatorList(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return true;
  return Array.isArray(value) && value.every((item) => typeof item === "string" && !cleanName(item));
}

/**
 * "Who made this?" on an outside upload link. With the link's "Require who made this" on it must
 * name at least one person. Off (the default) it is optional: a blank answer gives an empty list,
 * and the upload stores no Creator rows, so the database credits the submitter (`uploaded_by`), else
 * "Outside upload: <link name>" (`creatorFromUploadedBy`). A file never ends up with no Creator.
 */
export function creatorsForLinkUpload(value: unknown, required: boolean): ParsedCreators {
  if (!required && blankCreatorList(value)) return { ok: true, creators: [] };
  return parsePublicCreators(value);
}

/**
 * The text a Creator shows (Review page fixes, item 11): a linked person's current display name;
 * otherwise the stored name, and when that is an email only the part before the @.
 */
export function creatorDisplayName(creator: { name: string; email?: string | null; displayName?: string | null }): string {
  const display = cleanName(creator.displayName ?? "");
  if (display) return display;
  const name = cleanName(creator.name);
  if (EMAIL_RE.test(name)) return name.split("@")[0] || name;
  return name || (creator.email ? creator.email.split("@")[0] : "");
}

/** Typed Creator names are compared this way when matching them to a person: case and spaces ignored. */
export function creatorNameKey(name: string): string {
  return cleanName(name).toLowerCase();
}

/** A user entry takes the stored email; its name stays when one was given, else the email. */
export function confirmUserCreator(draft: CreatorDraft, user: { id: string; email: string }): CreatorDraft {
  const email = user.email.toLowerCase();
  const typed = cleanName(draft.name);
  return { userId: user.id, email, name: (typed && typed !== draft.email ? typed : email).slice(0, CREATOR_NAME_MAX) };
}

/** Plain text for lists and Activity: "Jane Doe, Studio North". */
export function creatorNames(creators: readonly { name: string }[]): string {
  return creators.map((creator) => creator.name).join(", ");
}
