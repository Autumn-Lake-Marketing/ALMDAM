/**
 * Signed links to the image engine (`/api/media/<token>`). Pure apart from node:crypto.
 *
 * A token names one file version (asset id plus the Cloudinary delivery URL the app built, which
 * carries the public id and the transform chain) and who it was made for. It never carries a
 * storage key: the route looks the original up itself. Token = base64url(JSON) + "." +
 * base64url(HMAC-SHA256), with a key derived on the server from MEDIA_SIGNING_SECRET or
 * CRON_SECRET.
 *
 * Who a link is for decides what the route re-checks when it is opened:
 * - `role`: a page drew it for someone with that role. A clean (unmarked) picture is refused once
 *   that role would only get a marked one (the file was restricted, expired, sent back, ...).
 * - `link`: a route that already ran its own checks (share links, downloads) made it; it is
 *   short-lived.
 * - `public`: brand-template email logos, pasted into mail apps. No expiry; the file must stay
 *   approved and unrestricted.
 */

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { isAppRole, type AppRole } from "./auth-rules";

export type MediaAudience = { kind: "role"; role: AppRole } | { kind: "link" } | { kind: "public" };

export type MediaTokenPayload = {
  v: 1;
  /** Asset id. */
  a: string;
  /** Unsigned Cloudinary delivery URL (chain, public id, extension). */
  u: string;
  /** Role, for `role` links. */
  r?: AppRole;
  /** 1 for `link`, 2 for `public`. */
  k?: 1 | 2;
  /** Expiry, seconds since epoch. Null only for `public`. */
  x: number | null;
};

/** Pictures drawn on a page work for 6 to 12 hours: one URL per 6-hour window, so browsers cache. */
export const VIEW_WINDOW_S = 6 * 60 * 60;
/** Redirects (downloads, share previews): 10 minutes. */
export const LINK_TTL_S = 10 * 60;

export function mediaTokenKey(secret: string | null | undefined): Buffer | null {
  const value = (secret ?? "").trim();
  if (value.length < 16) return null;
  return createHash("sha256").update(`almdam:media-url:v1:${value}`).digest();
}

/** Expiry for a picture on a page: the end of the next 6-hour window, so it lasts 6 to 12 hours. */
export function viewExpiry(nowMs: number = Date.now()): number {
  const now = Math.floor(nowMs / 1000);
  return (Math.floor(now / VIEW_WINDOW_S) + 2) * VIEW_WINDOW_S;
}

export function linkExpiry(nowMs: number = Date.now(), ttlSeconds: number = LINK_TTL_S): number {
  return Math.floor(nowMs / 1000) + ttlSeconds;
}

function b64(buffer: Buffer): string {
  return buffer.toString("base64url");
}

export function audienceOf(payload: MediaTokenPayload): MediaAudience {
  if (payload.k === 2) return { kind: "public" };
  if (payload.k === 1 || !payload.r) return { kind: "link" };
  return { kind: "role", role: payload.r };
}

export function makeMediaPayload(input: {
  assetId: string;
  url: string;
  audience: MediaAudience;
  expiresAt: number | null;
}): MediaTokenPayload {
  const base = { v: 1 as const, a: input.assetId, u: input.url };
  if (input.audience.kind === "public") return { ...base, k: 2, x: null };
  if (input.audience.kind === "link") return { ...base, k: 1, x: input.expiresAt };
  return { ...base, r: input.audience.role, x: input.expiresAt };
}

export function signMediaToken(payload: MediaTokenPayload, key: Buffer): string {
  const body = b64(Buffer.from(JSON.stringify(payload), "utf8"));
  const mac = b64(createHmac("sha256", key).update(body).digest());
  return `${body}.${mac}`;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Payload when the MAC matches and the link has not expired; otherwise null. */
export function verifyMediaToken(token: string, key: Buffer, nowMs: number = Date.now()): MediaTokenPayload | null {
  if (typeof token !== "string" || token.length > 4096) return null;
  const dot = token.indexOf(".");
  if (dot < 1 || dot !== token.lastIndexOf(".")) return null;
  const body = token.slice(0, dot);
  const mac = token.slice(dot + 1);
  const expected = createHmac("sha256", key).update(body).digest();
  let given: Buffer;
  try {
    given = Buffer.from(mac, "base64url");
  } catch {
    return null;
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  let payload: MediaTokenPayload;
  try {
    payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as MediaTokenPayload;
  } catch {
    return null;
  }
  if (!payload || payload.v !== 1 || typeof payload.a !== "string" || !UUID_RE.test(payload.a)) return null;
  if (typeof payload.u !== "string" || !payload.u.startsWith("https://res.cloudinary.com/")) return null;
  if (payload.r != null && !isAppRole(payload.r)) return null;
  if (payload.k === 2) return payload.x === null ? payload : null;
  if (typeof payload.x !== "number" || payload.x * 1000 <= nowMs) return null;
  return payload;
}
