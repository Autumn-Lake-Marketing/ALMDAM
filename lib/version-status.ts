/**
 * What happens to an asset's status when someone uploads a new file version. Pure; no database.
 *
 * A new file is never live until someone reviews it, whatever the uploader's role:
 * - approved -> pending (approval fields cleared)
 * - restricted -> pending (approval and restriction fields cleared). A photo-release restriction is
 *   put back by the read-time release check, which also covers pending files.
 * - restricted because the asset's own expiry date passed -> stays restricted. Only an admin
 *   extending the expiry may bring it back, so a new version must not clear that.
 * - rejected -> pending (the existing resubmit path; submitted_at is refreshed)
 * - pending and archived stay as they are.
 */

export type VersionStatusChange = {
  status: string;
  /** True when the asset leaves approved/restricted and must be reviewed again. */
  needsReview: boolean;
  /** True when a rejected file is resubmitted (submitted_at refreshed). */
  resubmitted: boolean;
};

export function versionStatusAfterUpload(
  prevStatus: string,
  restrictionReason: string | null | undefined,
): VersionStatusChange {
  if (prevStatus === "approved") return { status: "pending", needsReview: true, resubmitted: false };
  if (prevStatus === "restricted") {
    if (restrictionReason === "asset_expired") {
      return { status: "restricted", needsReview: false, resubmitted: false };
    }
    return { status: "pending", needsReview: true, resubmitted: false };
  }
  if (prevStatus === "rejected") return { status: "pending", needsReview: false, resubmitted: true };
  return { status: prevStatus, needsReview: false, resubmitted: false };
}
