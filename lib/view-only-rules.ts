/**
 * Watermarked means view only (Oct 29, 2026, item 1). Pure: no database or network.
 *
 * Wherever someone sees a file with a watermark, they get no download of it at all: no Download
 * button, no Other sizes, no ZIP that holds it, no share-link download, and no AI app download link.
 * The watermarks themselves are unchanged. The rule is enforced on the server by every download
 * route (a direct call gets 403 with {@link VIEW_ONLY_ERROR} or {@link SHARE_VIEW_ONLY_ERROR}), and
 * pages only hide what the server would refuse.
 *
 *   Staff and Guests   `seesFileClean`: the same rule the file page uses to pick the picture
 *                      (`presentMediaForRole(pictureRoleFor(...))`). Below Approver, restricted,
 *                      expired, and not-yet-approved files are watermarked; Guests see every file
 *                      watermarked except files shared with them. Watermarked → no download.
 *   Share links (/s)   `shareLinkDownloads`: a Watermarked link is view only; a "Full picture +
 *                      downloads" link keeps downloads. The one restricted file on an access-request
 *                      link that was made Full is shown clean there (its clean download is what the
 *                      link was made for), so it is not "watermarked with a download".
 *   Gallery links (/c) Only approved, unexpired files, always shown clean; their ZIP is unchanged.
 */

import { canDownload, hasRole } from "./auth-rules";
import { pictureRoleFor, type Access } from "./access-grant-rules";
import { assetNeedsProtectedPreview } from "./guest-preview";

/** What a staff download route answers when the person only sees the file watermarked. */
export const VIEW_ONLY_ERROR = "You can only view this file: it shows with a watermark for you, so it can't be downloaded.";

/** What the share-link download route answers for a Watermarked link. */
export const SHARE_VIEW_ONLY_ERROR = "This link is view only. Downloads are off for watermarked links.";

/** The note a Watermarked share link's page shows. */
export const SHARE_VIEW_ONLY_NOTE = "View only: these files show with a watermark and can't be downloaded.";

export type CleanCheckFile = {
  status: string;
  expired_at?: string | null;
  restriction_reason?: string | null;
};

/**
 * Whether this person sees this file's picture clean (no watermark): the file page's rule. Below
 * Approver (picture role, so an open review request or a Guest share counts), restricted, expired,
 * and not-yet-approved files are watermarked, and a Guest sees everything watermarked except files
 * shared with them.
 */
export function seesFileClean(file: CleanCheckFile, access: Access, assetId?: string | null): boolean {
  const role = pictureRoleFor(access, assetId);
  if (!hasRole(role, "approver") && assetNeedsProtectedPreview(file)) return false;
  return canDownload(role);
}

/** True when a download of this file must be refused because the person only sees it watermarked. */
export function viewOnlyForPerson(file: CleanCheckFile, access: Access, assetId?: string | null): boolean {
  return !seesFileClean(file, access, assetId);
}

/** Library share links (`/s`): only "Full picture + downloads" links download. */
export function shareLinkDownloads(accessMode: string | null | undefined): boolean {
  return accessMode === "full";
}
