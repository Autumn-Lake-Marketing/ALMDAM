/** Pure asset-expiry decisions. No database or network. */

import { hasRole, isAppRole, type AppRole } from "./auth-rules";

export const EXPIRY_ACTIONS = ["restrict", "archive"] as const;
export type ExpiryAction = (typeof EXPIRY_ACTIONS)[number];

export const ASSET_EXPIRED_REASON = "asset_expired";
export const ASSET_EXPIRY_ACTOR = "system:asset-expiry";
export const ASSET_EXPIRY_WARNING_DAYS = 14;
export const DEFAULT_EXPIRY_BYPASS_ROLE: AppRole = "approver";

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 24 * 60 * 60 * 1000;

export function isExpiryAction(value: unknown): value is ExpiryAction {
  return value === "restrict" || value === "archive";
}

export function parseExpiryBypassRole(value: unknown): AppRole {
  if (typeof value === "string" && isAppRole(value) && value !== "guest") return value;
  return DEFAULT_EXPIRY_BYPASS_ROLE;
}

/** Roles at or above the admin setting can download and add an expired asset to a collection. */
export function canBypassAssetExpiry(role: AppRole, minimum: AppRole): boolean {
  return hasRole(role, minimum);
}

export function utcDay(value: Date = new Date()): string {
  return value.toISOString().slice(0, 10);
}

/** Calendar date, stored as the first instant of that UTC day. */
export function expiresAtFromDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const day = DATE_RE.test(trimmed) ? trimmed : null;
  if (day) {
    const [y, mo, d] = day.split("-").map(Number);
    const dt = new Date(Date.UTC(y, mo - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
    return dt.toISOString();
  }
  const parsed = new Date(trimmed);
  if (Number.isNaN(parsed.getTime())) return null;
  return parsed.toISOString();
}

export function addUtcDays(iso: string, days: number): string {
  const start = new Date(iso);
  if (Number.isNaN(start.getTime())) return iso;
  return new Date(start.getTime() + days * DAY_MS).toISOString();
}

/** Whole UTC days from today until the expiry instant. Negative once it has passed. */
export function daysUntilExpiry(expiresAt: string, now: Date = new Date()): number | null {
  const at = new Date(expiresAt).getTime();
  if (Number.isNaN(at)) return null;
  const today = Date.parse(`${utcDay(now)}T00:00:00.000Z`);
  const expiryDay = Date.parse(`${utcDay(new Date(at))}T00:00:00.000Z`);
  return Math.round((expiryDay - today) / DAY_MS);
}

export function expiryCountdownLabel(expiresAt: string | null | undefined, now: Date = new Date()): string | null {
  if (!expiresAt) return null;
  const days = daysUntilExpiry(expiresAt, now);
  if (days == null || days < 0 || days > ASSET_EXPIRY_WARNING_DAYS) return null;
  if (days === 0) return "Expires today";
  if (days === 1) return "Expires in 1 d";
  return `Expires in ${days} d`;
}

export function isAutoExpired(input: {
  status?: string | null;
  restrictionReason?: string | null;
  expiredAt?: string | null;
}): boolean {
  if (input.expiredAt) return true;
  return input.restrictionReason === ASSET_EXPIRED_REASON;
}

/**
 * Staff download of an asset the expiry job restricted.
 * Archived-by-expiry stays off for every role. Other restriction reasons stay off.
 * When the module is off, an already-expired asset stays blocked until an admin turns it back on and extends it.
 * Since Oct 29, 2026 (item 1) watermarked means view only: below Approver an expired file shows
 * with a watermark, so it never downloads there, whatever `asset_expiry_bypass_role` says (the
 * bypass role still lets people add it to a collection, `staffCanShareExpired`).
 */
export function staffDownloadAllowed(input: {
  status: string;
  restrictionReason?: string | null;
  role: AppRole;
  bypassRole: AppRole;
  expiryEnabled: boolean;
}): boolean {
  if (input.status === "archived") return false;
  if (input.status !== "restricted") return true;
  if (!input.expiryEnabled) return false;
  if (input.restrictionReason !== ASSET_EXPIRED_REASON) return false;
  return hasRole(input.role, "approver") && canBypassAssetExpiry(input.role, input.bypassRole);
}

/** Adding an expired asset to a collection (the staff share path). */
export function staffCanShareExpired(input: {
  restrictionReason?: string | null;
  expiredAt?: string | null;
  status: string;
  role: AppRole;
  bypassRole: AppRole;
  expiryEnabled: boolean;
}): boolean {
  const expired =
    input.restrictionReason === ASSET_EXPIRED_REASON ||
    (input.status === "archived" && Boolean(input.expiredAt));
  if (!expired) return true;
  if (!input.expiryEnabled) return false;
  if (input.status === "archived") return false;
  return canBypassAssetExpiry(input.role, input.bypassRole);
}

export function extendExpiryIso(current: string | null, days: number, now: Date = new Date()): string {
  const base = current ? new Date(current) : null;
  const start = base && !Number.isNaN(base.getTime()) && base.getTime() > now.getTime() ? base : now;
  const day = utcDay(start);
  return addUtcDays(`${day}T00:00:00.000Z`, days);
}

/**
 * A row restricted for another reason (release revoked or expired, manual, or an older row
 * with no reason) keeps that reason when its expiry date passes. Only `expired_at` is set,
 * so the expiry bypass role can never open a file a release or a person restricted.
 */
export function keepsOtherRestriction(input: { status: string; restrictionReason?: string | null }): boolean {
  return input.status === "restricted" && input.restrictionReason !== ASSET_EXPIRED_REASON;
}

/** What the expiry job writes for one due row. Mirrors the SQL in `enforceAssetExpiry`. */
export function expiryOutcome(input: {
  status: string;
  restrictionReason?: string | null;
  expiryAction: string;
}): { status: string; restrictionReason: string | null; keepRestriction: boolean } {
  if (keepsOtherRestriction(input)) {
    return { status: "restricted", restrictionReason: input.restrictionReason ?? null, keepRestriction: true };
  }
  if (input.expiryAction === "archive") return { status: "archived", restrictionReason: null, keepRestriction: false };
  return { status: "restricted", restrictionReason: ASSET_EXPIRED_REASON, keepRestriction: false };
}

export const EXPIRED_NEEDS_ADMIN_MESSAGE = "This file has expired. An admin needs to extend it first.";
export const EXPIRED_MODULE_OFF_MESSAGE =
  "This file has expired. Turn asset expiry back on in Settings, then extend it.";

/**
 * Approve and lifting a restriction on an expired file. Only an admin may do it, and doing it
 * clears the expiry (the same as extending). While the module is off, expired files stay blocked.
 * Returns the message to show, or null when the action may go ahead.
 */
export function approveExpiryBlock(
  role: AppRole | null | undefined,
  asset: { expiredAt?: string | null; restrictionReason?: string | null },
  expiryEnabled: boolean = true,
): string | null {
  if (!isAutoExpired({ expiredAt: asset.expiredAt, restrictionReason: asset.restrictionReason })) return null;
  if (role !== "admin") return EXPIRED_NEEDS_ADMIN_MESSAGE;
  if (!expiryEnabled) return EXPIRED_MODULE_OFF_MESSAGE;
  return null;
}
