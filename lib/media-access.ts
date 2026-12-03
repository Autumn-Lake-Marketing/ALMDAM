/**
 * What `/api/media/<token>` re-checks when a link is opened. Pure.
 *
 * The page or route that made the link already ran the full checks (role, photo releases,
 * expiry, PHI, restricted, share-link rules) and picked a clean or marked picture, exactly as it
 * does for Cloudinary. Opening the link checks the file's state again so that a link made a few
 * hours ago stops showing a clean picture once the file is restricted, expires, or is sent back.
 */

import { canDownload, hasRole } from "./auth-rules";
import { assetNeedsProtectedPreview } from "./guest-preview";
import { chainHasMark } from "./image-ops";
import type { MediaAudience } from "./media-token";

export type MediaAssetState = {
  status: string;
  expiredAt: string | null;
  restrictionReason: string | null;
  purged: boolean;
};

export type MediaAccess = { ok: true } | { ok: false; status: 403 | 410 };

export function mediaAccess(audience: MediaAudience, asset: MediaAssetState, chain: string): MediaAccess {
  if (asset.purged) return { ok: false, status: 410 };
  if (audience.kind === "link") return { ok: true };
  if (audience.kind === "public") {
    const live = asset.status === "approved" && !asset.expiredAt && !asset.restrictionReason;
    return live ? { ok: true } : { ok: false, status: 410 };
  }
  // A marked picture (guest, restricted, or watermarked) is what everyone may see.
  if (chainHasMark(chain)) return { ok: true };
  const role = audience.role;
  const needsMark =
    !canDownload(role) ||
    (!hasRole(role, "approver") &&
      assetNeedsProtectedPreview({
        status: asset.status,
        expired_at: asset.expiredAt,
        restriction_reason: asset.restrictionReason,
      }));
  return needsMark ? { ok: false, status: 403 } : { ok: true };
}
