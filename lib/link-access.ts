import "server-only";
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export const ACCESS_MODES = ["open", "password", "invite_only"] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];

/**
 * One message for a wrong password or an email that is not on an invite list,
 * so the reply does not confirm who is on the list.
 */
export const ACCESS_DENIED = "That didn't work. Check what you entered and try again.";
export const ACCESS_DENIED_PASSWORD = ACCESS_DENIED;
export const ACCESS_DENIED_EMAIL = ACCESS_DENIED;
export const ACCESS_REQUIRED = "This link requires access before uploading.";

export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const SCRYPT_KEYLEN = 64;

export function isAccessMode(value: unknown): value is AccessMode {
  return typeof value === "string" && (ACCESS_MODES as readonly string[]).includes(value);
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

export function isValidEmail(value: string): boolean {
  return EMAIL_RE.test(normalizeEmail(value));
}

export function isEmailAllowed(allowlist: string[], email: string): boolean {
  const needle = normalizeEmail(email);
  return allowlist.some((item) => normalizeEmail(item) === needle);
}

export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, SCRYPT_KEYLEN, {
    N: SCRYPT_N,
    r: SCRYPT_R,
    p: SCRYPT_P,
  });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const parts = stored.split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4], "hex");
    const expected = Buffer.from(parts[5], "hex");
    if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
    if (salt.length === 0 || expected.length === 0) return false;
    const actual = scryptSync(password, salt, expected.length, { N, r, p });
    if (actual.length !== expected.length) return false;
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function accessCookieName(token: string): string {
  const h = createHash("sha256").update(token).digest("hex").slice(0, 16);
  return `almdam_u_${h}`;
}

/** Library share password cookie. Gallery links keep accessCookieName. */
export function libraryShareCookieName(token: string): string {
  const h = createHash("sha256").update(token).digest("hex").slice(0, 16);
  return `almdam_s_${h}`;
}

export type SharePasswordCookie = {
  token: string;
  linkId: string | null;
  passwordVersion: number;
};

/** Signed cookie for a share-link password. Payload includes the link id and password version. */
export function signSharePasswordCookie(input: {
  token: string;
  linkId: string;
  passwordVersion: number;
}): string {
  const payload = Buffer.from(
    JSON.stringify({
      t: input.token,
      id: input.linkId,
      v: input.passwordVersion,
      m: "password",
    }),
  ).toString("base64url");
  return `${payload}.${hmac(payload)}`;
}

/**
 * Verifies a share password cookie.
 * A gallery cookie from before password_version (token + mode only) is version 1 with no link id.
 */
export function parseSharePasswordCookie(value: string | undefined): SharePasswordCookie | null {
  if (!value) return null;
  const dot = value.indexOf(".");
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  if (!payload || !sig || !signaturesMatch(sig, hmac(payload))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      t?: unknown;
      id?: unknown;
      v?: unknown;
      m?: unknown;
    };
    if (typeof parsed.t !== "string" || !parsed.t || parsed.m !== "password") return null;
    if (
      typeof parsed.id === "string" &&
      parsed.id &&
      typeof parsed.v === "number" &&
      Number.isInteger(parsed.v) &&
      parsed.v >= 1
    ) {
      return { token: parsed.t, linkId: parsed.id, passwordVersion: parsed.v };
    }
    if (parsed.id == null && parsed.v == null) {
      return { token: parsed.t, linkId: null, passwordVersion: 1 };
    }
    return null;
  } catch {
    return null;
  }
}

function accessSecret(): string {
  const secret = process.env.DATABASE_URL;
  if (!secret) throw new Error("Missing DATABASE_URL.");
  return secret;
}

function hmac(payload: string): string {
  return createHmac("sha256", accessSecret()).update(payload).digest("base64url");
}

function signaturesMatch(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}

export type AccessSession = {
  token: string;
  mode: AccessMode;
  email: string | null;
  /** Upload/request link password_version when the cookie was set. Null for invite cookies and legacy cookies. */
  passwordVersion: number | null;
};

