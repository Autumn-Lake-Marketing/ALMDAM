import "server-only";
import { createHash } from "node:crypto";
import { cache } from "react";
import { NextResponse } from "next/server";
import { forbidden, redirect } from "next/navigation";
import { headers } from "next/headers";
import { db } from "./db";
import { logAudit } from "./audit";
import { isMissingRelation } from "./pg-errors";
import { createSupabaseServerClient } from "./supabase/server";
import { supabaseEnv } from "./supabase/env";
import {
  PATHNAME_HEADER,
  canDownload,
  decidePostSignIn,
  hasRole,
  isAppRole,
  jwtPayload,
  normalizeAuthEmail,
  parseBootstrapEmails,
  SET_PASSWORD_FIRST_MESSAGE,
  SET_PASSWORD_PATH,
  signedInWithPassword,
  type AppRole,
  type SignInSource,
} from "./auth-rules";
import { accessStampSource, can, effectiveCapabilities, type Capability } from "./access-grant-rules";
import { openReviewFileIds } from "./review-request-access";
import { collectionGrantStamp, reachesCollections, type CollectionGrant } from "./collection-access-rules";
import { loadCollectionGrants } from "./collection-access";
import { loadGuestFiles } from "./guest-shares";
import type { GuestFileGrant } from "./guest-share-rules";

/**
 * The signed-in person for permission checks. `capabilities` is what they can do right now: their
 * role's defaults plus the access grants an admin gave them, minus the ones taken away
 * (lib/access-grant-rules.ts). It is read from the database on every request, with the role.
 */
export type SessionUser = {
  /** Signed in from an emailed link: only SET_PASSWORD_PATH works (the staff layout shows just that page). */
  setPasswordOnly?: boolean;
  id: string;
  email: string;
  role: AppRole;
  capabilities: Capability[];
  /**
   * Files this person was asked to review, with the request still open (lib/review-requests.ts).
   * Each opens for them as for the Review queue; nothing else does. Read on every request.
   */
  reviewFiles: string[];
  /**
   * Collections an admin added this person to, directly or through their facility (Guests: directly
   * only), with the level (lib/collection-access-rules.ts). Read on every request; [] before the migration.
   */
  collectionGrants: CollectionGrant[];
  /**
   * Guests only: files they may see clean (and, with Full access, download), shared directly or
   * through a collection (lib/guest-share-rules.ts). Read on every request; [] for everyone else.
   */
  guestFiles: GuestFileGrant[];
  /** The name they go by (Review page fixes, item 11). Null until they set it, or before the migration. */
  displayName?: string | null;
};

type AppUserRow = {
  id: string;
  email: string;
  role: string;
  active: boolean;
  display_name?: string | null;
  grants?: { capability: string; effect: string }[] | null;
};

export type LoadedAuth = {
  user: { id: string; email: string } | null;
  /**
   * The session was signed in with a password (Supabase `amr`). A session from an emailed link
   * (reset, invite, signup) may only use SET_PASSWORD_PATH; requireRole sends it there.
   */
  passwordSession?: boolean;
  appUser: {
    id: string;
    email: string;
    role: AppRole;
    active: boolean;
    capabilities: Capability[];
    reviewFiles: string[];
    collectionGrants: CollectionGrant[];
    guestFiles: GuestFileGrant[];
    displayName: string | null;
  } | null;
};

function rowToAppUser(
  row: AppUserRow | undefined,
  reviewFiles: string[],
  collectionGrants: CollectionGrant[] = [],
  guestFiles: GuestFileGrant[] = [],
): LoadedAuth["appUser"] {
  if (!row || !isAppRole(row.role)) return null;
  const capabilities = effectiveCapabilities(row.role, row.grants ?? []);
  // Guests never review files. They can be added to a collection (directly, never through a
  // facility; the loader checks) and shared single files; nobody else has shared files.
  const guest = row.role === "guest";
  const files = guest ? [] : reviewFiles;
  const shared = guest ? guestFiles : [];
  const displayName = typeof row.display_name === "string" && row.display_name.trim() ? row.display_name.trim() : null;
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    active: row.active,
    capabilities,
    reviewFiles: files,
    collectionGrants,
    guestFiles: shared,
    displayName,
  };
}

