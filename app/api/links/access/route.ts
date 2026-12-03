import { NextResponse } from "next/server";
import { getFeatureFlag } from "@/lib/feature-flags";
import {
  ACCESS_DENIED,
  accessCookieName,
  accessCookieOptions,
  hashPassword,
  isEmailAllowed,
  isValidEmail,
  normalizeEmail,
  signAccessCookie,
  verifyPassword,
} from "@/lib/link-access";
import { checkPasswordAttempts, clientAddress, recordPasswordAttempt } from "@/lib/share-access";
import {
  getUploadLinkByToken,
  getUploadLinkPasswordHash,
  isLinkOpen,
  LINK_GONE_MESSAGE,
} from "@/lib/upload-links";

export const runtime = "nodejs";

const DUMMY_PASSWORD = "upload-link-timing-placeholder";
let dummyHash: string | null = null;

export async function POST(request: Request) {
  if (!(await getFeatureFlag("public_upload_links_enabled"))) {
    return NextResponse.json({ error: "Uploads are turned off." }, { status: 403 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const token =
    typeof (body as { token?: unknown }).token === "string"
      ? (body as { token: string }).token.trim()
      : "";
  if (!token) return NextResponse.json({ error: "Token is required." }, { status: 400 });

  const link = await getUploadLinkByToken(token);
  if (!link || !isLinkOpen(link)) {
    return NextResponse.json({ error: LINK_GONE_MESSAGE }, { status: 410 });
  }

  if (link.access_mode === "open") {
    return NextResponse.json({ ok: true });
  }

  if (link.access_mode === "password") {
    const password =
      typeof (body as { password?: unknown }).password === "string"
        ? (body as { password: string }).password
        : "";
    if (!password) {
      return NextResponse.json({ error: "Password is required." }, { status: 400 });
    }
    const gate = await checkPasswordAttempts("upload", link.id, clientAddress(request.headers));
    if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
    const hash = await getUploadLinkPasswordHash(link.id);
    dummyHash ??= hashPassword(DUMMY_PASSWORD);
    const matches = verifyPassword(password, hash ?? dummyHash) && Boolean(hash);
    await recordPasswordAttempt("upload", link.id, gate.ipHash, matches);
    if (!matches) {
      return NextResponse.json({ error: ACCESS_DENIED }, { status: 403 });
    }
    const res = NextResponse.json({ ok: true });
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
  }

  const emailRaw =
    typeof (body as { email?: unknown }).email === "string" ? (body as { email: string }).email : "";
  const email = normalizeEmail(emailRaw);
  if (!email || !isValidEmail(email)) {
    return NextResponse.json({ error: "Enter a valid email." }, { status: 400 });
  }
  // Invite lists share the attempt limit so the list cannot be probed one email at a time.
  const gate = await checkPasswordAttempts("upload", link.id, clientAddress(request.headers));
  if (!gate.ok) return NextResponse.json({ error: gate.error }, { status: gate.status });
  const allowed = isEmailAllowed(link.invite_emails, email);
  await recordPasswordAttempt("upload", link.id, gate.ipHash, allowed);
  if (!allowed) {
    return NextResponse.json({ error: ACCESS_DENIED }, { status: 403 });
  }
  const res = NextResponse.json({ ok: true });
  res.cookies.set(
    accessCookieName(link.token),
    signAccessCookie({ token: link.token, mode: "invite_only", email }),
    accessCookieOptions(),
  );
  return res;
}
