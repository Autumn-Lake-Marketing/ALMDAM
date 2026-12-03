import { connection } from "next/server";
import { requireSetPasswordSession } from "@/lib/auth";
import { PASSWORD_MIN_LENGTH } from "@/lib/auth-rules";
import { updatePassword } from "./actions";
import { SubmitButton } from "@/app/login/submit-button";
import { BrandMark } from "@/app/components/ui/BrandMark";
import { PageHeader } from "@/app/components/ui/PageHeader";

const field = "field mt-1 w-full";

export const metadata = { title: "Password" };

export default async function AccountPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const user = await requireSetPasswordSession();
  if (user instanceof Response) return null;
  const sp = await searchParams;
  const error = typeof sp.error === "string" ? sp.error : "";
  const message =
    error === "too_short"
      ? `Use at least ${PASSWORD_MIN_LENGTH} characters.`
      : error === "mismatch"
        ? "Those passwords do not match."
        : error === "save"
          ? "The password could not be saved. Try again."
          : null;

  return (
    <div className="mx-auto max-w-md">
      <div className="mb-6 flex justify-center">
        <BrandMark variant="stacked" className="h-20 w-auto" />
      </div>
      {/* From an emailed link only this page works; saving signs out, then the person signs in with it. */}
      <PageHeader
        back={user.setPasswordOnly ? { href: "/login", label: "Back to sign in" } : { href: "/account", label: "Back to account" }}
        title={user.setPasswordOnly ? "Choose your password" : "Set or change password"}
        subtitle={
          user.setPasswordOnly
            ? `For ${user.email}. Choose a password of at least ${PASSWORD_MIN_LENGTH} characters, then sign in with it.`
            : `Signed in as ${user.email}. Choose a password of at least ${PASSWORD_MIN_LENGTH} characters.`
        }
      />
      <div className="auth-panel space-y-4 p-6 sm:p-8">
        {message ? (
          <p className="alert alert-danger" role="alert">
            {message}
          </p>
        ) : null}
        <form action={updatePassword} className="space-y-4">
          <label className="block text-sm">
            <span className="field-label">New password</span>
            <input
              type="password"
              name="password"
              required
              minLength={PASSWORD_MIN_LENGTH}
              autoComplete="new-password"
              className={field}
            />
          </label>
          <label className="block text-sm">
            <span className="field-label">Confirm password</span>
            <input
              type="password"
              name="confirm"
              required
              minLength={PASSWORD_MIN_LENGTH}
              autoComplete="new-password"
              className={field}
            />
          </label>
          <SubmitButton className="w-full">Save password</SubmitButton>
        </form>
      </div>
    </div>
  );
}
