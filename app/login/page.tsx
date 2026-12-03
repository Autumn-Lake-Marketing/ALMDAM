import Link from "next/link";
import { sendPasswordReset, signInWithPassword } from "./actions";
import { SubmitButton } from "./submit-button";
import { BrandMark } from "@/app/components/ui/BrandMark";
import {
  DEACTIVATED_MESSAGE,
  INVALID_LOGIN_MESSAGE,
  LINK_EXPIRED_MESSAGE,
  NOT_ALLOWED_MESSAGE,
  RESET_SENT_MESSAGE,
  SIGN_IN_LINKS_OFF_MESSAGE,
  safeNextPath,
} from "@/lib/auth-rules";

const field = "field mt-1 w-full";

export const metadata = { title: "Sign in" };

/** Sign-in is email and password only. `forgot` and `setup` both email a link that sets a password. */
type LoginView = "password" | "forgot" | "setup";

function href(view: "forgot" | "setup" | null, next: string) {
  const params = new URLSearchParams();
  if (view) params.set("view", view);
  params.set("next", next);
  return `/login?${params.toString()}`;
}

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  const sp = await searchParams;
  const next = safeNextPath(typeof sp.next === "string" ? sp.next : "/");
  const error = typeof sp.error === "string" ? sp.error : "";
  // An old `?view=link` address (the removed sign-in link form) shows the password form.
  const view: LoginView = sp.view === "forgot" || sp.view === "setup" ? sp.view : "password";
  const reset = sp.reset === "1";
  const passwordUpdated = sp.password === "updated";

  const message =
    error === "deactivated"
      ? DEACTIVATED_MESSAGE
      : error === "not_allowed"
        ? NOT_ALLOWED_MESSAGE
        : error === "link_expired"
          ? LINK_EXPIRED_MESSAGE
          : error === "sign_in_links_off"
            ? SIGN_IN_LINKS_OFF_MESSAGE
            : error === "invalid_login"
              ? INVALID_LOGIN_MESSAGE
              : null;

  // Wall's sign-in (redesign mix): the form on the left, a warm panel with the real brand art on the
  // right (hidden on small screens). Same forms, actions, and messages as before.
  return (
    <main className="auth-split">
      <div className="auth-form-col">
        <div className="w-full max-w-sm space-y-5">
          <BrandMark variant="stacked" className="h-24 w-auto" />
          <div className="pt-2">
            <h1 className="text-2xl font-bold tracking-tight text-secondary">
              {view === "forgot" ? "Reset your password" : view === "setup" ? "Set your password" : "Sign in"}
            </h1>
            <p className="mt-1 text-sm text-ink-muted">
              {view === "forgot"
                ? "We will email you a link to choose a new password if this address can sign in."
                : view === "setup"
                  ? "New to ALMDAM, or never set a password? We will email you a link to choose one."
                  : "Use your work email and password."}
            </p>
          </div>
          {passwordUpdated ? (
            <p className="alert alert-success" role="status">
              Password updated. Sign in with your new password.
            </p>
          ) : null}
          {reset ? (
            <p className="alert alert-success" role="status">
              {RESET_SENT_MESSAGE}
            </p>
          ) : null}
          {message ? (
            <p className="alert alert-danger" role="alert">
              {message}
            </p>
          ) : null}

          {view !== "password" ? (
            <form action={sendPasswordReset} className="space-y-4">
              <label className="block text-sm">
                <span className="field-label">Email</span>
                <input type="email" name="email" required autoComplete="email" className={field} />
              </label>
              <input type="hidden" name="next" value={next} />
              <input type="hidden" name="view" value={view} />
              <SubmitButton className="w-full">{view === "setup" ? "Send set-password link" : "Send reset link"}</SubmitButton>
              <p className="border-t border-border pt-4 text-sm">
                <Link href={href(null, next)} className="link">
                  Back to sign in
                </Link>
              </p>
            </form>
          ) : (
            <form action={signInWithPassword} className="space-y-4">
              <label className="block text-sm">
                <span className="field-label">Email</span>
                <input type="email" name="email" required autoComplete="email" className={field} />
              </label>
              <label className="block text-sm">
                <span className="field-label">Password</span>
                <input type="password" name="password" required autoComplete="current-password" className={field} />
              </label>
              <input type="hidden" name="next" value={next} />
              <SubmitButton className="w-full">Sign in</SubmitButton>
              <p className="flex flex-wrap justify-between gap-x-4 gap-y-1 border-t border-border pt-4 text-sm">
                <Link href={href("setup", next)} className="link">
                  First time here? Set a password
                </Link>
                <Link href={href("forgot", next)} className="link">
                  Forgot password?
                </Link>
              </p>
            </form>
          )}
        </div>
      </div>
      <div className="auth-art" aria-hidden>
        <span className="auth-art-leaves" />
        <span className="auth-art-tagline" />
      </div>
    </main>
  );
}
