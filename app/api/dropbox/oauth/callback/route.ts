import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { logAudit } from "@/lib/audit";
import { getFeatureFlag } from "@/lib/feature-flags";
import { safeReturnTo } from "@/lib/dropbox";
import {
  cookieOpts,
  DROPBOX_OAUTH_COOKIE,
  DROPBOX_SESSION_COOKIE,
  exchangeOauthCode,
  oauthRedirectUri,
  parseOauthState,
  signDropboxSession,
} from "@/lib/dropbox-server";
import { cookieHeaderValue } from "@/lib/link-access";

export const runtime = "nodejs";

function fail(request: Request, returnTo: string, message: string) {
  const dest = new URL(returnTo, request.url);
  dest.searchParams.set("error", message);
  return NextResponse.redirect(dest);
}

export async function GET(request: Request) {
  if (!(await getFeatureFlag("dropbox_import_enabled"))) {
    return NextResponse.json({ error: "Dropbox import is turned off." }, { status: 403 });
  }
  const auth = await requireCapability("upload");
  if (auth instanceof NextResponse) return auth;
  const url = new URL(request.url);
  const saved = parseOauthState(cookieHeaderValue(request, DROPBOX_OAUTH_COOKIE));
  const returnTo = safeReturnTo(saved?.r);
  const err = url.searchParams.get("error_description") || url.searchParams.get("error");
  if (err) return fail(request, returnTo, err);

  const code = url.searchParams.get("code")?.trim() ?? "";
  const state = url.searchParams.get("state")?.trim() ?? "";
  if (!code || !saved || saved.n !== state) {
    return fail(request, returnTo, "Dropbox authorization did not complete.");
  }

  try {
    const session = await exchangeOauthCode(code, oauthRedirectUri(request));
    logAudit({
      actorUserId: auth.id,
      actorEmail: auth.email,
      action: "user.dropbox_connect",
      entityType: "user",
      entityId: auth.id,
      summary: "Connected Dropbox",
    });
    const dest = new URL(returnTo, request.url);
    dest.searchParams.delete("error");
    const res = NextResponse.redirect(dest);
    res.cookies.set(DROPBOX_SESSION_COOKIE, signDropboxSession(session), cookieOpts(60 * 60 * 24 * 30));
    res.cookies.set(DROPBOX_OAUTH_COOKIE, "", { ...cookieOpts(0), maxAge: 0 });
    return res;
  } catch (e) {
    const message = e instanceof Error ? e.message : "Dropbox authorization failed.";
    return fail(request, returnTo, message);
  }
}
