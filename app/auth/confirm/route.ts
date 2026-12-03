import { NextResponse } from "next/server";
import { confirmLinkDestination, confirmLinkType, isSignInLinkType, mapAuthError, safeNextPath } from "@/lib/auth-rules";
import { completeSignIn } from "@/lib/auth";
import { createSupabaseServerClient } from "@/lib/supabase/server";

export const runtime = "nodejs";

/**
 * Emailed links: reset password (`recovery`), invite, signup confirmation, and email change.
 * Sign-in is email and password only, so the magic-link sign-in types (`email`, `magiclink`) are
 * refused before anything is verified: the token is never used, no session is made, and the
 * person lands on /login with a plain message. Reset, invite, and signup links land on
 * /account/password; an email change goes to the sanitized `next`.
 */
export async function GET(request: Request) {
  const url = new URL(request.url);
  const next = safeNextPath(url.searchParams.get("next"));
  const tokenHash = url.searchParams.get("token_hash")?.trim() ?? "";
  const rawType = url.searchParams.get("type");
  const type = confirmLinkType(rawType);
  const login = (error: string) =>
    NextResponse.redirect(new URL(`/login?error=${encodeURIComponent(error)}&next=${encodeURIComponent(next)}`, url));

  if (isSignInLinkType(rawType)) return login("sign_in_links_off");

  if (!tokenHash || !type) {
    const failure = url.searchParams.get("error_code")?.trim() || url.searchParams.get("error")?.trim() || "";
    return login(failure ? mapAuthError(failure) : "link_expired");
  }

  const supabase = await createSupabaseServerClient();
  const verified = await supabase.auth.verifyOtp({ type, token_hash: tokenHash });
  if (verified.error || !verified.data.user) {
    await supabase.auth.signOut();
    return login(mapAuthError(verified.error?.code));
  }

  const result = await completeSignIn(verified.data.user, "confirm");
  if (!result.ok) {
    await supabase.auth.signOut();
    return login(result.reason);
  }

  return NextResponse.redirect(new URL(confirmLinkDestination(type, next), url));
}
