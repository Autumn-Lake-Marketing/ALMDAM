/**
 * "Show me this image" for AI apps (view_asset). Pure: no database, network, or pixels.
 *
 * The tool sends an AI app a small JPEG of one file's picture, never the original and never a
 * link to it. A picture leaves ALMDAM this way only when the person behind the connection would
 * see that same picture clean on the file page: the file page's open check (pending and rejected
 * files need the Review queue, archived files need Approver), then the picture rule
 * (`presentMediaForRole` with `pictureRole`): anything the app would only show them with a
 * watermark (restricted, expired, or not approved, below Approver) is refused, not marked. On top
 * of the app's rules, a file with an open privacy flag (possible PHI) is never sent until a person
 * checks it in Review.
 */

import { hasRole } from "./auth-rules";
import { can, hasReviewRequest, type Access } from "./access-grant-rules";
import { seesFileClean } from "./view-only-rules";

/** Longest side of the picture an AI app gets, in pixels. Smaller files are never enlarged. */
export const VISION_MAX_EDGE = 768;
/** Hard cap on the JPEG an AI app gets. The encoder steps quality and size down to fit. */
export const VISION_MAX_BYTES = 200 * 1024;
export const VISION_MIME = "image/jpeg";
/** Quality steps, then smaller edges, tried in order until the JPEG fits {@link VISION_MAX_BYTES}. */
export const VISION_QUALITIES = [80, 70, 60] as const;
export const VISION_FALLBACK_EDGES = [640, 512] as const;

export type VisionFile = {
  status: string;
  expired_at?: string | null;
  restriction_reason?: string | null;
  /** Every stored copy was deleted (rejected-file cleanup or an admin delete). */
  purged: boolean;
  /** An open privacy flag: possible private health information a person has not checked yet. */
  phiOpen: boolean;
};

export type VisionRefusal = "no_access" | "purged" | "marked_only" | "privacy_flag";

export const VISION_REFUSALS: Record<VisionRefusal, string> = {
  no_access: "You do not have access to that file.",
  purged: "This file's stored copies were deleted, so there is no picture to show.",
  marked_only:
    "In ALMDAM you only see this file with a watermark (it is restricted, expired, or not approved yet), so ALMDAM does not send its picture to AI apps.",
  privacy_flag:
    "This file has an open privacy flag (possible private health information). ALMDAM does not send its picture to AI apps until a person checks it in Review.",
};

/**
 * Whether the file page would open for this person (same check as get_asset and the page). Files
 * waiting for review (pending, sent back) need the Review queue (Approvers and Admins), or an open
 * review request for this very file (`assetId`; lib/review-request-rules.ts). Archived files need
 * Approver.
 */
export function canOpenFile(status: string, access: Access, assetId?: string | null): boolean {
  if ((status === "pending" || status === "rejected") && !can(access, "review_queue") && !hasReviewRequest(access, assetId)) {
    return false;
  }
  if (status === "archived" && !hasRole(access.role, "approver")) return false;
  return true;
}

/**
 * Whether the file page shows this person the picture clean. The same rule as
 * `presentMediaForRole(pictureRole(access), item)` in lib/guest-preview.ts (a test keeps them
 * together): below Approver, restricted, expired, and not-yet-approved files get the tiled mark,
 * and guests get the preview mark on everything. Since Oct 29, 2026 (item 1) it is also the
 * download rule (lib/view-only-rules.ts): watermarked means view only.
 */
export function seesCleanPicture(
  file: Pick<VisionFile, "status" | "expired_at" | "restriction_reason">,
  access: Access,
  assetId?: string | null,
): boolean {
  return seesFileClean(file, access, assetId);
}

/** Null when the picture may go to the AI app; otherwise why not. Checked in this order. */
export function visionRefusal(file: VisionFile, access: Access, assetId?: string | null): VisionRefusal | null {
  if (!canOpenFile(file.status, access, assetId)) return "no_access";
  if (file.purged) return "purged";
  if (!seesCleanPicture(file, access, assetId)) return "marked_only";
  if (file.phiOpen) return "privacy_flag";
  return null;
}

export type VisionKind = "picture" | "video_still" | "first_page";

export const VISION_KIND_WORDS: Record<VisionKind, string> = {
  picture: "the picture",
  video_still: "a still from the video",
  first_page: "the first page",
};

function mimeBase(mime: string): string {
  return mime.toLowerCase().split(";")[0]?.trim() ?? "";
}

/** What the picture of a file is, or null for files with no picture (Word, ZIP, audio, ...). */
export function visionKind(mime: string, filename: string): VisionKind | null {
  const base = mimeBase(mime);
  if (base.startsWith("video/")) return "video_still";
  if (base === "application/pdf" || /\.(ai|pdf|eps)$/i.test(filename)) return "first_page";
  if (base.startsWith("image/")) return "picture";
  return null;
}

/** Pictures that may have see-through areas (anything but JPEG) are fetched as PNG, so the encoder can pick a backdrop. */
function mayBeTransparent(base: string): boolean {
  return base !== "image/jpeg" && base !== "image/jpg" && base !== "image/pjpeg";
}

/**
 * The Cloudinary chain that makes the small copy (Cloudinary, or the image engine for files in
 * R2). `c_limit` caps both sides at {@link VISION_MAX_EDGE} and never enlarges; the server then
 * re-encodes the result (lib/mcp-vision.ts) so the cap holds whatever comes back.
 */
export function visionChain(mime: string, filename: string): string | null {
  const kind = visionKind(mime, filename);
  if (!kind) return null;
  const limit = `c_limit,w_${VISION_MAX_EDGE},h_${VISION_MAX_EDGE}`;
  if (kind === "video_still") return `${limit},f_jpg,q_85`;
  if (kind === "first_page") return `pg_1,${limit},f_png`;
  return mayBeTransparent(mimeBase(mime)) ? `${limit},f_png` : `${limit},f_jpg,q_85`;
}

/**
 * Backdrop for see-through art when it is flattened into a JPEG: white, unless the art itself is
 * light (white logos), which would vanish on white; those go on dark grey. `luminance` is the
 * alpha-weighted mean of the visible pixels, 0 (black) to 1 (white); null when nothing is visible.
 */
export function visionBackdrop(luminance: number | null): { r: number; g: number; b: number } {
  if (luminance != null && luminance > 0.8) return { r: 51, g: 51, b: 51 };
  return { r: 255, g: 255, b: 255 };
}

/** Box for one encoding try: the cap, then the fallback edges. */
export function visionEdges(): number[] {
  return [VISION_MAX_EDGE, ...VISION_FALLBACK_EDGES];
}
