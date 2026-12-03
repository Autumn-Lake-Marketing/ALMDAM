import { NextResponse } from "next/server";
import { REQUEST_LINK_GONE, REQUEST_LINKS_OFF, REQUESTS_OFF } from "@/lib/asset-request-rules";
import { getRequestLinkByToken, getRequestLinkPasswordHash, requestLinkIsOpen } from "@/lib/asset-requests";
import { assetRequestsEnabled, getFeatureFlags, publicRequestLinksEnabled } from "@/lib/feature-flags";
import {
  ACCESS_DENIED,
  accessCookieName,
  accessCookieOptions,
  hashPassword,
  signAccessCookie,
  verifyPassword,
} from "@/lib/link-access";
import { isMissingRelation } from "@/lib/pg-errors";
import { checkPasswordAttempts, clientAddress, recordPasswordAttempt } from "@/lib/share-access";

export const runtime = "nodejs";

const NO_STORE = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };
const DUMMY_PASSWORD = "request-link-timing-placeholder";
let dummyHash: string | null = null;

export async function POST(request: Request, context: { params: Promise<{ token: string }> }) {
  const flags = await getFeatureFlags();
  if (!assetRequestsEnabled(flags)) {
    return NextResponse.json({ error: REQUESTS_OFF }, { status: 403, headers: NO_STORE });
  }
  if (!publicRequestLinksEnabled(flags)) {
    return NextResponse.json({ error: REQUEST_LINKS_OFF }, { status: 403, headers: NO_STORE });
  }
  const { token } = await context.params;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400, headers: NO_STORE });
  }
  const password = typeof (body as { password?: unknown }).password === "string" ? (body as { password: string }).password : "";
  try {
    const link = await getRequestLinkByToken(token);
    if (!link || !requestLinkIsOpen(link)) {
      return NextResponse.json({ error: REQUEST_LINK_GONE }, { status: 410, headers: NO_STORE });
    }
    if (link.access_mode === "open") return NextResponse.json({ ok: true }, { headers: NO_STORE });
    if (!password) return NextResponse.json({ error: "Password is required." }, { status: 400, headers: NO_STORE });
    const gate = await checkPasswordAttempts("request", link.id, clientAddress(request.headers));
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status, headers: NO_STORE });
    const hash = await getRequestLinkPasswordHash(link.id);
    dummyHash ??= hashPassword(DUMMY_PASSWORD);
    const matches = verifyPassword(password, hash ?? dummyHash) && Boolean(hash);
    await recordPasswordAttempt("request", link.id, gate.ipHash, matches);
    if (!matches) {
      return NextResponse.json({ error: ACCESS_DENIED }, { status: 403, headers: NO_STORE });
    }
    const res = NextResponse.json({ ok: true }, { headers: NO_STORE });
    res.cookies.set(
      accessCookieName(link.token),
      signAccessCookie({
        token: link.token,
        mode: "password",
        email: null,
        passwordVersion: link.password_version,
      }),
      accessCookieOptions(),
    );
    return res;
  } catch (error) {
    if (isMissingRelation(error)) {
      return NextResponse.json({ error: REQUESTS_OFF }, { status: 503, headers: NO_STORE });
    }
    throw error;
  }
}
