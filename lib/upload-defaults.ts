/**
 * Defaults every staff upload path applies (Upload page, Dropbox import, AI apps). Pure.
 *
 * - Uploaded by: the signed-in email, with an optional display name in front (`actorLabel`).
 * - Tags: comma-separated text or a list, trimmed, empty items dropped. Embedded file keywords
 *   fill in later only when no tags were given (`prefillTags`).
 * - Expiry: only while `asset_expiry_enabled` is on. A bad date is refused; the action defaults
 *   to restrict.
 */

import { actorLabel } from "./auth-rules";
import { expiresAtFromDate, isExpiryAction, type ExpiryAction } from "./asset-expiry-rules";

export const EXPIRY_DATE_ERROR = "Expires on is not a valid date.";

export function staffUploadedBy(displayName: string | null | undefined, email: string): string {
  return actorLabel(displayName ?? "", email);
}

/** Tag text from the upload form (comma-separated) or a list from an API caller. */
export function splitTagText(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.map((item) => String(item ?? "")) : String(typeof value === "string" ? value : "").split(",");
  return raw.map((tag) => tag.trim()).filter(Boolean);
}

export type StaffExpiry =
  | { ok: true; expiresAt: string | null; expiryAction: ExpiryAction }
  | { ok: false; error: string };

/** Expiry chosen at upload. Ignored (no expiry, restrict) while the module is off. */
export function staffExpiry(input: { enabled: boolean; expiresOn: unknown; expiryAction: unknown }): StaffExpiry {
  if (!input.enabled) return { ok: true, expiresAt: null, expiryAction: "restrict" };
  const raw = typeof input.expiresOn === "string" ? input.expiresOn.trim() : "";
  const expiresAt = raw ? expiresAtFromDate(raw) : null;
  if (raw && !expiresAt) return { ok: false, error: EXPIRY_DATE_ERROR };
  return { ok: true, expiresAt, expiryAction: isExpiryAction(input.expiryAction) ? input.expiryAction : "restrict" };
}
