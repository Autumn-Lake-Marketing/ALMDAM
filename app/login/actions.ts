"use server";

import { redirect } from "next/navigation";
import { canUsePasswordSignIn, normalizeAuthEmail, safeNextPath } from "@/lib/auth-rules";
import {
  bootstrapEmails,
  completeSignIn,
  findAppUserByEmail,
  listAllowedDomains,
  listInviteEmails,
  requestOrigin,
} from "@/lib/auth";
import { setUpFirstTimeAccount } from "@/lib/auth-admin";
import { headers } from "next/headers";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { supabaseEnv } from "@/lib/supabase/env";

/**
 * Sign-in is email and password only (Nov 24, 2026). There is no emailed sign-in link: the old
 * `sendSignInLink` action (signInWithOtp) is gone. An emailed link now only sets a password
 * (Forgot password / First time here), and `/auth/confirm` sends it to `/account/password`.
 */

/** Origin only: no path, query, or trailing slash. Shared Supabase templates append `/auth/confirm`. */
function bareOrigin(origin: string): string {
  return origin.replace(/\/+$/, "");
}

/**
 * The caller's address for the first-time limit: `x-real-ip`, which Vercel sets to the connecting
 * address, before the first `x-forwarded-for` hop.
 */
function clientAddress(h: Headers): string {
  const real = h.get("x-real-ip")?.trim();
  const forwarded = h.get("x-forwarded-for")?.split(",")[0]?.trim();
  return (real || forwarded || "unknown").slice(0, 128);
}

function loginUrl(params: Record<string, string>) {
  return `/login?${new URLSearchParams(params).toString()}`;
}

async function precheck(email: string) {
  const [existing, domains, invites] = await Promise.all([
    findAppUserByEmail(email),
    listAllowedDomains(),
    listInviteEmails(),
  ]);
  return { ...canUsePasswordSignIn(email, existing, domains, invites, bootstrapEmails()), hasAppUser: existing != null };
}

export async function signInWithPassword(formData: FormData) {
  const next = safeNextPath(String(formData.get("next") ?? "/"));
  const email = normalizeAuthEmail(String(formData.get("email") ?? ""));
  const password = String(formData.get("password") ?? "");
  if (!email || !password || !supabaseEnv()) {
    redirect(loginUrl({ error: "invalid_login", next }));
  }

  const decision = await precheck(email);
  if (!decision.ok) {
    const error = decision.reason === "deactivated" ? "deactivated" : "invalid_login";
    redirect(loginUrl({ error, next }));
  }

  const supabase = await createSupabaseServerClient();
  const signedIn = await supabase.auth.signInWithPassword({ email, password });
  if (signedIn.error || !signedIn.data.user) {
    await supabase.auth.signOut();
    redirect(loginUrl({ error: "invalid_login", next }));
  }

  const result = await completeSignIn(signedIn.data.user, "password");
  if (!result.ok) {
    await supabase.auth.signOut();
    const error = result.reason === "deactivated" ? "deactivated" : "invalid_login";
    redirect(loginUrl({ error, next }));
  }
  redirect(next);
}

/**
 * Forgot password, and First time here (someone who never set a password). Same neutral answer
 * whatever happens, so it never says whether an account exists. Only an allowed or invited,
 * active email gets an email; a brand-new one gets a Supabase account first (no password, no
 * session) so the reset email can reach it. The link lands on `/account/password`.
 */
export async function sendPasswordReset(formData: FormData) {
  const next = safeNextPath(String(formData.get("next") ?? "/"));
  const view = formData.get("view") === "setup" ? "setup" : "forgot";
  const email = normalizeAuthEmail(String(formData.get("email") ?? ""));

  if (email && supabaseEnv()) {
    const decision = await precheck(email);
    if (decision.ok) {
      // An app_users row means the Supabase account exists (same id); only a first-timer needs one,
      // and making accounts is limited per hour (audit rows are the count).
      if (!decision.hasAppUser) await setUpFirstTimeAccount(email, clientAddress(await headers()));
      const origin = bareOrigin(await requestOrigin());
      const supabase = await createSupabaseServerClient();
      await supabase.auth.resetPasswordForEmail(email, {
        redirectTo: origin,
      });
    }
  }
  redirect(loginUrl({ view, reset: "1", next }));
}

export async function signOut() {
  if (supabaseEnv()) {
    const supabase = await createSupabaseServerClient();
    await supabase.auth.signOut();
  }
  redirect("/login");
}
