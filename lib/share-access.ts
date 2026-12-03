import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { NextResponse } from "next/server";
import { readAppSession } from "./auth";
import { galleryAccessLink, getOpenShareByToken, getSharePasswordHash } from "./collections";
import { db } from "./db";
import { getFeatureFlag, getFeatureFlags } from "./feature-flags";
import {
  getLibraryShareByToken,
  getLibrarySharePasswordHash,
  libraryAccessLink,
} from "./library-shares";
import { isLibraryShareOpen } from "./library-share";
import {
  accessCookieName,
  cookieHeaderValues,
  hashPassword,
  libraryShareCookieName,
  parseSharePasswordCookie,
  signSharePasswordCookie,
  verifyPassword,
} from "./link-access";
import { isMissingRelation, pgErrorCode } from "./pg-errors";
import {
  decideShareAccess,
  passwordCookieGrants,
  shareAttemptsLimited,
  shareCookiePaths,
  SHARE_FORBIDDEN_MESSAGE,
  SHARE_RATE_LIMIT_MESSAGE,
  SHARE_UNAVAILABLE_MESSAGE,
  SHARE_WRONG_PASSWORD,
  type AttemptLinkKind,
  type ShareAccessCookie,
  type ShareAccessDecision,
  type ShareAccessLink,
  type ShareLinkKind,
} from "./share-access-rules";

const DUMMY_PASSWORD = "share-access-timing-placeholder";

export function generateSharePassword(): string {
  return randomBytes(12).toString("base64url");
}

export function hashShareIp(ip: string): string | null {
  const secret = process.env.DATABASE_URL;
  if (!secret || !ip) return null;
  return createHash("sha256").update(ip).update(secret).digest("hex");
}

export function clientAddress(headers: { get(name: string): string | null }): string {
  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 128);
  }
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real.slice(0, 128);
  return "unknown";
}

export function sharePasswordCookieName(kind: ShareLinkKind, token: string): string {
  return kind === "library" ? libraryShareCookieName(token) : accessCookieName(token);
}

export function readSharePasswordCookies(header: string | null, kind: ShareLinkKind, token: string): ShareAccessCookie[] {
  const name = sharePasswordCookieName(kind, token);
  const cookies: ShareAccessCookie[] = [];
  for (const value of cookieHeaderValues(header, name)) {
    const parsed = parseSharePasswordCookie(value);
    if (!parsed) continue;
    cookies.push({
      token: parsed.token,
      linkId: parsed.linkId,
      passwordVersion: parsed.passwordVersion,
    });
  }
  return cookies;
}

export async function resolveShareAccess(input: {
  kind: ShareLinkKind;
  link: ShareAccessLink;
  cookieHeader: string | null;
}): Promise<ShareAccessDecision> {
  const [flags, session] = await Promise.all([getFeatureFlags(), readAppSession()]);
  const cookies = readSharePasswordCookies(input.cookieHeader, input.kind, input.link.token);
  const cookie = cookies.find((item) => passwordCookieGrants(input.link, item)) ?? null;
  return decideShareAccess({
    link: input.link,
    flags: {
      shareLinksEnabled: flags.share_links_enabled,
      passwordEnabled: flags.share_link_password_enabled,
      loginEnabled: flags.share_link_login_enabled,
    },
    session: session
      ? { email: session.email, role: session.role, active: session.active }
      : null,
    cookie,
    now: Date.now(),
  });
}

function appendSharePasswordCookies(response: NextResponse, kind: ShareLinkKind, token: string, value: string) {
  const name = sharePasswordCookieName(kind, token);
  const secure = process.env.NODE_ENV === "production" ? "; Secure" : "";
  for (const path of shareCookiePaths(kind, token)) {
    response.headers.append(
      "Set-Cookie",
      `${name}=${encodeURIComponent(value)}; Path=${path}; HttpOnly; SameSite=Lax${secure}`,
    );
  }
}

type RecentFailures = { ip: number[]; link: number[] };

/** Failures on this link in the last hour: every IP (for the per-link cap) and this IP (per-IP cap). */
async function recentFailures(kind: AttemptLinkKind, linkId: string, ipHash: string): Promise<RecentFailures | "missing"> {
  try {
    const { rows } = await db().query<{ attempted_at: Date; same_ip: boolean }>(
      `select attempted_at, (ip_hash = $3) as same_ip
         from asset_library.share_link_access_attempts
        where link_kind = $1
          and link_id = $2::uuid
          and ok = false
          and attempted_at > now() - interval '1 hour'`,
      [kind, linkId, ipHash],
    );
    const out: RecentFailures = { ip: [], link: [] };
    for (const row of rows) {
      const at = new Date(row.attempted_at).getTime();
      out.link.push(at);
      if (row.same_ip) out.ip.push(at);
    }
    return out;
  } catch (error) {
    if (isMissingRelation(error)) return "missing";
    throw error;
  }
}

async function recordAttempt(kind: AttemptLinkKind, linkId: string, ipHash: string, ok: boolean): Promise<void> {
  try {
    await db().query(
      `insert into asset_library.share_link_access_attempts (link_kind, link_id, ip_hash, ok)
       values ($1, $2::uuid, $3, $4)`,
      [kind, linkId, ipHash, ok],
    );
  } catch (error) {
    if (isMissingRelation(error)) return;
    // Upload and request kinds need 20261011150000_link_password_attempts.sql to
    // widen the link_kind check. Until then the password still works, unlimited.
    if (pgErrorCode(error) === "23514" && (kind === "upload" || kind === "request")) return;
    throw error;
  }
}

