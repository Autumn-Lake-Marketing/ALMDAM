import { hasRole, type AppRole } from "./auth-rules";

/** `uploaded_by` on rows written by the Core folder and Dropbox import. Core exclusion depends on it. */
export const CORE_IMPORT_MARKER = "core-folder-import";

export const CORE_VARIANT_NOT_APPROVED = "Only approved files can be added to a Branding kit.";

export type CoreVariantFile = {
  status: string;
  expired_at?: string | null;
  uploaded_by?: string | null;
  /** True when a live link points at an expired or revoked photo release. */
  blocked_release?: boolean;
};

/**
 * Whether a file may be added to a Branding kit. Approved files that have not expired and have no
 * ended photo release are fine. A pending file is accepted only when it was uploaded in the same
 * request that builds the kit (it still goes through review), or when the Core import wrote it.
 * Rejected, restricted, and archived files are never accepted.
 */
export function isCoreVariantEligible(file: CoreVariantFile, opts: { freshUpload?: boolean } = {}): boolean {
  if (file.expired_at || file.blocked_release) return false;
  if (file.status === "approved") return true;
  if (file.status === "pending") {
    return Boolean(opts.freshUpload) || file.uploaded_by === CORE_IMPORT_MARKER;
  }
  return false;
}

/** Approvers see every variant (with the usual preview masking). Everyone else sees approved files only. */
export function isCoreVariantVisible(role: AppRole, file: Pick<CoreVariantFile, "status" | "expired_at">): boolean {
  if (hasRole(role, "approver")) return true;
  return file.status === "approved" && !file.expired_at;
}

/**
 * Restricted, archived, and expired files never download from Core. Pending and rejected files
 * download for approvers only (they review them). Approved files download for anyone who can download.
 */
export function isCoreVariantDownloadable(
  role: AppRole,
  file: Pick<CoreVariantFile, "status" | "expired_at">,
): boolean {
  if (file.expired_at) return false;
  if (file.status === "approved") return true;
  if (file.status === "pending" || file.status === "rejected") return hasRole(role, "approver");
  return false;
}