/** Set when the access grant table is missing (migration not applied); retried after a minute. */
let grantsMissingAt = 0;

async function readAppUserRow(userId: string): Promise<AppUserRow | undefined> {
  if (Date.now() - grantsMissingAt > 60_000) {
    try {
      const { rows } = await db().query<AppUserRow>(
        `select u.id, u.email, u.role::text as role, u.active,
                to_jsonb(u)->>'display_name' as display_name,
                coalesce((select json_agg(json_build_object('capability', g.capability, 'effect', g.effect))
                            from asset_library.user_access_grants g
                           where g.user_id = u.id and g.effect <> 'default'), '[]'::json) as grants
           from asset_library.app_users u
          where u.id = $1`,
        [userId],
      );
      return rows[0];
    } catch (error) {
      if (!isMissingRelation(error)) throw error;
      grantsMissingAt = Date.now();
    }
  }
  const { rows } = await db().query<AppUserRow>(
    `select u.id, u.email, u.role::text as role, u.active, to_jsonb(u)->>'display_name' as display_name
       from asset_library.app_users u
      where u.id = $1`,
    [userId],
  );
  return rows[0];
}

const loadAuth = cache(async (): Promise<LoadedAuth> => {
  if (!supabaseEnv()) return { user: null, appUser: null };
  const supabase = await createSupabaseServerClient();
  // getUser(token) has Supabase verify exactly this access token; only then is its payload read
  // (how the session was signed in). No stored session: getUser() finds none either.
  const { data: stored } = await supabase.auth.getSession();
  const token = stored.session?.access_token ?? null;
  const { data, error } = token ? await supabase.auth.getUser(token) : await supabase.auth.getUser();
  const email = data.user?.email ? normalizeAuthEmail(data.user.email) : null;
  if (error || !data.user || !email) return { user: null, appUser: null };

  const [row, reviewFiles, collectionGrants, guestFiles] = await Promise.all([
    readAppUserRow(data.user.id),
    openReviewFileIds(data.user.id),
    loadCollectionGrants(data.user.id),
    loadGuestFiles(data.user.id),
  ]);
  return {
    user: { id: data.user.id, email },
    passwordSession: signedInWithPassword(jwtPayload(token)?.amr),
    appUser: rowToAppUser(row, reviewFiles, collectionGrants, guestFiles),
  };
});

async function requestPath(): Promise<string> {
  const h = await headers();
  const path = h.get(PATHNAME_HEADER) ?? "";
  return path.startsWith("/") ? path : "/";
}

function deny(status: 401 | 403, pathname: string, reason: "signed_out" | "deactivated" | "forbidden"): never | NextResponse {
  const isApi = pathname.startsWith("/api/");
  if (isApi) {
    const error =
      status === 401
        ? "Sign in required."
        : reason === "deactivated"
          ? "This account is deactivated."
          : "You do not have access to that.";
    return NextResponse.json({ error }, { status });
  }
  if (status === 401 || reason === "deactivated") {
    const next = encodeURIComponent(pathname);
    const error = reason === "deactivated" ? "&error=deactivated" : "";
    redirect(`/login?next=${next}${error}`);
  }
  forbidden();
}

/**
 * Active or inactive app_users row for the current Supabase user.
 * Uses auth.getUser(), same as requireRole. Missing row returns null.
 */
export async function readAppSession(): Promise<(SessionUser & { active: boolean }) | null> {
  const { appUser, passwordSession } = await loadAuth();
  // A session from an emailed link counts as signed out everywhere but the set-password page.
  if (!appUser || !passwordSession) return null;
  return {
    id: appUser.id,
    email: appUser.email,
    role: appUser.role,
    active: appUser.active,
    capabilities: appUser.capabilities,
    reviewFiles: appUser.reviewFiles,
    collectionGrants: appUser.collectionGrants,
    guestFiles: appUser.guestFiles,
    displayName: appUser.displayName,
  };
}

