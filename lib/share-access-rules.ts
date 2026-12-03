/**
 * Pure share-link access decisions. No database, cookies, or network.
 *
 * Library links store the visitor gate on viewer_access (link|password|login)
 * because access_mode is already full|watermarked delivery.
 * Gallery links store it on access_mode, where open means link-only.
 *
 * Login restrictions: when both an email list and a minimum role are set,
 * either one is enough. When neither is set, any active ALMDAM user may open the link.
 */

import { hasRole, isAppRole, normalizeAuthEmail, type AppRole } from "./auth-rules";

export const SHARE_GATES = ["link", "password", "login"] as const;
export type ShareGate = (typeof SHARE_GATES)[number];

export const SHARE_LINK_KINDS = ["library", "gallery"] as const;
export type ShareLinkKind = (typeof SHARE_LINK_KINDS)[number];

/**
 * link_kind values in share_link_access_attempts. Upload links (/u) and request
 * links (/r) share the same password attempt limiter as /s and /c.
 */
export const ATTEMPT_LINK_KINDS = ["library", "gallery", "upload", "request"] as const;
export type AttemptLinkKind = (typeof ATTEMPT_LINK_KINDS)[number];

export const SHARE_ACCESS_DECISIONS = [
  "allow",
  "need_password",
  "need_login",
  "forbidden_user",
  "unavailable",
] as const;
export type ShareAccessDecision = (typeof SHARE_ACCESS_DECISIONS)[number];

export const SHARE_PASSWORD_MIN = 8;
export const SHARE_ATTEMPT_LIMIT = 5;
export const SHARE_ATTEMPT_WINDOW_MS = 15 * 60 * 1000;
export const SHARE_ATTEMPT_HOUR_LIMIT = 50;
export const SHARE_ATTEMPT_HOUR_MS = 60 * 60 * 1000;

export const SHARE_UNAVAILABLE_MESSAGE = "This link is temporarily unavailable.";
export const SHARE_FORBIDDEN_MESSAGE = "Your account doesn't have access to this link.";
export const SHARE_RATE_LIMIT_MESSAGE = "Too many attempts. Try again in 15 minutes.";
export const SHARE_WRONG_PASSWORD = "That password is incorrect.";

export type ShareAccessLink = {
  id: string;
  token: string;
  gate: ShareGate;
  passwordVersion: number;
  allowedEmails: readonly string[];
  allowedMinRole: AppRole | null;
};

export type ShareAccessFlags = {
  shareLinksEnabled: boolean;
  passwordEnabled: boolean;
  loginEnabled: boolean;
};

export type ShareAccessSession = {
  email: string;
  role: AppRole;
  active: boolean;
} | null;

/** A verified password cookie. linkId null is a gallery cookie from before password_version was stored. */
export type ShareAccessCookie = {
  token: string;
  linkId: string | null;
  passwordVersion: number;
} | null;

export type ShareOpenRecord = {
  opened_at: string;
  viewer_email: string | null;
  access_mode: string;
};

export function isShareGate(value: string): value is ShareGate {
  return (SHARE_GATES as readonly string[]).includes(value);
}

/** Gallery stores link-only as open. */
export function galleryGate(mode: string | null | undefined): ShareGate {
  if (mode === "password" || mode === "login") return mode;
  return "link";
}

export function storedGalleryMode(gate: ShareGate): "open" | "password" | "login" {
  return gate === "link" ? "open" : gate;
}

export function shareGateLabel(gate: ShareGate): string {
  if (gate === "password") return "Require password";
  if (gate === "login") return "Require sign-in";
  return "Link only";
}

export function shareGatePaused(gate: ShareGate, flags: ShareAccessFlags): boolean {
  if (!flags.shareLinksEnabled) return true;
  if (gate === "password") return !flags.passwordEnabled;
  if (gate === "login") return !flags.loginEnabled;
  return false;
}

export function sharePasswordError(password: string): string | null {
  if (password.length < SHARE_PASSWORD_MIN) return "Password must be at least 8 characters.";
  if (password.length > 200) return "Password is too long.";
  return null;
}

export function parseEmailList(value: unknown): { emails: string[] } | { error: string } {
  const raw = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[,;\n]+/)
      : [];
  const emails: string[] = [];
  for (const item of raw) {
    const text = String(item).trim();
    if (!text) continue;
    const email = normalizeAuthEmail(text);
    if (!email) return { error: "Enter a valid email address." };
    if (!emails.includes(email)) emails.push(email);
  }
  if (emails.length > 50) return { error: "Too many email addresses." };
  return { emails };
}

export type ParsedShareAccess = {
  gate: ShareGate;
  password: string | null;
  allowedEmails: string[];
  allowedMinRole: AppRole | null;
};

/**
 * Reads viewer_access (link|password|login). Gallery clients may still send
 * access_mode open|password|login. Library delivery full|watermarked is ignored here.
 */
