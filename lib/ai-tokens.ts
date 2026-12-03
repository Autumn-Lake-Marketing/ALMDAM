/**
 * Secrets for the AI connector: access, refresh, and personal tokens, OAuth codes, and PKCE.
 * Pure apart from node:crypto. Only the sha256 of a token is ever stored; the token itself is
 * shown once and never logged.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

export const TOKEN_PREFIX = {
  access: "almdam_at_",
  refresh: "almdam_rt_",
  pat: "almdam_pat_",
  code: "almdam_ac_",
  clientSecret: "almdam_cs_",
} as const;

export type TokenKind = keyof typeof TOKEN_PREFIX;

/** One hour. The AI app refreshes with its refresh token. */
export const ACCESS_TOKEN_TTL_S = 60 * 60;
/** Thirty days from the last refresh. After that the person connects again. */
export const REFRESH_TOKEN_TTL_S = 30 * 24 * 60 * 60;
/** Authorization codes are single use and last five minutes. */
export const AUTH_CODE_TTL_S = 5 * 60;

/** Personal key lifetimes offered on the AI connections page, in days. Null means it does not expire. */
export const PAT_EXPIRY_CHOICES: readonly (number | null)[] = [30, 90, 365, null];

const SECRET_BODY = /^[A-Za-z0-9_-]{43}$/;

export function newToken(kind: TokenKind): string {
  return `${TOKEN_PREFIX[kind]}${randomBytes(32).toString("base64url")}`;
}

/** Hex sha256. The only form of a token that reaches the database. */
export function hashToken(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

/** Which kind of token this looks like, or null when it is not one of ours. */
export function tokenKind(token: string): TokenKind | null {
  for (const kind of Object.keys(TOKEN_PREFIX) as TokenKind[]) {
    const prefix = TOKEN_PREFIX[kind];
    if (token.startsWith(prefix) && SECRET_BODY.test(token.slice(prefix.length))) return kind;
  }
  return null;
}

/** "almdam_pat_Ab3d…" so people can tell their keys apart without the key itself. */
export function tokenHint(token: string): string {
  const kind = tokenKind(token);
  if (!kind) return "";
  const prefix = TOKEN_PREFIX[kind];
  return `${prefix}${token.slice(prefix.length, prefix.length + 4)}…`;
}

/** The token from `Authorization: Bearer …`, or null. */
export function parseBearer(header: string | null | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header.trim());
  return match ? match[1] : null;
}

/** RFC 7636: 43 to 128 characters from the unreserved set. */
export function isValidCodeVerifier(value: string): boolean {
  return /^[A-Za-z0-9._~-]{43,128}$/.test(value);
}

/** An S256 challenge is the 43-character base64url form of a sha256. */
export function isValidCodeChallenge(value: string): boolean {
  return /^[A-Za-z0-9_-]{43}$/.test(value);
}

export function pkceChallenge(verifier: string): string {
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

/** True when the verifier hashes to the stored S256 challenge. */
export function verifyPkceS256(verifier: string, challenge: string): boolean {
  if (!isValidCodeVerifier(verifier) || !isValidCodeChallenge(challenge)) return false;
  return safeEqual(pkceChallenge(verifier), challenge);
}

export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

/** Expiry for a personal key created now, or null for no expiry. */
export function patExpiresAt(days: number | null, now: Date = new Date()): Date | null {
  if (days == null) return null;
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
}

export function parsePatExpiryDays(raw: unknown): number | null | undefined {
  const value = String(raw ?? "").trim();
  if (value === "never") return null;
  const days = Number(value);
  if (!Number.isInteger(days)) return undefined;
  return PAT_EXPIRY_CHOICES.includes(days) ? days : undefined;
}