/**
 * A short, non-secret stamp of what decides this person's pages (role, active, capabilities). The
 * staff layout renders it and `GET /api/account/access` returns the current one, so an open tab
 * can tell that an admin changed the person's role or grants (M4, AccessWatcher).
 */
export function accessStamp(user: {
  role: AppRole;
  active?: boolean;
  capabilities: readonly Capability[];
  reviewFiles?: readonly string[];
  collectionGrants?: readonly CollectionGrant[];
  guestFiles?: readonly GuestFileGrant[];
}): string {
  // Being added to (or removed from) a collection changes the Collections tab and lists too, and a
  // Guest's shared files change which pictures are clean.
  const collections = collectionGrantStamp(user.collectionGrants);
  const source = `${accessStampSource({
    role: user.role,
    active: user.active ?? true,
    capabilities: user.capabilities,
    reviewFiles: user.reviewFiles,
    guestFiles: user.guestFiles,
  })}${collections ? `|c:${collections}` : ""}`;
  return createHash("sha256").update(source).digest("base64url").slice(0, 16);
}

/** 403 when a signed-in guest hits a download. Signed-out visitors are left to the route. */
export async function denyGuestDownload(): Promise<NextResponse | null> {
  const session = await readAppSession();
  if (session?.active && !canDownload(session.role)) {
    return NextResponse.json({ error: "Guests cannot download files." }, { status: 403 });
  }
  return null;
}

/**
 * Session user plus their app_users row, at or above `min`.
 * Signed out → 401. Inactive or too low → 403.
 * Route handlers under /api receive a NextResponse; pages redirect or render forbidden.
 */
export async function requireRole(
  min: AppRole,
  options: {
    /**
     * Only the set-password page, its action, and the staff layout (which then shows just that
     * page) pass this. Everything else refuses a session from an emailed link, whatever the path.
     */
    allowSetPasswordOnly?: boolean;
  } = {},
): Promise<SessionUser | NextResponse> {
  const pathname = await requestPath();
  const { user, appUser, passwordSession } = await loadAuth();
  if (!user || !appUser) {
    return deny(401, pathname, "signed_out");
  }
  if (!appUser.active) {
    return deny(403, pathname, "deactivated");
  }
  // Sign-in is email and password only: a session from an emailed link may only set a password.
  const setPasswordOnly = !passwordSession;
  if (setPasswordOnly && !options.allowSetPasswordOnly) {
    if (pathname.startsWith("/api/")) return NextResponse.json({ error: SET_PASSWORD_FIRST_MESSAGE }, { status: 403 });
    redirect(SET_PASSWORD_PATH);
  }
  if (!hasRole(appUser.role, min)) {
    return deny(403, pathname, "forbidden");
  }
  return {
    id: appUser.id,
    email: appUser.email,
    role: appUser.role,
    capabilities: appUser.capabilities,
    reviewFiles: appUser.reviewFiles,
    collectionGrants: appUser.collectionGrants,
    guestFiles: appUser.guestFiles,
    displayName: appUser.displayName,
    ...(setPasswordOnly ? { setPasswordOnly: true } : {}),
  };
}

/**
 * The set-password page and its action: any active signed-in person, including a session from an
 * emailed link (reset, invite, first time), which may do nothing else.
 */
export async function requireSetPasswordSession(): Promise<SessionUser | NextResponse> {
  return requireRole("guest", { allowSetPasswordOnly: true });
}

/**
 * Session user who can do `capability` right now (role default or an access grant, and not taken
 * away); several capabilities must all be there. `role`, when given, is also required (for pages
 * that need both). Same answers as requireRole: signed out → 401 (pages redirect to sign-in),
 * inactive or not allowed → 403.
 */
export async function requireCapability(
  capability: Capability | readonly Capability[],
  options: { role?: AppRole } = {},
): Promise<SessionUser | NextResponse> {
  const auth = await requireRole(options.role ?? "guest");
  if (auth instanceof NextResponse) return auth;
  const needed: readonly Capability[] = typeof capability === "string" ? [capability] : capability;
  if (!needed.every((item) => can(auth, item))) return deny(403, await requestPath(), "forbidden");
  return auth;
}