export function parseShareAccessBody(
  body: unknown,
  options: {
    passwordEnabled: boolean;
    loginEnabled: boolean;
    requirePassword: boolean;
    defaultGate: ShareGate;
  },
): { error: string } | { input: ParsedShareAccess } {
  if (!body || typeof body !== "object") return { error: "Invalid JSON" };
  const record = body as Record<string, unknown>;
  let gate = options.defaultGate;
  if (typeof record.viewer_access === "string" && record.viewer_access.trim()) {
    if (!isShareGate(record.viewer_access)) {
      return { error: "Access must be link only, password, or sign-in." };
    }
    gate = record.viewer_access;
  } else if (typeof record.access_mode === "string") {
    const mode = record.access_mode;
    if (mode === "open" || mode === "link") gate = "link";
    else if (mode === "password" || mode === "login") gate = mode;
    else if (mode !== "full" && mode !== "watermarked" && mode !== "") {
      return { error: "Access must be link only, password, or sign-in." };
    }
  }

  if (gate === "password" && !options.passwordEnabled) return { error: "Password access is turned off." };
  if (gate === "login" && !options.loginEnabled) return { error: "Sign-in access is turned off." };

  const password = typeof record.password === "string" && record.password.length > 0 ? record.password : null;
  if (gate === "password" && options.requirePassword && !password) {
    return { error: "Password is required for password-protected links." };
  }
  if (password) {
    const problem = sharePasswordError(password);
    if (problem) return { error: problem };
  }

  const emails = parseEmailList(record.allowed_emails ?? []);
  if ("error" in emails) return emails;

  let allowedMinRole: AppRole | null = null;
  if (record.allowed_min_role != null && record.allowed_min_role !== "") {
    if (typeof record.allowed_min_role !== "string" || !isAppRole(record.allowed_min_role)) {
      return { error: "Minimum role must be viewer, contributor, approver, or admin." };
    }
    allowedMinRole = record.allowed_min_role;
  }

  return {
    input: {
      gate,
      password,
      allowedEmails: emails.emails,
      allowedMinRole,
    },
  };
}

/**
 * Fail closed: a password or login link whose flag is off is unavailable.
 * It never falls open. share_links_enabled off makes every mode unavailable.
 * now is accepted so callers can pass a clock; expiry is decided by the link status helpers.
 */
export function decideShareAccess(input: {
  link: ShareAccessLink;
  flags: ShareAccessFlags;
  session: ShareAccessSession;
  cookie: ShareAccessCookie;
  now: number;
}): ShareAccessDecision {
  void input.now;
  if (!input.flags.shareLinksEnabled) return "unavailable";
  if (input.link.gate === "password" && !input.flags.passwordEnabled) return "unavailable";
  if (input.link.gate === "login" && !input.flags.loginEnabled) return "unavailable";
  if (input.link.gate === "link") return "allow";
  if (input.link.gate === "password") {
    return passwordCookieGrants(input.link, input.cookie) ? "allow" : "need_password";
  }
  const session = input.session;
  if (!session || !session.active) {
    return session && !session.active ? "forbidden_user" : "need_login";
  }
  return loginAllows(input.link, session) ? "allow" : "forbidden_user";
}

/** True when this cookie was issued for this link and this password version. */
export function passwordCookieGrants(
  link: Pick<ShareAccessLink, "id" | "token" | "passwordVersion">,
  cookie: ShareAccessCookie,
): boolean {
  if (!cookie || cookie.token !== link.token) return false;
  if (cookie.passwordVersion !== link.passwordVersion) return false;
  if (cookie.linkId != null && cookie.linkId !== link.id) return false;
  return true;
}

/**
 * Email list and minimum role are OR when both are set.
 * Neither set: any active user.
 */
export function loginAllows(
  link: Pick<ShareAccessLink, "allowedEmails" | "allowedMinRole">,
  session: { email: string; role: AppRole },
): boolean {
  const emails = link.allowedEmails
    .map((item) => normalizeAuthEmail(item))
    .filter((item): item is string => Boolean(item));
  const min = link.allowedMinRole;
  const email = normalizeAuthEmail(session.email);
  const emailOk = Boolean(email) && emails.includes(email as string);
  const roleOk = min != null && hasRole(session.role, min);
  if (emails.length === 0 && !min) return true;
  if (emails.length > 0 && min) return emailOk || roleOk;
  if (emails.length > 0) return emailOk;
  return roleOk;
}

/**
 * Failed attempt timestamps, in ms. Five failures in 15 minutes from this IP, or
 * 50 failures in an hour on this link from any IP, locks the next try.
 * `linkFailedAtMs` is every failure on the link (all IPs), not filtered by IP.
 */
export function shareAttemptsLimited(
  ipFailedAtMs: readonly number[],
  now: number,
  linkFailedAtMs: readonly number[],
): boolean {
  let quarter = 0;
  for (const at of ipFailedAtMs) {
    const age = now - at;
    if (age >= 0 && age < SHARE_ATTEMPT_WINDOW_MS) quarter += 1;
  }
  if (quarter >= SHARE_ATTEMPT_LIMIT) return true;
  let hour = 0;
  for (const at of linkFailedAtMs) {
    const age = now - at;
    if (age >= 0 && age < SHARE_ATTEMPT_HOUR_MS) hour += 1;
  }
  return hour >= SHARE_ATTEMPT_HOUR_LIMIT;
}

export function shareLoginPath(kind: ShareLinkKind, token: string): string {
  const path = kind === "library" ? `/s/${encodeURIComponent(token)}` : `/c/${encodeURIComponent(token)}`;
  return `/login?next=${encodeURIComponent(path)}`;
}

export function shareCookiePaths(kind: ShareLinkKind, token: string): readonly string[] {
  if (kind === "library") return [`/s/${token}`, `/api/share/${token}`];
  return [`/c/${token}`, `/api/c/${token}`];
}

export function shareOpenSummary(input: {
  count: number;
  lastOpenedAt: string | null;
  lastViewerEmail: string | null;
  formatWhen: (iso: string) => string;
}): string | null {
  if (input.count <= 0) return null;
  const times = input.count === 1 ? "time" : "times";
  if (!input.lastOpenedAt) return `Opened ${input.count} ${times}`;
  const who = input.lastViewerEmail?.trim() || "anonymous";
  return `Opened ${input.count} ${times} · last ${input.formatWhen(input.lastOpenedAt)} by ${who}`;
}
