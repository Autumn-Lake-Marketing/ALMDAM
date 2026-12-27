/** Pure sign-in and role rules. No database, cookies, or network. */

import { sanitizeNextPath } from "./safe-next";
import { SITE_ORIGIN } from "./site-origin";

export const APP_ROLES = ["guest", "viewer", "contributor", "approver", "admin"] as const;
export type AppRole = (typeof APP_ROLES)[number];

const RANK: Record<AppRole, number> = {
  guest: 0,
  viewer: 1,
  contributor: 2,
  approver: 3,
  admin: 4,
};

export const LAST_ADMIN_ERROR = "The last active admin cannot be demoted or deactivated.";
export const NOT_ALLOWED_MESSAGE = "That email is not allowed to sign in.";
export const DEACTIVATED_MESSAGE = "This account is deactivated. Ask an admin to turn it back on.";
export const LINK_EXPIRED_MESSAGE = "That link has expired or was already used. Request a new one.";
export const INVALID_LOGIN_MESSAGE = "Wrong email or password.";
export const RESET_SENT_MESSAGE = "If that email can sign in, we sent a link to set your password.";
/** An old emailed sign-in link (magic link) was opened. Sign-in is email and password only. */
export const SIGN_IN_LINKS_OFF_MESSAGE =
  "Sign-in links are no longer used. Sign in with your email and password. No password yet? Choose “First time here? Set a password”.";
export const PASSWORD_MIN_LENGTH = 10;

/**
 * Where a session was established. The allow/active/role decision is the same for each.
 * `confirm` is an emailed set-password, invite, signup, or email-change link (`/auth/confirm`);
 * `password` is the sign-in form. There is no emailed sign-in link (magic link) any more.
 */
export const SIGN_IN_SOURCES = ["confirm", "password"] as const;
export type SignInSource = (typeof SIGN_IN_SOURCES)[number];

/** Request header set by proxy.ts so server code knows the path. */
export const PATHNAME_HEADER = "x-pathname";

export function isAppRole(value: string): value is AppRole {
  return (APP_ROLES as readonly string[]).includes(value);
}

/** True when `userRole` includes everything `min` can do. */
export function hasRole(userRole: AppRole, min: AppRole): boolean {
  return RANK[userRole] >= RANK[min];
}

/** Guest is view-only. Every other role can download. */
export function canDownload(role: AppRole): boolean {
  return hasRole(role, "viewer");
}

/**
 * Roles an admin may assign. Guest stays hidden for new assignments when the
 * toggle is off. A person who is already a guest can stay a guest.
 */
export function rolesForAssignment(input: { guestEnabled: boolean; current?: AppRole | null }): AppRole[] {
  return APP_ROLES.filter((role) => role !== "guest" || input.guestEnabled || input.current === "guest");
}

/** Help under Pre-approve email. Domains come from settings, not a fixed list. */
export function preapproveHelp(domains: readonly string[]): string {
  const labels = domains
    .map((domain) => domain.trim().replace(/^@/, ""))
    .filter(Boolean)
    .map((domain) => `@${domain}`);
  let who = "Anyone on an allowed domain";
  if (labels.length === 1) who = `Anyone ${labels[0]}`;
  else if (labels.length === 2) who = `Anyone ${labels[0]} or ${labels[1]}`;
  else if (labels.length > 2) {
    who = `Anyone ${labels.slice(0, -1).join(", ")}, or ${labels[labels.length - 1]}`;
  }
  return `Lets this email sign in and sets their starting role. No email is sent — tell them to open ${new URL(SITE_ORIGIN).host} and choose “First time here? Set a password”. ${who} can already sign in as a Viewer.`;
}

export function normalizeAuthEmail(value: string): string | null {
  const email = value.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
  if (email.indexOf("@") !== email.lastIndexOf("@")) return null;
  return email;
}

/** Exact domain after @, lowercased. Subdomains are a different domain. */
export function emailDomain(email: string): string | null {
  const normalized = normalizeAuthEmail(email);
  if (!normalized) return null;
  const domain = normalized.slice(normalized.indexOf("@") + 1);
  return domain || null;
}

/**
 * Allowed when the email is on the invite list, or its domain is listed exactly.
 * `user@mail.example.com` does not match domain `example.com`.
 */
export function isEmailAllowed(email: string, domains: readonly string[], invites: readonly string[]): boolean {
  const normalized = normalizeAuthEmail(email);
  if (!normalized) return false;
  const domain = emailDomain(normalized);
  if (invites.some((invite) => normalizeAuthEmail(invite) === normalized)) return true;
  if (!domain) return false;
  return domains.some((item) => item.trim().toLowerCase() === domain);
}