export type PasswordAttemptGate =
  | { ok: true; ipHash: string }
  | { ok: false; status: 429 | 503; error: string };

/**
 * Shared password attempt limiter for /s, /c, /u, and /r links. Call before
 * checking the password, then `recordPasswordAttempt` with the result.
 */
export async function checkPasswordAttempts(
  kind: AttemptLinkKind,
  linkId: string,
  ip: string,
): Promise<PasswordAttemptGate> {
  const ipHash = hashShareIp(ip);
  if (!ipHash) return { ok: false, status: 503, error: SHARE_UNAVAILABLE_MESSAGE };
  const failures = await recentFailures(kind, linkId, ipHash);
  if (failures === "missing") return { ok: false, status: 503, error: SHARE_UNAVAILABLE_MESSAGE };
  if (shareAttemptsLimited(failures.ip, Date.now(), failures.link)) {
    return { ok: false, status: 429, error: SHARE_RATE_LIMIT_MESSAGE };
  }
  return { ok: true, ipHash };
}

export async function recordPasswordAttempt(
  kind: AttemptLinkKind,
  linkId: string,
  ipHash: string,
  ok: boolean,
): Promise<void> {
  await recordAttempt(kind, linkId, ipHash, ok);
}

export async function unlockSharePassword(input: {
  kind: ShareLinkKind;
  token: string;
  password: string;
  link: ShareAccessLink;
  passwordHash: string | null;
  ip: string;
}): Promise<NextResponse> {
  const decision = await resolveShareAccess({
    kind: input.kind,
    link: input.link,
    cookieHeader: null,
  });
  if (decision === "unavailable") {
    const flags = await getFeatureFlags();
    const message = flags.share_links_enabled ? SHARE_UNAVAILABLE_MESSAGE : "This link is unavailable.";
    return NextResponse.json({ error: message }, { status: 403 });
  }
  if (input.link.gate !== "password") {
    return NextResponse.json({ error: "This link does not use a password." }, { status: 400 });
  }

  const gate = await checkPasswordAttempts(input.kind, input.link.id, input.ip);
  if (!gate.ok) {
    return NextResponse.json({ error: gate.error }, { status: gate.status });
  }
  const ipHash = gate.ipHash;

  const stored = input.passwordHash ?? hashPassword(DUMMY_PASSWORD);
  const matches = verifyPassword(input.password, stored) && Boolean(input.passwordHash);
  await recordAttempt(input.kind, input.link.id, ipHash, matches);
  if (!matches) {
    return NextResponse.json({ error: SHARE_WRONG_PASSWORD }, { status: 403 });
  }

  const response = NextResponse.json({ ok: true });
  appendSharePasswordCookies(
    response,
    input.kind,
    input.token,
    signSharePasswordCookie({
      token: input.token,
      linkId: input.link.id,
      passwordVersion: input.link.passwordVersion,
    }),
  );
  return response;
}

export function shareAccessDenied(decision: ShareAccessDecision): NextResponse | null {
  if (decision === "allow") return null;
  if (decision === "unavailable") {
    return NextResponse.json({ error: SHARE_UNAVAILABLE_MESSAGE }, { status: 403 });
  }
  if (decision === "need_login") {
    return NextResponse.json({ error: "Sign in required." }, { status: 401 });
  }
  if (decision === "forbidden_user") {
    return NextResponse.json({ error: SHARE_FORBIDDEN_MESSAGE }, { status: 403 });
  }
  return NextResponse.json({ error: "This link requires a password." }, { status: 403 });
}

/** Public password check for /api/s/access and /api/c/access. */
export async function postSharePassword(request: Request, kind: ShareLinkKind): Promise<NextResponse> {
  if (!(await getFeatureFlag("share_links_enabled"))) {
    return NextResponse.json({ error: "This link is unavailable." }, { status: 403 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const token = typeof (body as { token?: unknown }).token === "string" ? (body as { token: string }).token.trim() : "";
  if (!token) return NextResponse.json({ error: "Token is required." }, { status: 400 });
  const password = typeof (body as { password?: unknown }).password === "string" ? (body as { password: string }).password : "";
  if (!password) return NextResponse.json({ error: "Password is required." }, { status: 400 });

  if (kind === "library") {
    const link = await getLibraryShareByToken(token);
    if (!link || !isLibraryShareOpen(link)) return NextResponse.json({ error: "Not found" }, { status: 404 });
    return unlockSharePassword({
      kind,
      token: link.token,
      password,
      link: libraryAccessLink(link),
      passwordHash: await getLibrarySharePasswordHash(link.id),
      ip: clientAddress(request.headers),
    });
  }

  const link = await getOpenShareByToken(token);
  if (!link) {
    return NextResponse.json(
      { error: "This link no longer works. Please reach out to the person who sent it for a new one." },
      { status: 410 },
    );
  }
  return unlockSharePassword({
    kind,
    token: link.token,
    password,
    link: galleryAccessLink(link),
    passwordHash: await getSharePasswordHash(link.id),
    ip: clientAddress(request.headers),
  });
}
