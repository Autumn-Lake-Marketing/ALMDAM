import { NextResponse } from "next/server";
import { safeNextPath } from "@/lib/auth-rules";

export const runtime = "nodejs";

/**
 * Retired (Nov 24, 2026). This route only ever finished emailed sign-in links (PKCE `code`),
 * and sign-in is now email and password only. Reset, invite, and signup emails go to
 * /auth/confirm (`token_hash`), never here. A code is ignored: nothing is exchanged and no
 * session is made; the visitor lands on /login with a plain message. The path stays public so
 * an old link shows that message instead of a sign-in redirect loop.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const next = safeNextPath(url.searchParams.get("next"));
  return NextResponse.redirect(
    new URL(`/login?error=sign_in_links_off&next=${encodeURIComponent(next)}`, url),
  );
}
