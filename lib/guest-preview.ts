/**
 * Guest previews. Never return a Cloudinary original. Videos become a poster still, PDFs become
 * page 1, and since Oct 26, 2026 (item 8) every guest picture carries the same tiled tree watermark
 * as restricted and expired files (`protectedPreviewUrl`), not the old centred "Preview only" text
 * line, which was easy to crop out. `guestPreviewUrl` (the text mark) is kept only for the media
 * parity check and the transform audit; no page uses it.
 */

import type { AppRole } from "./auth-rules";
import { canDownload, hasRole } from "./auth-rules";
import { cloudinaryTransform, protectedPreviewUrl } from "./cloudinary";
import { GUEST_PREVIEW_TEXT, readableMarkLayer } from "./watermark-mark";

export function guestMarkLayer(): string {
  return readableMarkLayer(GUEST_PREVIEW_TEXT, "center") ?? "";
}

/** Insert the preview mark. Non-Cloudinary URLs are not returned. */
export function guestPreviewUrl(url: string, mime: string): string {
  const mark = guestMarkLayer();
  if (!url.includes("/upload/") || !mark) return "";
  const lower = mime.toLowerCase();
  if (lower.startsWith("video/")) {
    return cloudinaryTransform(url, `so_0,f_jpg/${mark}`).replace(/\.[a-z0-9]+$/i, ".jpg");
  }
  if (lower === "application/pdf" || /\.pdf($|\?)/i.test(url)) {
    return cloudinaryTransform(url, `pg_1,c_limit,w_1600,f_jpg/${mark}`).replace(/\.[a-z0-9]+$/i, ".jpg");
  }
  if (lower === "image/svg+xml") {
    return cloudinaryTransform(url, `c_limit,w_1600,f_png/${mark}`).replace(/\.[a-z0-9]+$/i, ".png");
  }
  return cloudinaryTransform(url, mark);
}

/** What a role sees of one file's picture: clean for anyone who can download, else the tiled tree mark. */
export function previewUrlForRole(role: AppRole, url: string, mime: string, options?: { assetId?: string | null }): string {
  if (canDownload(role)) return url;
  return protectedPreviewUrl(url, mime, options);
}

/** Statuses that only approvers and admins may see clean. */
const PROTECTED_STATUSES = new Set(["restricted", "pending", "rejected", "archived"]);

/**
 * Restricted and expired files, and anything not yet approved (pending, rejected, archived),
 * need the tiled logo for everyone except approvers and admins.
 */
export function assetNeedsProtectedPreview(item: {
  status?: string | null;
  expired_at?: string | null;
  restriction_reason?: string | null;
}): boolean {
  return (
    (item.status != null && PROTECTED_STATUSES.has(item.status)) ||
    Boolean(item.expired_at) ||
    Boolean(item.restriction_reason)
  );
}

type ShownMedia = {
  cloudinary_url: string;
  mime_type: string;
  id?: string;
  cloudinary_public_id?: string;
  status?: string | null;
  expired_at?: string | null;
  restriction_reason?: string | null;
};

/** Videos and PDFs become stills so the page cannot play or open the original. */
export function guestDisplayMime(mime: string): string {
  const lower = mime.toLowerCase();
  if (lower.startsWith("video/") || lower === "application/pdf") return "image/jpeg";
  if (lower === "image/svg+xml") return "image/png";
  return mime;
}

/**
 * Clean, or the tiled tree watermark. Below Approver, restricted, expired, and not-yet-approved
 * files get the tiled mark; guests get it on every file (item 8: the same mark, not a weaker one).
 */
export function presentMediaForRole<T extends ShownMedia>(role: AppRole, item: T): T {
  const marked = (!hasRole(role, "approver") && assetNeedsProtectedPreview(item)) || !canDownload(role);
  if (!marked) return item;
  return {
    ...item,
    cloudinary_url: protectedPreviewUrl(item.cloudinary_url, item.mime_type, { assetId: item.id }),
    mime_type: guestDisplayMime(item.mime_type),
    ...("cloudinary_public_id" in item ? { cloudinary_public_id: "" } : {}),
  };
}
