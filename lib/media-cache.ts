/**
 * Cache-Control for pictures served by `/api/media/<token>`. Pure.
 *
 * The token in the URL is the capability, so a shared cache (Vercel's CDN) keyed on the URL may
 * keep a picture only for links that anyone holding the URL may open anyway, and never past the
 * moment the token stops working:
 *
 * - `role` (staff pages): private. The browser keeps it until the token expires; the CDN never
 *   does, because whether a clean picture may still be shown is re-checked per role.
 * - `link` (share pages, previews made after a route's own checks): shared. `s-maxage` plus
 *   `stale-while-revalidate` together end at least a minute before the token expires, so a
 *   cached copy is never served once the token itself would be refused.
 * - `public` (email-signature logos; no expiry): shared for a day. A file that is restricted or
 *   expires drops out of the CDN within about a day.
 *
 * Downloads and redirects to short-lived presigned URLs are never cached (`no-store`).
 */

import type { MediaAudience } from "./media-token";

/** Kept between the end of any cached copy and the token's expiry. */
export const EXPIRY_MARGIN_S = 60;
/** Longest a browser or the CDN keeps a picture made for a link with an expiry. */
export const MAX_CACHE_S = 86_400;
/** Longest the CDN may serve a stale copy while it fetches a fresh one. */
export const MAX_STALE_S = 300;
/** Public logos (no expiry). */
export const PUBLIC_BROWSER_S = 3_600;
export const PUBLIC_SHARED_S = 86_400;
export const PUBLIC_STALE_S = 3_600;

export function mediaCacheControl(input: {
  audience: MediaAudience;
  /** Token expiry, seconds since epoch; null only for public links. */
  expiresAt: number | null;
  nowSeconds: number;
}): string {
  const { audience } = input;
  if (audience.kind === "public") {
    return `public, max-age=${PUBLIC_BROWSER_S}, s-maxage=${PUBLIC_SHARED_S}, stale-while-revalidate=${PUBLIC_STALE_S}`;
  }
  const left = input.expiresAt == null ? 0 : Math.min(MAX_CACHE_S, input.expiresAt - input.nowSeconds - EXPIRY_MARGIN_S);
  if (audience.kind === "role") {
    return left > 0 ? `private, max-age=${left}, immutable` : "private, no-cache";
  }
  // Too close to expiry to be worth sharing: the browser may keep it briefly, the CDN not at all.
  if (left < 60) return left > 0 ? `private, max-age=${left}` : "private, no-cache";
  const stale = Math.min(MAX_STALE_S, Math.floor(left / 4));
  return `public, max-age=${left}, s-maxage=${left - stale}, stale-while-revalidate=${stale}, immutable`;
}

/** Seconds a shared cache may serve the response, stale window included (0 when not shared). */
export function sharedCacheSeconds(cacheControl: string): number {
  if (!/(^|,\s*)public(,|$)/.test(cacheControl)) return 0;
  const sMax = /s-maxage=(\d+)/.exec(cacheControl);
  if (!sMax) return 0;
  const stale = /stale-while-revalidate=(\d+)/.exec(cacheControl);
  return Number(sMax[1]) + (stale ? Number(stale[1]) : 0);
}