/**
 * Signed cookie for an upload link (/u) or request link (/r).
 * Password cookies carry the link's password_version, so changing the password
 * cuts off everyone who unlocked the old one.
 */
export function signAccessCookie(session: {
  token: string;
  mode: AccessMode;
  email: string | null;
  passwordVersion?: number | null;
}): string {
  const body: { t: string; m: AccessMode; e: string | null; v?: number } = {
    t: session.token,
    m: session.mode,
    e: session.email,
  };
  if (session.mode === "password") {
    const v = session.passwordVersion;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1) {
      throw new Error("A password access cookie needs a password version.");
    }
    body.v = v;
  }
  const payload = Buffer.from(JSON.stringify(body)).toString("base64url");
  return `${payload}.${hmac(payload)}`;
}

/** Verifies the signature and shape. Malformed or tampered values return null (never throw). */
export function parseAccessCookie(value: string | undefined): AccessSession | null {
  if (!value) return null;
  const dot = value.indexOf(".");
  if (dot <= 0) return null;
  const payload = value.slice(0, dot);
  const sig = value.slice(dot + 1);
  if (!payload || !sig || !signaturesMatch(sig, hmac(payload))) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      t?: unknown;
      m?: unknown;
      e?: unknown;
      v?: unknown;
    } | null;
    if (!parsed || typeof parsed !== "object") return null;
    if (typeof parsed.t !== "string" || !parsed.t || !isAccessMode(parsed.m)) return null;
    const email = typeof parsed.e === "string" && parsed.e.trim() ? normalizeEmail(parsed.e) : null;
    const passwordVersion =
      typeof parsed.v === "number" && Number.isInteger(parsed.v) && parsed.v >= 1 ? parsed.v : null;
    return { token: parsed.t, mode: parsed.m, email, passwordVersion };
  } catch {
    return null;
  }
}

/** Pure check of a parsed cookie against the link. Exported for tests. */
export function accessSessionGrants(
  link: { token: string; access_mode: AccessMode; invite_emails: string[]; password_version: number },
  session: AccessSession | null,
): { granted: true; email: string | null } | { granted: false } {
  if (link.access_mode === "open") return { granted: true, email: null };
  if (!session || session.token !== link.token || session.mode !== link.access_mode) {
    return { granted: false };
  }
  if (link.access_mode === "invite_only") {
    if (!session.email || !isEmailAllowed(link.invite_emails, session.email)) {
      return { granted: false };
    }
    return { granted: true, email: session.email };
  }
  // Password mode: a cookie from before password_version (no v) or from an
  // older password is not enough. The visitor enters the password again.
  if (session.passwordVersion == null || session.passwordVersion !== link.password_version) {
    return { granted: false };
  }
  return { granted: true, email: null };
}

export function readAccessSession(
  link: { token: string; access_mode: AccessMode; invite_emails: string[]; password_version: number },
  cookieValue: string | undefined,
): { granted: true; email: string | null } | { granted: false } {
  if (link.access_mode === "open") return { granted: true, email: null };
  return accessSessionGrants(link, parseAccessCookie(cookieValue));
}

function readCookiePair(part: string): { name: string; value: string } | null {
  const trimmed = part.trim();
  const eq = trimmed.indexOf("=");
  if (eq <= 0) return null;
  const name = trimmed.slice(0, eq);
  const raw = trimmed.slice(eq + 1);
  try {
    return { name, value: decodeURIComponent(raw) };
  } catch {
    return { name, value: raw };
  }
}

export function cookieHeaderValue(request: Request, name: string): string | undefined {
  const header = request.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const pair = readCookiePair(part);
    if (pair?.name === name) return pair.value;
  }
  return undefined;
}

/** Every value for this name. Browsers can send an older path=/ cookie beside a path-scoped one. */
export function cookieHeaderValues(header: string | null, name: string): string[] {
  if (!header) return [];
  const values: string[] = [];
  for (const part of header.split(";")) {
    const pair = readCookiePair(part);
    if (pair?.name === name) values.push(pair.value);
  }
  return values;
}

export function accessCookieOptions(): {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
} {
  return {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
  };
}
