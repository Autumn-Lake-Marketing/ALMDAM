/**
 * Which buttons and menu items a file's page shows (decisions of Oct 25, 2026, item 7). Pure: no
 * database or network.
 *
 * Every entry is the rule the server applies to that action, written once, from the person's real
 * access (role plus access grants plus files they were asked to review), never from the role alone.
 * The file page draws exactly what this returns, and lib/file-actions-routes.test.ts calls each
 * route for people with and without grants to prove the two agree:
 *
 *   approve          PATCH /api/review/[id] approve: Review queue and Approve uploads; or the person
 *                    asked to review this file (POST /api/review-requests/[id] approve)
 *   reject           PATCH /api/review/[id] reject: Review queue; or the person asked to review it
 *   restrict         PATCH /api/review/[id] restrict: Review queue (the file page restricts Approved files)
 *   lift             PATCH /api/review/[id] unrestrict: Review queue and Approve uploads
 *   editLabels       PATCH /api/assets/[id]: Edit tags
 *   removeAiTag      DELETE /api/assets/[id]/ai-tags: Edit tags
 *   rerunAiTags      POST /api/assets/[id]/ai-tags: Approver, AI tagging on, a file type that is tagged
 *   setExpiry        POST /api/assets/[id]/expiry: Approver, asset expiry on
 *   archive          POST /api/assets/bulk archive: Approver, bulk actions on
 *   editCreators     PATCH /api/assets/[id]/creators: Approver or Admin, or the person asked to review
 *                    this file (canChangeCreators)
 *   uploadVersion    POST /api/assets/[id]/versions: Upload files
 *   linkRelease      POST /api/releases/[id]/assets: Approver, photo releases on
 *   embed            POST /api/assets/[id]/embeds: Approver, embed links on
 *   askForReview     POST /api/review-requests: Approver or Admin with the Review queue, file waiting for review
 *   privacyChecklist POST /api/assets/[id]/privacy-checks: Review queue, or the person asked to review it
 *   addToBranding    POST /api/core/[id]/variants: Contributor, Branding on, not already a Branding file
 *   download         GET /api/assets/[id]/download: Viewer and up, and a Guest only for a file shared
 *                    with them with Full access (canDownloadFile); a file waiting for review only with
 *                    the Review queue (someone asked to review it sees it, but does not download it).
 *                    Never a file the person sees with a watermark (view only, seesFileClean).
 *                    Restricted, expired, and archived files follow their own rules on the page
 *                    (staffDownloadAllowed) on top of this.
 *   shareWithGuests  POST /api/assets/[id]/guest-shares: Approver or Admin, an approved or restricted
 *                    file with its stored copies (lib/guest-share-rules.ts)
 */

import { canDownload, hasRole } from "./auth-rules";
import { can, canApproveUploads, hasReviewRequest, type Access } from "./access-grant-rules";
import { canAskForReview } from "./review-request-rules";
import { canChangeCreators } from "./creator-rules";
import { canDownloadFile, mayShareWithGuests } from "./guest-share-rules";
import { seesFileClean } from "./view-only-rules";

export type FileActionInput = {
  access: Access;
  assetId: string;
  status: string;
  /** Every stored copy was deleted. */
  purged: boolean;
  /** The file belongs to a Branding kit. */
  brandingFile: boolean;
  /** AI tags can run on this file type (resolveTagSource is not "skip"). */
  aiTaggable: boolean;
  /** The file's own expiry passed (`assets.expired_at`); with `restrictionReason`, decides the watermark. */
  expiredAt?: string | null;
  restrictionReason?: string | null;
  flags: {
    aiTagging: boolean;
    expiry: boolean;
    photoReleases: boolean;
    embeds: boolean;
    bulk: boolean;
    branding: boolean;
  };
};

export type FileActions = {
  approve: boolean;
  reject: boolean;
  restrict: boolean;
  lift: boolean;
  editLabels: boolean;
  removeAiTag: boolean;
  rerunAiTags: boolean;
  setExpiry: boolean;
  archive: boolean;
  editCreators: boolean;
  uploadVersion: boolean;
  linkRelease: boolean;
  embed: boolean;
  askForReview: boolean;
  privacyChecklist: boolean;
  addToBranding: boolean;
  /** Download and Other sizes, as far as the role and the Review queue decide (see the list above). */
  download: boolean;
  /** The Share dialog's Add people and General access: share this one file with a Guest, or make a link. */
  shareWithGuests: boolean;
  /** Approve and send back go through the person's review request (they do not have the Review queue). */
  viaReviewRequest: boolean;
};

export const NO_FILE_ACTIONS: FileActions = {
  approve: false,
  reject: false,
  restrict: false,
  lift: false,
  editLabels: false,
  removeAiTag: false,
  rerunAiTags: false,
  setExpiry: false,
  archive: false,
  editCreators: false,
  uploadVersion: false,
  linkRelease: false,
  embed: false,
  askForReview: false,
  privacyChecklist: false,
  addToBranding: false,
  download: false,
  shareWithGuests: false,
  viaReviewRequest: false,
};

/** A file waiting for review: Pending, or sent back (Rejected), with its stored files. */
export function waitingForReview(status: string, purged: boolean): boolean {
  return (status === "pending" || status === "rejected") && !purged;
}

export function fileActions(input: FileActionInput): FileActions {
  const { access, status, flags } = input;
  // Watermarked means view only (Oct 29, 2026, item 1): no Download or Other sizes on a file this
  // person sees with a watermark (lib/view-only-rules.ts; the download routes refuse it too).
  const clean = seesFileClean(
    { status, expired_at: input.expiredAt ?? null, restriction_reason: input.restrictionReason ?? null },
    access,
    input.assetId,
  );
  // A Guest only ever downloads a file shared with them with Full access; nothing else.
  if (access.role === "guest") {
    return {
      ...NO_FILE_ACTIONS,
      download: clean && canDownloadFile(access, input.assetId) && status !== "pending" && status !== "rejected" && !input.purged,
    };
  }
  const approver = hasRole(access.role, "approver");
  const queue = can(access, "review_queue");
  const waiting = waitingForReview(status, input.purged);
  const viaReviewRequest = !queue && waiting && hasReviewRequest(access, input.assetId);
  return {
    approve: waiting && (canApproveUploads(access) || viaReviewRequest),
    reject: waiting && (queue || viaReviewRequest),
    restrict: queue && status === "approved",
    lift: canApproveUploads(access) && status === "restricted",
    editLabels: can(access, "edit_tags"),
    removeAiTag: can(access, "edit_tags"),
    rerunAiTags: approver && flags.aiTagging && input.aiTaggable,
    setExpiry: approver && flags.expiry,
    archive: approver && flags.bulk && status !== "archived",
    editCreators: canChangeCreators(access, input.assetId) && !input.purged,
    uploadVersion: can(access, "upload"),
    linkRelease: approver && flags.photoReleases,
    embed: approver && flags.embeds,
    askForReview: canAskForReview(access) && waiting,
    privacyChecklist: flags.photoReleases && waiting && (queue || viaReviewRequest),
    addToBranding: flags.branding && hasRole(access.role, "contributor") && !input.brandingFile,
    download: clean && canDownload(access.role) && !(waiting && !queue) && !input.purged,
    shareWithGuests: mayShareWithGuests(access.role) && (status === "approved" || status === "restricted") && !input.purged,
    viaReviewRequest,
  };
}
