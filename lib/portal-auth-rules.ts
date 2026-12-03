/**
 * Marketing Portal read API (Nov 25, 2026): who may call it and how often. Pure apart from
 * node:crypto, so the rules are unit tested without a server.
 *
 * The portal is another AutumnAvi app that calls ALMDAM server to server. It holds one service
 * token, sent as `Authorization: Bearer <token>`. ALMDAM keeps it only in the environment:
 * `MARKETING_PORTAL_READ_TOKEN` (the current token) and, while a new one is being rolled out,
 * `MARKETING_PORTAL_READ_TOKEN_PREVIOUS` (still accepted, so the portal can switch without an
 * outage). Rotating is changing the env vars and redeploying; nothing is stored in the database.
 *
 * A token shorter than 32 characters, or one that is the same value as another ALMDAM secret,
 * does not count, so the API answers "not set up" instead of opening on a weak or shared value.
 * Tokens are compared as SHA-256 digests with timingSafeEqual against every configured token
 * (no early exit), so neither the length nor which token matched leaks through timing.
 */

import { createHash, timingSafeEqual } from "node:crypto";

export const PORTAL_TOKEN_ENV = "MARKETING_PORTAL_READ_TOKEN";
export const PORTAL_PREVIOUS_TOKEN_ENV = "MARKETING_PORTAL_READ_TOKEN_PREVIOUS";
export const PORTAL_TOKEN_MIN_LENGTH = 32;
/** A header longer than this is refused before hashing. */
export const PORTAL_HEADER_MAX_LENGTH = 1024;

/** Secrets the portal token must never equal (named only here; never in an answer or log). */
const OTHER_SECRET_ENVS = [
  "CRON_SECRET",
  "DATABASE_URL",
  "VIDEO_WORKER_SECRET",
  "VIDEO_WORKER_GITHUB_TOKEN",
  "MEDIA_SIGNING_SECRET",
  "SUPABASE_SERVICE_ROLE_KEY",
  "R2_ACCESS_KEY_ID",
  "R2_SECRET_ACCESS_KEY",
  "DROPBOX_ACCESS_TOKEN",
  "DROPBOX_APP_SECRET",
  "CLOUDINARY_API_SECRET",
  "AI_GATEWAY_API_KEY",
  "SLACK_WEBHOOK_URL",
  "VERCEL_AUTOMATION_BYPASS_SECRET",
  "VERCEL_OIDC_TOKEN",
] as const;

export type PortalKeySlot = "current" | "previous";

export type PortalTokens = { slot: PortalKeySlot; digest: Buffer }[];

export type PortalConfig = { ok: true; tokens: PortalTokens } | { ok: false; reason: "unset" | "too_short" | "reused" };

function digest(value: string): Buffer {
  return createHash("sha256").update(`almdam:portal-read:v1:${value}`).digest();
}

/** The configured tokens, or why the API is not set up. */
export function portalConfig(env: Record<string, string | undefined>): PortalConfig {
  const current = (env[PORTAL_TOKEN_ENV] ?? "").trim();
  if (!current) return { ok: false, reason: "unset" };
  if (current.length < PORTAL_TOKEN_MIN_LENGTH) return { ok: false, reason: "too_short" };
  const previous = (env[PORTAL_PREVIOUS_TOKEN_ENV] ?? "").trim();
  const others = OTHER_SECRET_ENVS.map((name) => (env[name] ?? "").trim()).filter(Boolean);
  if (others.includes(current)) return { ok: false, reason: "reused" };
  const tokens: PortalTokens = [{ slot: "current", digest: digest(current) }];
  if (previous && previous !== current && previous.length >= PORTAL_TOKEN_MIN_LENGTH && !others.includes(previous)) {
    tokens.push({ slot: "previous", digest: digest(previous) });
  }
  return { ok: true, tokens };
}

/** The bearer value of an Authorization header, or "" (missing, empty, another scheme, too long). */
export function bearerToken(header: string | null | undefined): string {
  if (typeof header !== "string" || header.length === 0 || header.length > PORTAL_HEADER_MAX_LENGTH) return "";
  const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header);
  return match ? match[1] : "";
}

/**
 * Which configured token the header carries, or null. Every configured token is compared (fixed
 * work per call); the given value is hashed first, so the comparison never depends on its length.
 */
export function matchPortalToken(header: string | null | undefined, tokens: PortalTokens): PortalKeySlot | null {
  const given = bearerToken(header);
  // Hash even when nothing was sent, so a missing header costs the same as a wrong one.
  const candidate = digest(given);
  let found: PortalKeySlot | null = null;
  for (const token of tokens) {
    const same = timingSafeEqual(candidate, token.digest);
    if (same && given.length > 0 && found === null) found = token.slot;
  }
  return found;
}

/** Why a request was refused before any data was read (for the audit row; never the token). */
export function refusalReason(header: string | null | undefined): "missing" | "invalid" {
  return bearerToken(header) ? "invalid" : "missing";
}

export const PORTAL_WINDOW_MS = 60_000;
/** Successful reads per minute for one token, per server instance. */
export const PORTAL_READS_PER_WINDOW = 300;
/** Refused (401) requests per minute from one address before wrong tokens from it get 429 (the right token always passes). */
export const PORTAL_FAILURES_PER_WINDOW = 20;

type Bucket = { start: number; count: number };

/**
 * A fixed one-minute window per key, in memory (best effort: each Vercel instance counts on its
 * own, which is enough to stop a runaway loop or a guessing script without a hosted store).
 */
export class WindowLimiter {
  private readonly buckets = new Map<string, Bucket>();

  constructor(
    readonly max: number,
    readonly windowMs: number = PORTAL_WINDOW_MS,
  ) {}

  private bucket(key: string, now: number): Bucket | null {
    const current = this.buckets.get(key);
    if (!current || now - current.start >= this.windowMs) return null;
    return current;
  }

  /** Seconds until the window ends, when this key is over its limit; else 0. Does not count. */
  blockedFor(key: string, now: number = Date.now()): number {
    const current = this.bucket(key, now);
    if (!current || current.count < this.max) return 0;
    return Math.max(1, Math.ceil((current.start + this.windowMs - now) / 1000));
  }

  /** Counts one request. Returns seconds to wait when it went over the limit, else 0. */
  hit(key: string, now: number = Date.now()): number {
    const current = this.bucket(key, now);
    if (!current) {
      this.buckets.set(key, { start: now, count: 1 });
      if (this.buckets.size > 4000) this.sweep(now);
      return this.max >= 1 ? 0 : Math.max(1, Math.ceil(this.windowMs / 1000));
    }
    current.count += 1;
    if (current.count <= this.max) return 0;
    return Math.max(1, Math.ceil((current.start + this.windowMs - now) / 1000));
  }

  /** The first refusal in a window (count 1 after `hit`), so only one audit row is written per window. */
  firstInWindow(key: string, now: number = Date.now()): boolean {
    return this.bucket(key, now)?.count === 1;
  }

  private sweep(now: number): void {
    for (const [key, bucket] of this.buckets) {
      if (now - bucket.start >= this.windowMs) this.buckets.delete(key);
    }
  }

  reset(): void {
    this.buckets.clear();
  }
}

/** A short, keyed hash of the caller's address for the per-address limit. The address is never kept. */
export function addressKey(headers: { get(name: string): string | null }): string {
  const ip = headers.get("x-real-ip")?.trim() || headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  return createHash("sha256").update(`almdam:portal-ip:${ip.slice(0, 128)}`).digest("hex").slice(0, 32);
}
