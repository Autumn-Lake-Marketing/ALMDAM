/**
 * What a file's page sends to people below Approver (Review page fixes, item 10). Pure.
 *
 * Viewers, Contributors, and Guests see the facts that describe the file up front (facilities, tags
 * and AI tags, type, size, dimensions, Creator) and the rest under "More details". Who added the file
 * and when, who approved it and when, and the other review stamps are not sent to them at all: the
 * server blanks them before the page is built, so they are not in the page's data either. Approvers
 * and Admins get everything, as before. Creators' emails go only to people who can change Creators.
 */

import { hasRole, type AppRole } from "./auth-rules";

/** Approvers and Admins see who added and approved a file, and when. */
export function seesFileProvenance(role: AppRole): boolean {
  return hasRole(role, "approver");
}

type Provenance = {
  uploaded_by?: string | null;
  created_at: string;
  submitted_at?: string;
  approved_at?: string | null;
  approved_by?: string | null;
  rejected_at?: string | null;
  rejected_by?: string | null;
  restricted_at?: string | null;
  updated_at?: string;
};

/** The same file with who and when blanked (dates become "", people null). */
export function withoutProvenance<T extends Provenance>(row: T): T {
  const out: T = { ...row, uploaded_by: null, created_at: "" };
  if ("submitted_at" in row) out.submitted_at = "";
  if ("approved_at" in row) out.approved_at = null;
  if ("approved_by" in row) out.approved_by = null;
  if ("rejected_at" in row) out.rejected_at = null;
  if ("rejected_by" in row) out.rejected_by = null;
  if ("restricted_at" in row) out.restricted_at = null;
  if ("updated_at" in row) out.updated_at = "";
  return out;
}

/** Names only, for people who cannot change Creators. */
export function creatorsForViewer<C extends { name: string; email: string | null; user_id: string | null }>(creators: readonly C[], canEdit: boolean): C[] {
  return canEdit ? [...creators] : creators.map((creator) => ({ ...creator, email: null }));
}

/*
 * Batch 10-29b (items 10–13): the file page's header and preview.
 */

/** Only Admins see that a file is Approved: the header's Approved pill and the Approved row (item 13). */
export function seesApprovedState(role: AppRole): boolean {
  return role === "admin";
}

/** The same file without who approved it and when (for everyone below Admin). */
export function withoutApproval<T extends { approved_at?: string | null; approved_by?: string | null }>(row: T): T {
  const out: T = { ...row };
  if ("approved_at" in row) out.approved_at = null;
  if ("approved_by" in row) out.approved_by = null;
  return out;
}

/**
 * The status pill next to the file name, or null for none. Approved shows only to Admins (item 13);
 * Restricted (and Expired, which is a restricted file) is drawn on the picture instead (item 12).
 */
export function headerStatusPill<S extends string>(status: S, role: AppRole): S | null {
  if (status === "restricted") return null;
  if (status === "approved" && !seesApprovedState(role)) return null;
  return status;
}

/** The orange word laid over the preview of a restricted file (item 12), or null. */
export function heroWatermark(status: string, restrictionReason: string | null | undefined, expiryEnabled: boolean): string | null {
  if (status !== "restricted") return null;
  return expiryEnabled && restrictionReason === "asset_expired" ? "Expired" : "Restricted";
}

/** Widest and tallest shapes the preview box takes; anything beyond is shown inside it (item 11). */
export const HERO_ASPECT_MIN = 1 / 4;
export const HERO_ASPECT_MAX = 4;

/**
 * The preview box's shape (width / height), so its frame hugs the picture instead of letterboxing it
 * (item 11). Null when the size is unknown (the box then keeps a fixed height).
 */
export function heroAspect(width: number | null | undefined, height: number | null | undefined): number | null {
  if (!width || !height || width <= 0 || height <= 0) return null;
  return Math.min(HERO_ASPECT_MAX, Math.max(HERO_ASPECT_MIN, width / height));
}
