/**
 * Sharing chosen files with one Guest (batch 10-27b, item 3). Pure: no database, cookies, or network.
 *
 * A Guest browses the Library with every picture under the protected watermark and never
 * downloads. An Approver or Admin can share one file with one Guest (the file page's More actions →
 * Share, batch 10-28), and an admin can add a Guest to one collection (Collections → Edit → Who can
 * see this). For those files only, the Guest gets what a Viewer gets:
 *
 *   viewer   the picture clean (no watermark), no downloads,
 *   full     the picture clean and downloads (every size a Viewer has).
 *
 * Everything else in the Library stays watermarked with no downloads. Restricted and expired files
 * stay watermarked even inside a shared collection, exactly as they are for a Viewer, and files
 * waiting for review never open for a Guest. A Guest added to a collection opens it (and its ZIP
 * with Full access) but never changes it or makes links for it. Facility grants never reach Guests.
 *
 * The server reads the Guest's shared files with the person on every request (`guestFiles`,
 * lib/guest-shares.ts and lib/auth.ts): every file shared directly plus every file in a collection
 * they were added to, the stronger level winning. Removing a share takes effect on the next request.
 */

import { accessExpiryLabel, accessLive } from "./access-expiry-rules";
import { canDownload, hasRole, type AppRole } from "./auth-rules";

export const GUEST_SHARE_LEVELS = ["viewer", "full"] as const;
export type GuestShareLevel = (typeof GUEST_SHARE_LEVELS)[number];

export function isGuestShareLevel(value: unknown): value is GuestShareLevel {
  return typeof value === "string" && (GUEST_SHARE_LEVELS as readonly string[]).includes(value);
}

/**
 * One file a Guest may see clean, and whether they may download it. `expiresAt` is when a direct
 * share ends (Oct 29, 2026, item 5); null or missing: it does not end. Expired shares are never
 * in the list (lib/guest-shares.ts reads only live ones, and `mergeGuestFiles` drops them too).
 */
export type GuestFileGrant = { assetId: string; level: GuestShareLevel; expiresAt?: string | null };

/** Who is asking, as far as these rules care. */
export type GuestFileAccessor = { role: AppRole; guestFiles?: readonly GuestFileGrant[] };

export const GUEST_SHARE_LEVEL_LABEL: Record<GuestShareLevel, string> = {
  viewer: "Viewer",
  full: "Full access",
};

export const GUEST_SHARE_LEVEL_HINT: Record<GuestShareLevel, string> = {
  viewer: "Sees it clean. No downloads.",
  full: "Sees it clean and can download it.",
};

/** What a Guest is told when they ask to download a file that was not shared with them for that. */
export const GUEST_DOWNLOAD_ERROR = "Guests cannot download files.";

/** The short line shown next to a Guest wherever access is given. */
export const GUEST_SHARE_LINE = "Guest — sees only what you share here, clean";

/** The level this Guest has on this file, or null. Only Guests have one; everyone else follows their role. */
export function guestFileLevel(access: GuestFileAccessor, assetId: string | null | undefined): GuestShareLevel | null {
  if (access.role !== "guest" || !assetId) return null;
  let level: GuestShareLevel | null = null;
  for (const grant of access.guestFiles ?? []) {
    if (grant.assetId !== assetId) continue;
    if (grant.level === "full") return "full";
    level = "viewer";
  }
  return level;
}

/** Whether this file was shared with this Guest (either level). */
export function isSharedWithGuest(access: GuestFileAccessor, assetId: string | null | undefined): boolean {
  return guestFileLevel(access, assetId) !== null;
}

/**
 * Whether the role allows downloading this one file at all: Viewer and up always (the file's own
 * rules, restricted, archived, expired, waiting for review, still apply on top), a Guest only with
 * Full access to it.
 */
export function canDownloadFile(access: GuestFileAccessor, assetId: string | null | undefined): boolean {
  return canDownload(access.role) || guestFileLevel(access, assetId) === "full";
}

/**
 * Rows from direct shares and collection memberships → one grant per file, the stronger level
 * winning; at the same level the later end wins (no end is latest). Rows whose end has passed are
 * left out.
 */
