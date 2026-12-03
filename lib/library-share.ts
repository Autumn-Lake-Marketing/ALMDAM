/** Pure collection-share decisions. No I/O. Collections are rows in `collections`. */

import type { AppRole } from "./auth-rules";
import type { ShareGate } from "./share-access-rules";

export const LIBRARY_SHARE_MODES = ["full", "watermarked"] as const;
export type LibraryShareMode = (typeof LIBRARY_SHARE_MODES)[number];

export const WATERMARK_POSITIONS = ["ne", "nw", "se", "sw"] as const;
export type WatermarkPosition = (typeof WATERMARK_POSITIONS)[number];

export type LibraryShareLink = {
  id: string;
  token: string;
  collection_id: string;
  access_mode: LibraryShareMode;
  watermark_enabled: boolean;
  watermark_text: string | null;
  watermark_position: WatermarkPosition | null;
  watermark_style: "corner" | "cover" | "tiled";
  expires_at: string | null;
  active: boolean;
  revoked_at: string | null;
  created_by_email: string;
  created_at: string;
  /** Who may open the link. Delivery stays access_mode. */
  viewer_access: ShareGate;
  password_version: number;
  has_password: boolean;
  allowed_emails: string[];
  allowed_min_role: AppRole | null;
  open_count: number;
};

export type LibraryShareInput = {
  access_mode: LibraryShareMode;
  watermark_enabled: boolean;
  watermark_text: string | null;
  watermark_position: WatermarkPosition;
  watermark_style: "corner" | "cover" | "tiled";
  expires_at: string | null;
};

export type LibraryShareStatus = "active" | "expired" | "revoked";

const TEXT_MAX = 40;

/** Letters, numbers, spaces, dot, underscore, hyphen. At most 40 characters. */
export function sanitizeWatermarkText(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^A-Za-z0-9 ._-]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
    .trim();
}

export function isLibraryShareMode(value: string): value is LibraryShareMode {
  return (LIBRARY_SHARE_MODES as readonly string[]).includes(value);
}

export function isWatermarkPosition(value: string): value is WatermarkPosition {
  return (WATERMARK_POSITIONS as readonly string[]).includes(value);
}

/**
 * Revoked wins over expiry. An active link whose `expires_at` is at or before
 * `now` is expired. A null expiry stays open while the link is active.
 */
export function libraryShareStatus(
  link: Pick<LibraryShareLink, "active" | "expires_at">,
  now = Date.now(),
): LibraryShareStatus {
  if (!link.active) return "revoked";
  if (link.expires_at) {
    const at = new Date(link.expires_at).getTime();
    if (!Number.isNaN(at) && at <= now) return "expired";
  }
  return "active";
}

export function isLibraryShareOpen(
  link: Pick<LibraryShareLink, "active" | "expires_at">,
  now = Date.now(),
): boolean {
  return libraryShareStatus(link, now) === "active";
}

/** Restricted because a linked photo release was revoked or expired. */
export function isReleaseEndedRestriction(reason: string | null | undefined): boolean {
  return reason === "release_revoked" || reason === "release_expired";
}

/**
 * Whether a restricted file may be shared through an access-request private link.
 * Never when its photo release has ended: a revoked or expired release means no new share links,
 * and an existing grant stops working.
 */
export function restrictedGrantAllowed(input: {
  restrictionReason: string | null | undefined;
  releaseBlocked: boolean;
}): boolean {
  return !isReleaseEndedRestriction(input.restrictionReason) && !input.releaseBlocked;
}

/**
 * Public shares show approved files only. Restricted, archived, pending, and rejected stay out.
 * A restricted file is included only when `grantAssetId` is that file, and only the access-request
 * fulfil path may set that grant. A file restricted because its photo release ended never is.
 */
export function isLibraryShareAssetEligible(
  asset: { id?: string; status: string; restriction_reason?: string | null },
  grantAssetId?: string | null,
): boolean {
  if (asset.status === "approved") return true;
  if (isReleaseEndedRestriction(asset.restriction_reason)) return false;
  return Boolean(grantAssetId && asset.id && asset.id === grantAssetId && asset.status === "restricted");
}

export function filterLibraryShareAssets<T extends { id?: string; status: string; restriction_reason?: string | null }>(
  assets: readonly T[],
  grantAssetId?: string | null,
): T[] {
  return assets.filter((asset) => isLibraryShareAssetEligible(asset, grantAssetId));
}

/** Download log actor. The prefix is not the full token. */
export function shareDownloadActor(token: string): string {
  const prefix = token.trim().slice(0, 8).replace(/[^A-Za-z0-9_-]/g, "") || "link";
  return `share:${prefix}`;
}

function asOptionalString(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value).trim();
  return s ? s : null;
}

export function parseLibraryShareBody(body: unknown): { error: string } | { input: LibraryShareInput } {
  if (!body || typeof body !== "object") return { error: "Invalid JSON" };
  const b = body as Record<string, unknown>;
  const modeRaw = b.access_mode == null || b.access_mode === "" ? "full" : String(b.access_mode);
  if (!isLibraryShareMode(modeRaw)) return { error: "Access mode must be full or watermarked." };

  let expires_at: string | null = null;
  const rawExpiry = asOptionalString(b.expires_at);
  if (rawExpiry) {
    const d = new Date(rawExpiry);
    if (Number.isNaN(d.getTime())) return { error: "Expiry is not a valid date." };
    expires_at = d.toISOString();
  }

  const positionRaw =
    b.watermark_position == null || b.watermark_position === "" ? "se" : String(b.watermark_position);
  if (!isWatermarkPosition(positionRaw)) {
    return { error: "Watermark corner must be ne, nw, se, or sw." };
  }

  const styleRaw = b.watermark_style == null || b.watermark_style === "" ? "corner" : String(b.watermark_style);
  if (styleRaw !== "corner" && styleRaw !== "cover" && styleRaw !== "tiled") {
    return { error: "Choose a corner mark, a full cover, or a repeated logo." };
  }

  if (modeRaw === "full") {
    return {
      input: {
        access_mode: "full",
        watermark_enabled: false,
        watermark_text: null,
        watermark_position: positionRaw,
        watermark_style: "corner",
        expires_at,
      },
    };
  }

  const typed = sanitizeWatermarkText(typeof b.watermark_text === "string" ? b.watermark_text : "");
  const text = typed || "Autumn Lake";
  if (text.length > TEXT_MAX) return { error: "Watermark text must be 40 characters or fewer." };
  return {
    input: {
      access_mode: "watermarked",
      watermark_enabled: true,
      watermark_text: text,
      watermark_position: positionRaw,
      watermark_style: styleRaw,
      expires_at,
    },
  };
}
