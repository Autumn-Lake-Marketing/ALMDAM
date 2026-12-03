import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { getFeatureFlag } from "@/lib/feature-flags";
import {
  chooserConfigured,
  cookieOpts,
  DROPBOX_SESSION_COOKIE,
  oauthConfigured,
  resolveAccessToken,
} from "@/lib/dropbox-server";

export const runtime = "nodejs";

export async function GET(request: Request) {
  if (!(await getFeatureFlag("dropbox_import_enabled"))) {
    return NextResponse.json({ error: "Dropbox import is turned off." }, { status: 403 });
  }
  const auth = await requireCapability("upload");
  if (auth instanceof NextResponse) return auth;
  const { token, setCookie } = await resolveAccessToken(request);
  const res = NextResponse.json({
    connected: Boolean(token),
    oauth: oauthConfigured(),
    chooser: chooserConfigured(),
  });
  if (setCookie) {
    res.cookies.set(DROPBOX_SESSION_COOKIE, setCookie, cookieOpts(60 * 60 * 24 * 30));
  }
  return res;
}