export function parseBootstrapEmails(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(",")) {
    const email = normalizeAuthEmail(part);
    if (email && !out.includes(email)) out.push(email);
  }
  return out;
}

export function isBootstrapEmail(email: string, bootstrapList: readonly string[]): boolean {
  const normalized = normalizeAuthEmail(email);
  if (!normalized) return false;
  return bootstrapList.some((item) => normalizeAuthEmail(item) === normalized);
}

export type ExistingAppUser = { role: AppRole; active: boolean };
export type SignInInvite = { role: AppRole };

/**
 * Role to store after a sign-in (password, or an emailed set-password link).
 * Bootstrap wins, then an existing user's role, then an invite, then an allowed domain (viewer).
 * A deactivated row is rejected even when the email is on the bootstrap list.
 */
export function resolveRoleOnSignIn(
  email: string,
  existingUser: ExistingAppUser | null,
  invite: SignInInvite | null,
  bootstrapList: readonly string[],
  domains: readonly string[],
): { ok: true; role: AppRole } | { ok: false; reason: "deactivated" | "not_allowed" } {
  if (existingUser && !existingUser.active) return { ok: false, reason: "deactivated" };
  if (isBootstrapEmail(email, bootstrapList)) return { ok: true, role: "admin" };
  if (existingUser) return { ok: true, role: existingUser.role };
  if (invite) return { ok: true, role: invite.role };
  if (isEmailAllowed(email, domains, [])) return { ok: true, role: "viewer" };
  return { ok: false, reason: "not_allowed" };
}

/**
 * Shared post-sign-in decision for token_hash confirm links and password sign-in.
 * Bootstrap, invite, allowed domain, and deactivated rows are judged the same way on every path.
 */
export function decidePostSignIn(
  source: SignInSource,
  email: string,
  existingUser: ExistingAppUser | null,
  invite: SignInInvite | null,
  bootstrapList: readonly string[],
  domains: readonly string[],
): { ok: true; role: AppRole } | { ok: false; reason: "deactivated" | "not_allowed" } {
  if (!SIGN_IN_SOURCES.includes(source)) return { ok: false, reason: "not_allowed" };
  return resolveRoleOnSignIn(email, existingUser, invite, bootstrapList, domains);
}

const LINK_EXPIRED_CODES = new Set([
  "otp_expired",
  "bad_code_verifier",
  "flow_state_not_found",
  "flow_state_expired",
  "invalid_token_hash",
  "used_token_hash",
  "token_hash_invalid",
  "otp_disabled",
]);

/**
 * Login error code for a failed link exchange.
 * Expired, invalid, or already-used token hashes, and PKCE verifier misses, become `link_expired`.
 * A domain or invite refusal stays `not_allowed`.
 */