export function mergeGuestFiles(
  rows: readonly { asset_id: string; level: string; expires_at?: string | null }[],
  now: number = Date.now(),
): GuestFileGrant[] {
  const out = new Map<string, { level: GuestShareLevel; expiresAt: string | null }>();
  for (const row of rows) {
    if (!isGuestShareLevel(row.level)) continue;
    const parsed = row.expires_at ? Date.parse(String(row.expires_at)) : NaN;
    const expiresAt = Number.isNaN(parsed) ? null : new Date(parsed).toISOString();
    if (!accessLive(expiresAt, now)) continue;
    const id = String(row.asset_id);
    const have = out.get(id);
    if (!have || (row.level === "full" && have.level === "viewer")) {
      out.set(id, { level: row.level, expiresAt });
      continue;
    }
    if (have.level !== row.level) continue;
    if (!have.expiresAt || !expiresAt) out.set(id, { level: have.level, expiresAt: null });
    else if (Date.parse(expiresAt) > Date.parse(have.expiresAt)) out.set(id, { level: have.level, expiresAt });
  }
  return [...out.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([assetId, grant]) => (grant.expiresAt ? { assetId, level: grant.level, expiresAt: grant.expiresAt } : { assetId, level: grant.level }));
}

/** When this Guest's access to this file ends, or null (no end, or no share). */
export function guestFileExpiresAt(access: GuestFileAccessor, assetId: string | null | undefined): string | null {
  if (access.role !== "guest" || !assetId) return null;
  const level = guestFileLevel(access, assetId);
  if (!level) return null;
  const grant = (access.guestFiles ?? []).find((item) => item.assetId === assetId && item.level === level);
  return grant?.expiresAt ?? null;
}

/** For the access stamp: shared files in a stable order, so an open tab refreshes after a change. */
export function guestFileStamp(files: readonly GuestFileGrant[] | undefined): string {
  if (!files || files.length === 0) return "";
  return [...files]
    .map((grant) => `${grant.assetId}:${grant.level === "full" ? "f" : "v"}${grant.expiresAt ? `@${grant.expiresAt}` : ""}`)
    .sort()
    .join(",");
}

/** Who shares one file with a Guest: Approvers and Admins (the people who make share links). */
export function mayShareWithGuests(role: AppRole): boolean {
  return hasRole(role, "approver");
}

/** File statuses that can be shared with a Guest. Restricted files stay watermarked until lifted. */
const SHAREABLE_STATUSES = new Set(["approved", "restricted"]);

/** Plain reason this share cannot be saved, or null. `level: "none"` (removing) is always allowed. */
export function guestShareRefusal(input: {
  target: { role: AppRole; active: boolean } | null;
  level: GuestShareLevel | "none";
  file: { status: string; purged: boolean } | null;
}): string | null {
  if (!input.file) return "That file was not found.";
  if (input.level === "none") return null;
  if (input.file.purged) return "This file's stored copies were deleted, so it cannot be shared.";
  if (!SHAREABLE_STATUSES.has(input.file.status)) {
    return "Only approved files can be shared with a guest. Approve it first.";
  }
  if (!input.target) return "That person was not found.";
  if (!input.target.active) return "That account is deactivated. Reactivate it in Settings → Users first.";
  if (input.target.role !== "guest") {
    return "Only guests are shared with one file at a time. Everyone else already sees every approved file.";
  }
  return null;
}

/** What one change is called in Activity. `expiresAt` (ISO) adds when the access ends (UTC date). */
export function guestShareWords(change: {
  subject?: string | null;
  from: GuestShareLevel | "none";
  to: GuestShareLevel | "none";
  expiresAt?: string | null;
}): string {
  const who = (change.subject ?? "").trim() || "a guest";
  const word = (value: GuestShareLevel | "none") => (value === "none" ? "No access" : GUEST_SHARE_LEVEL_LABEL[value]);
  const until =
    change.to !== "none" && change.expiresAt
      ? `, ${accessExpiryLabel(change.expiresAt, { timeZone: "UTC" }).replace(/^Until/, "until")} UTC`
      : "";
  if (change.from === "none") return `Shared with ${who} (${word(change.to)}${until})`;
  if (change.to === "none") return `Stopped sharing with ${who}`;
  if (change.from === change.to) return `${who}: ${word(change.to)}${until || ", no end date"}`;
  return `${who}: ${word(change.from)} → ${word(change.to)}${until}`;
}

/**
 * The flag a Library or collection card carries so its Download shows for a Guest who may download
 * that one file (Full access). Empty for everyone else, whose role decides.
 */
export function guestDownloadFlag(access: GuestFileAccessor, assetId: string): { guest_download?: true } {
  return access.role === "guest" && guestFileLevel(access, assetId) === "full" ? { guest_download: true } : {};
}
