import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { isPublicPath, PATHNAME_HEADER, safeNextPath } from "@/lib/auth-rules";
import { supabaseEnv } from "@/lib/supabase/env";

type PendingCookie = {
  name: string;
  value: string;
  options?: Parameters<NextResponse["cookies"]["set"]>[2];
};

function applyCookies(response: NextResponse, pending: PendingCookie[]) {
  pending.forEach(({ name, value, options }) => response.cookies.set(name, value, options));
  return response;
}

/**
 * Refreshes the Supabase cookie session and sends anonymous visitors to /login.
 * Role checks live in requireRole(), not here.
 * /auth/confirm is public through isPublicPath(), same as /login and /auth/callback.
 * /account and /account/password stay protected.
 */
export async function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set(PATHNAME_HEADER, pathname);

  const pending: PendingCookie[] = [];
  let response = NextResponse.next({ request: { headers: requestHeaders } });
  const env = supabaseEnv();
  let signedIn = false;

  if (env) {
    const supabase = createServerClient(env.url, env.key, {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value));
          pending.splice(0, pending.length, ...cookiesToSet);
          response = NextResponse.next({ request: { headers: requestHeaders } });
          applyCookies(response, pending);
        },
      },
    });
    const { data } = await supabase.auth.getClaims();
    signedIn = Boolean(data?.claims?.sub);
  }

  if (pathname === "/r" || pathname.startsWith("/r/") || pathname === "/api/r" || pathname.startsWith("/api/r/")) {
    response.headers.set("Cache-Control", "no-store");
    response.headers.set("X-Robots-Tag", "noindex");
    response.headers.set("Referrer-Policy", "no-referrer");
  }

  if (pathname === "/connect") {
    // The AI app consent screen must never load inside another site's frame.
    response.headers.set("X-Frame-Options", "DENY");
    response.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
    response.headers.set("Cache-Control", "no-store");
  }

  if (signedIn || isPublicPath(pathname)) return response;

  if (pathname.startsWith("/api/")) {
    return applyCookies(NextResponse.json({ error: "Sign in required." }, { status: 401 }), pending);
  }

  const login = request.nextUrl.clone();
  login.pathname = "/login";
  login.search = "";
  login.searchParams.set("next", safeNextPath(pathname + request.nextUrl.search));
  return applyCookies(NextResponse.redirect(login), pending);
}

export const config = {
  // /api/media/* (image engine pictures) carries its own signed token and needs no session, so a
  // grid of thumbnails does not run a sign-in check per picture.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|api/media/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)"],
};