export function mapAuthError(
  code: string | null | undefined,
): "link_expired" | "not_allowed" | "deactivated" {
  const normalized = (code ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (normalized === "not_allowed") return "not_allowed";
  if (normalized === "deactivated") return "deactivated";
  if (LINK_EXPIRED_CODES.has(normalized)) return "link_expired";
  if (
    normalized.includes("otp") ||
    normalized.includes("token") ||
    normalized.includes("verifier") ||
    normalized.includes("flow_state") ||
    normalized.includes("expired") ||
    normalized.includes("invalid") ||
    normalized.includes("already_used")
  ) {
    return "link_expired";
  }
  return "link_expired";
}

/**
 * Emailed link types `/auth/confirm` still accepts. The magic-link sign-in type (`email`, and the
 * older `magiclink`) is gone: sign-in is email and password only.
 */
export const CONFIRM_LINK_TYPES = ["signup", "recovery", "invite", "email_change"] as const;
export type ConfirmLinkType = (typeof CONFIRM_LINK_TYPES)[number];

/** Magic-link sign-in types Supabase can put on a link. Refused with SIGN_IN_LINKS_OFF_MESSAGE. */
export const SIGN_IN_LINK_TYPES = ["email", "magiclink"] as const;

export function confirmLinkType(value: string | null | undefined): ConfirmLinkType | null {
  if (!value) return null;
  return (CONFIRM_LINK_TYPES as readonly string[]).includes(value) ? (value as ConfirmLinkType) : null;
}

export function isSignInLinkType(value: string | null | undefined): boolean {
  return Boolean(value) && (SIGN_IN_LINK_TYPES as readonly string[]).includes(value as string);
}

/**
 * Where a verified confirm link goes. A reset, invite, or signup link always lands on setting a
 * password (never straight into the Library); an email change goes to the sanitized `next`.
 */
export function confirmLinkDestination(type: ConfirmLinkType, next: string): string {
  if (type === "email_change") return safeNextPath(next);
  return "/account/password";
}

/**
 * The only page a session from an emailed link may use (reset, invite, signup, or a magic link
 * someone requested straight from Supabase and relabeled: Supabase checks `recovery` and
 * `magiclink` against the same token). Saving there signs the person out, so the app itself is
 * only ever used after a password sign-in.
 */
export const SET_PASSWORD_PATH = "/account/password";
export const SET_PASSWORD_FIRST_MESSAGE = "Set a password to continue.";

/** The payload of a JWT that was already verified by Supabase (getUser). Null when unreadable. */
export function jwtPayload(token: string | null | undefined): Record<string, unknown> | null {
  const part = typeof token === "string" ? token.split(".")[1] : undefined;
  if (!part) return null;
  try {
    const json = JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8")) as unknown;
    return json && typeof json === "object" && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * True when the session was signed in with a password: Supabase's `amr` claim (objects with a
 * `method`, or plain strings) names `password`. Every emailed link (otp, magiclink, recovery,
 * invite, signup) is something else, and so is a missing or unreadable claim.
 */
export function signedInWithPassword(amr: unknown): boolean {
  if (!Array.isArray(amr)) return false;
  return amr.some((entry) =>
    typeof entry === "string" ? entry === "password" : Boolean(entry) && typeof entry === "object" && (entry as { method?: unknown }).method === "password",
  );
}

/** Audit action written (always) for each First time here attempt that may make an account; also the count. */
export const ACCOUNT_SETUP_ACTION = "user.account_setup";
export const ACCOUNT_SETUP_PER_IP_HOUR = 5;
export const ACCOUNT_SETUP_TOTAL_HOUR = 30;

/** True when another first-time account would pass the hourly limit (per address, or in all). */
export function accountSetupLimited(counts: { ip: number; total: number }): boolean {
  return counts.ip >= ACCOUNT_SETUP_PER_IP_HOUR || counts.total >= ACCOUNT_SETUP_TOTAL_HOUR;
}

/** New password for a signed-in user. At least 10 characters, and the two fields must match. */
export function validatePassword(
  password: string,
  confirm: string,
): { ok: true } | { ok: false; reason: "too_short" | "mismatch" } {
  if (password.length < PASSWORD_MIN_LENGTH) return { ok: false, reason: "too_short" };
  if (password !== confirm) return { ok: false, reason: "mismatch" };
  return { ok: true };
}

/**
 * Whether this email may sign in with a password or be sent a set-password email (the same
 * allow / invite / active check as after sign-in). Does not say if an account already exists.
 */
export function canUsePasswordSignIn(
  email: string,
  existingUser: { active: boolean } | null,
  domains: readonly string[],
  invites: readonly string[],
  bootstrapList: readonly string[],
): { ok: true } | { ok: false; reason: "deactivated" | "not_allowed" } {
  if (!normalizeAuthEmail(email)) return { ok: false, reason: "not_allowed" };
  if (existingUser && !existingUser.active) return { ok: false, reason: "deactivated" };
  if (isBootstrapEmail(email, bootstrapList)) return { ok: true };
  if (existingUser?.active) return { ok: true };
  if (isEmailAllowed(email, domains, invites)) return { ok: true };
  return { ok: false, reason: "not_allowed" };
}

/** True when this change would remove the only active admin. */
export function lastAdminChangeBlocked(input: {
  target: { role: AppRole; active: boolean };
  next: { role: AppRole; active: boolean };
  activeAdminCount: number;
}): boolean {
  const isLastActiveAdmin =
    input.target.role === "admin" && input.target.active && input.activeAdminCount <= 1;
  const staysActiveAdmin = input.next.role === "admin" && input.next.active;
  return isLastActiveAdmin && !staysActiveAdmin;
}

/** Staff actor string: optional display name, always including the signed-in email. */
export function actorLabel(displayName: string | null | undefined, email: string): string {
  const actor = normalizeAuthEmail(email) ?? email.trim().toLowerCase();
  const name = (displayName ?? "").trim();
  if (!name || name.toLowerCase() === actor || name.toLowerCase() === "dropbox") return actor;
  return `${name} <${actor}>`;
}

export function normalizeDomain(value: string): string | null {
  let domain = value.trim().toLowerCase();
  if (domain.startsWith("@")) domain = domain.slice(1);
  if (!domain || domain.length > 253) return null;
  if (!/^[a-z0-9.-]+$/.test(domain)) return null;
  if (domain.startsWith(".") || domain.endsWith(".") || domain.includes("..")) return null;
  if (!domain.includes(".")) return null;
  return domain;
}

/**
 * Relative in-app path only, or `/`. Same check as `sanitizeNextPath` in
 * `lib/safe-next.ts` (control characters, backslashes, `//`, and other origins
 * are rejected).
 */
export function safeNextPath(value: string | null | undefined): string {
  return sanitizeNextPath(value) ?? "/";
}

const PUBLIC_EXACT = new Set([
  "/login",
  "/auth/callback",
  "/auth/confirm",
  "/api/links/access",
  "/api/c/access",
  "/api/s/access",
  "/api/upload",
  "/api/upload/sign",
  "/api/upload/duplicates",
  "/api/upload/multipart",
  "/api/cron/photo-releases",
  "/api/cron/asset-expiry",
  "/api/cron/ai-backfill",
  "/api/cron/dropbox-r2-jobs",
  "/api/cron/rejected-cleanup",
  "/api/dropbox/r2-jobs/run",
  "/api/admin/media-warm/run",
  "/api/video-previews/worker",
  "/api/mcp",
  "/api/mcp/oauth/register",
  "/api/mcp/oauth/token",
  "/api/mcp/oauth/revoke",
]);

/**
 * Paths that stay reachable with no session.
 * Upload and version routes are listed because public drop links call them;
 * those handlers still require a staff role when no upload-link token is present.
 * `/s/*` and `GET /api/share/[token]/download` are public library shares; the
 * handlers check the token. `GET /api/c/[token]/files` is a gallery link's next batch of files
 * (same checks as `/c/[token]` and its ZIP). `/e/*` is the embed proxy (optional `.jpg`,
 * `.png`, or `.webp` suffix). `/r/*` is a public request form and status page.
 * `/api/r/*` submits a request or unlocks a request-link password.
 * `/api/upload/multipart` signs, lists, completes, and aborts R2 parts for the same callers
 * (staff contributor, or an upload-link token with its access cookie).
 * The cron routes, the Dropbox → R2 job runner (`/api/dropbox/r2-jobs/run`, which chains to
 * itself) and the engine warm-up lanes (`/api/admin/media-warm/run`) have no session; they require
 * `Authorization: Bearer $CRON_SECRET` (or the database relay's token). The video worker's route
 * (`/api/video-previews/worker`) has no session either; it requires
 * `Authorization: Bearer $VIDEO_WORKER_SECRET`. The Marketing Portal read API (`/api/portal/v1`
 * and below) has no session either; every route requires
 * `Authorization: Bearer $MARKETING_PORTAL_READ_TOKEN` before it reads anything (lib/portal-api.ts).
 * The AI connector: `/api/mcp` takes an AI app's bearer token (checked on every call), the OAuth
 * register, token, and revoke endpoints are called by AI apps server to server, `/.well-known/*`
 * is OAuth discovery, `/api/mcp/download/*` is a signed 10-minute download link that re-checks
 * the person when opened, and `/api/mcp/preview/*` is a signed 5-minute preview picture that
 * re-checks the switch, the person, and the picture rule on every fetch. `/connect` (the consent
 * screen) is not public: people sign in first.
 */
export function isPublicPath(pathname: string): boolean {
  if (PUBLIC_EXACT.has(pathname)) return true;
  if (pathname === "/u" || pathname.startsWith("/u/")) return true;
  if (pathname === "/c" || pathname.startsWith("/c/")) return true;
  if (pathname === "/s" || pathname.startsWith("/s/")) return true;
  if (pathname === "/e" || pathname.startsWith("/e/")) return true;
  if (pathname === "/r" || pathname.startsWith("/r/")) return true;
  if (pathname === "/api/r" || pathname.startsWith("/api/r/")) return true;
  if (/^\/api\/c\/[^/]+\/zip$/.test(pathname)) return true;
  if (/^\/api\/c\/[^/]+\/files$/.test(pathname)) return true;
  if (/^\/api\/share\/[^/]+\/download$/.test(pathname)) return true;
  if (/^\/api\/assets\/[^/]+\/versions$/.test(pathname)) return true;
  if (/^\/api\/mcp\/download\/[^/]+$/.test(pathname)) return true;
  if (/^\/api\/mcp\/preview\/[^/]+$/.test(pathname)) return true;
  // Image engine links are signed and checked by the route (public share pages use them too).
  if (/^\/api\/media\/[^/]+$/.test(pathname)) return true;
  // The Marketing Portal's read API: no session, a service token on every request.
  if (pathname === "/api/portal/v1" || pathname.startsWith("/api/portal/v1/")) return true;
  if (pathname.startsWith("/.well-known/")) return true;
  return false;
}
