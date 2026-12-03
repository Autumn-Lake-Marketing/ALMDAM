/**
 * The file page's Share dialog (batch 10-28, item 5). Pure: no database, cookies, or network.
 *
 * One dialog, Google Docs style, replaces the old "Share" (it copied the page address, often
 * silently failing) and "Share with a person" in More actions:
 *
 *   Add people         Pick any account. Guests get "Can view (clean)" or "Can view and download"
 *                      (asset_guest_shares, lib/guest-share-rules.ts). Viewers and up already see
 *                      every approved file clean and can download it, so the dialog says so instead
 *                      of saving anything for them.
 *   People with access Guests this file is shared with: change the level or remove them.
 *   General access     Off, or "Anyone with the link" as Watermarked or Full picture + downloads,
 *                      with Copy link. This is an ordinary /s/<token> share link on a hidden
 *                      collection that holds only this file (collections.file_link_asset_id). The
 *                      delivery is fixed when a link is made, as everywhere else, so switching
 *                      between Watermarked and Full makes a new link and turns the old one off.
 *                      Turning it Off turns the link off. Only approved files show on links:
 *                      restricted and expired files stay off (and watermarked for guests).
 *
 * Everyone who can open the file gets Copy link to this page (for people who can already open it).
 * Adding people and the link are for Approvers and Admins (the people who make share links), and
 * the link also needs share links on (`share_links_enabled`).
 */

import { hasRole, type AppRole } from "./auth-rules";
import type { LibraryShareMode } from "./library-share";

export const FILE_LINK_MODES = ["off", "watermarked", "full"] as const;
export type FileLinkMode = (typeof FILE_LINK_MODES)[number];

export function isFileLinkMode(value: unknown): value is FileLinkMode {
  return typeof value === "string" && (FILE_LINK_MODES as readonly string[]).includes(value);
}

export const FILE_LINK_MODE_LABEL: Record<FileLinkMode, string> = {
  off: "Off",
  watermarked: "Watermarked (view only)",
  full: "Full picture + downloads",
};

export const FILE_LINK_MODE_HINT: Record<FileLinkMode, string> = {
  off: "Only people who can already open it in ALMDAM.",
  watermarked: "Anyone with the link sees it with a watermark. View only: no downloads.",
  full: "Anyone with the link sees the full picture and can download it.",
};

/** Access choices in Add people (the stored levels are lib/guest-share-rules.ts's viewer and full). */
export const PERSON_LEVEL_LABEL = { viewer: "Can view (clean)", full: "Can view and download" } as const;

export const FILE_LINKS_NOT_READY =
  "A link for one file needs the 20261101120100_file_share_links.sql migration. Ask the Director to apply it.";

/** The mode a stored link gives, from its delivery. */
export function linkModeOf(link: { access_mode: LibraryShareMode; active: boolean } | null | undefined): FileLinkMode {
  if (!link || !link.active) return "off";
  return link.access_mode === "full" ? "full" : "watermarked";
}

/**
 * What changing the general access does: turn the current link off, make a new one, or nothing.
 * The delivery of a link never changes in place.
 */
export function planFileLinkChange(current: FileLinkMode, next: FileLinkMode): { revoke: boolean; create: Exclude<FileLinkMode, "off"> | null } {
  if (current === next) return { revoke: false, create: null };
  return { revoke: current !== "off", create: next === "off" ? null : next };
}

/** Why a link cannot be turned on for this file right now, or null. Turning it off is always allowed. */
export function fileLinkRefusal(input: {
  next: FileLinkMode;
  status: string;
  expired: boolean;
  purged: boolean;
  linksOn: boolean;
}): string | null {
  if (input.next === "off") return null;
  if (!input.linksOn) return "Share links are turned off. An admin can turn them on in Settings, Sharing.";
  if (input.purged) return "This file's stored copies were deleted, so it cannot be shared.";
  if (input.status === "restricted" || input.expired) return "Restricted and expired files are left off links. Lift the restriction first.";
  if (input.status !== "approved") return "Only approved files can be shared by link. Approve it first.";
  return null;
}

/** Who sees which parts of the dialog. */
export function shareDialogParts(input: { role: AppRole; mayShare: boolean; linksOn: boolean }): {
  people: boolean;
  link: boolean;
} {
  const sharer = input.mayShare && hasRole(input.role, "approver");
  return { people: sharer, link: sharer && input.linksOn };
}

const ROLE_NAME: Record<AppRole, string> = {
  guest: "a guest",
  viewer: "a Viewer",
  contributor: "a Contributor",
  approver: "an Approver",
  admin: "an Admin",
};

/**
 * What the dialog says after someone is picked in Add people: guests can be given access; everyone
 * else already has it (approved files are clean and downloadable for Viewers and up), except that a
 * restricted or expired file stays limited for them too.
 */
export function addPersonNote(input: { name: string; role: AppRole; fileLimited: boolean }): { canAdd: boolean; note: string } {
  if (input.role === "guest") {
    return {
      canAdd: true,
      note: input.fileLimited
        ? `${input.name} is a guest. This file is restricted, so it stays watermarked for them even if you share it.`
        : `${input.name} is a guest. Choose what they can do with this file.`,
    };
  }
  return {
    canAdd: false,
    note: input.fileLimited
      ? `${input.name} is ${ROLE_NAME[input.role]}. This file is restricted, so sharing can't lift that; lift the restriction instead.`
      : `${input.name} is ${ROLE_NAME[input.role]} and already sees this file clean and can download it. Nothing to add.`,
  };
}
