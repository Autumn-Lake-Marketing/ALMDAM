import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { getFeatureFlag } from "@/lib/feature-flags";
import { safeReturnTo } from "@/lib/dropbox";
import {
  authorizeUrl,
  cookieOpts,
  DROPBOX_OAUTH_COOKIE,
  dropboxAppKey,
  dropboxAppSecret,
  newOauthNonce,
  oauthRedirectUri,
  signOauthState,
} from "@/lib/dropbox-server";

export const runtime = "nodejs";

export async function GET(request: Request) {
  if (!(await getFeatureFlag("dropbox_import_enabled"))) {
    return NextResponse.json({ error: "Dropbox import is turned off." }, { status: 403 });
  }
  const auth = await requireCapability("upload");
  if (auth instanceof NextResponse) return auth;
  if (!dropboxAppKey() || !dropboxAppSecret()) {
    const wantsJson = (request.headers.get("accept") ?? "").includes("application/json");
    const message = "Dropbox OAuth is not configured. Set NEXT_PUBLIC_DROPBOX_APP_KEY and DROPBOX_APP_SECRET.";
    if (wantsJson) return NextResponse.json({ error: message }, { status: 501 });
    return NextResponse.redirect(new URL("/upload?error=" + encodeURIComponent(message), request.url));
  }
  const url = new URL(request.url);
  const returnTo = safeReturnTo(url.searchParams.get("return_to") ?? url.searchParams.get("returnTo"));
  const dropboxTeamRole = url.searchParams.get("require_role")?.trim() ?? "";
  const nonce = newOauthNonce();
  const redirectUri = oauthRedirectUri(request);
  const location = authorizeUrl({
    redirectUri,
    state: nonce,
    requireRole: dropboxTeamRole || null,
  });
  const res = NextResponse.redirect(location);
  res.cookies.set(DROPBOX_OAUTH_COOKIE, signOauthState(nonce, returnTo), cookieOpts(10 * 60));
  return res;
}