/**
 * Signed-in person with a way into Collections: View Collections, or being added to at least one
 * collection (lib/collection-access-rules.ts). Same answers as requireRole. Each collection is then
 * checked on its own (collectionRights), so this alone never opens one.
 */
export async function requireCollectionsAccess(): Promise<SessionUser | NextResponse> {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  if (!reachesCollections(auth)) return deny(403, await requestPath(), "forbidden");
  return auth;
}

export function bootstrapEmails(): string[] {
  return parseBootstrapEmails(process.env.BOOTSTRAP_ADMIN_EMAILS);
}

export async function listAllowedDomains(): Promise<string[]> {
  const { rows } = await db().query<{ domain: string }>(
    `select domain from asset_library.allowed_domains order by domain`,
  );
  return rows.map((row) => row.domain);
}

export async function listInviteEmails(): Promise<string[]> {
  const { rows } = await db().query<{ email: string }>(
    `select email from asset_library.user_invites order by email`,
  );
  return rows.map((row) => row.email);
}

export async function findAppUserByEmail(email: string): Promise<LoadedAuth["appUser"]> {
  const { rows } = await db().query<AppUserRow>(
    `select id, email, role::text as role, active
       from asset_library.app_users
      where email = $1`,
    [email],
  );
  return rowToAppUser(rows[0], []);
}

export async function findInviteRole(email: string): Promise<AppRole | null> {
  const { rows } = await db().query<{ role: string }>(
    `select role::text as role from asset_library.user_invites where email = $1`,
    [email],
  );
  const role = rows[0]?.role;
  return role && isAppRole(role) ? role : null;
}

export async function countActiveAdmins(): Promise<number> {
  const { rows } = await db().query<{ n: number }>(
    `select count(*)::int as n
       from asset_library.app_users
      where role = 'admin' and active`,
  );
  return rows[0]?.n ?? 0;
}

export async function upsertAppUser(input: { id: string; email: string; role: AppRole }): Promise<void> {
  await db().query(
    `insert into asset_library.app_users (id, email, role, active, last_sign_in_at)
     values ($1, $2, $3, true, now())
     on conflict (id) do update
       set email = excluded.email,
           role = excluded.role,
           last_sign_in_at = now()`,
    [input.id, input.email, input.role],
  );
}

export async function deleteInvite(email: string): Promise<void> {
  await db().query(`delete from asset_library.user_invites where email = $1`, [email]);
}

/**
 * One gate after a Supabase session exists: allow/invite/active, role, app_users upsert, invite delete.
 * Callers sign out when the result is not ok. Link, confirm, and password all use this.
 */
export async function completeSignIn(
  user: { id: string; email?: string | null },
  source: SignInSource,
): Promise<{ ok: true } | { ok: false; reason: "not_allowed" | "deactivated" }> {
  const email = user.email ? normalizeAuthEmail(user.email) : null;
  if (!user.id || !email) return { ok: false, reason: "not_allowed" };

  const [existing, inviteRole, domains] = await Promise.all([
    findAppUserByEmail(email),
    findInviteRole(email),
    listAllowedDomains(),
  ]);
  const decision = decidePostSignIn(
    source,
    email,
    existing,
    inviteRole ? { role: inviteRole } : null,
    bootstrapEmails(),
    domains,
  );
  if (!decision.ok) return decision;

  try {
    await upsertAppUser({ id: user.id, email, role: decision.role });
    await deleteInvite(email);
  } catch {
    return { ok: false, reason: "not_allowed" };
  }
  logAudit({
    actorUserId: user.id,
    actorEmail: email,
    action: "user.sign_in",
    entityType: "user",
    entityId: user.id,
    summary: "Signed in",
  });
  return { ok: true };
}

export async function requestOrigin(): Promise<string> {
  const h = await headers();
  const proto = h.get("x-forwarded-proto") ?? "https";
  const host = h.get("x-forwarded-host") ?? h.get("host");
  if (!host) return "http://localhost:3000";
  return `${proto}://${host}`;
}
