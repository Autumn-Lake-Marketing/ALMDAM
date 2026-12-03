import Link from "next/link";
import { connection } from "next/server";
import { Bot, KeyRound } from "lucide-react";
import { saveNotificationPreferences, saveOwnDisplayNameAction } from "@/app/(staff)/account/actions";
import { DisplayNameForm } from "@/app/components/DisplayNameForm";
import { displayNamesReady } from "@/lib/display-names";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { ThemePicker } from "@/app/components/ui/ThemeToggle";
import { requireRole } from "@/lib/auth";
import { db } from "@/lib/db";
import { preferencesForRole } from "@/lib/notification-rules";
import { isMissingRelation } from "@/lib/pg-errors";

export const metadata = { title: "Account" };

export default async function AccountPage({
  searchParams,
}: {
  searchParams: Promise<{ saved?: string; error?: string }>;
}) {
  await connection();
  const user = await requireRole("guest");
  if (user instanceof Response) return null;
  const sp = await searchParams;
  const namesReady = await displayNamesReady();
  const choices = preferencesForRole(user);
  const prefs = new Map<string, boolean>();
  try {
    const { rows } = await db().query<{ kind: string; in_app: boolean }>(
      `select kind, in_app from asset_library.notification_preferences where user_id = $1`,
      [user.id],
    );
    for (const row of rows) prefs.set(row.kind, row.in_app);
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <PageHeader title="Account" subtitle="Your sign-in details for the Asset Library." />
      {sp.saved === "notifications" ? <p className="text-sm font-medium text-success">Saved</p> : null}
      {sp.error === "notifications" ? (
        <p className="text-sm text-ink-muted">Notification preferences are not in the database yet.</p>
      ) : null}
      {/* Wall account (redesign mix): profile and appearance side by side, notices under both. */}
      <div className="grid gap-6 lg:grid-cols-2 lg:items-start">
        <section className="card overflow-hidden">
          <div className="border-b border-border px-5 py-4">
            <DisplayNameForm action={saveOwnDisplayNameAction} initial={user.displayName ?? ""} ready={namesReady} />
          </div>
          <dl className="divide-y divide-border text-sm">
            <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 px-5 py-3.5">
              <dt className="text-ink-muted">Email</dt>
              <dd className="truncate font-medium text-ink">{user.email}</dd>
            </div>
            <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-3 px-5 py-3.5">
              <dt className="text-ink-muted">Role</dt>
              <dd>
                <span className="badge capitalize">{user.role}</span>
              </dd>
            </div>
          </dl>
          <div className="flex items-center justify-between gap-3 border-t border-border bg-subtle px-5 py-3">
            <span className="flex items-center gap-2 text-sm text-ink-muted">
              <KeyRound className="h-4 w-4" aria-hidden />
              Password
            </span>
            <Link href="/account/password" className="btn btn-secondary btn-sm">
              Set or change password
            </Link>
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-border bg-subtle px-5 py-3">
            <span className="flex items-center gap-2 text-sm text-ink-muted">
              <Bot className="h-4 w-4" aria-hidden />
              AI apps
            </span>
            <Link href="/account/ai" className="btn btn-secondary btn-sm">
              Connect and manage
            </Link>
          </div>
        </section>
        <section className="card overflow-hidden">
          <div className="card-header">
            <h2 className="section-title">Appearance</h2>
          </div>
          <div className="card-section space-y-3">
            <p className="text-sm text-ink-muted">
              Light or dark, for this browser. Match my device follows your computer or phone setting.
            </p>
            <ThemePicker />
          </div>
        </section>
        {choices.length > 0 ? (
          <section className="card overflow-hidden lg:col-span-2">
            <div className="card-header">
              <h2 className="section-title">Notifications</h2>
            </div>
            <form action={saveNotificationPreferences} className="card-section space-y-3">
              <p className="text-sm text-ink-muted">Choose which notices show in the bell. They are on until you turn one off.</p>
              <ul className="divide-y divide-border rounded-lg border border-border">
                {choices.map((item) => (
                  <li key={item.key} className="flex items-center justify-between gap-3 px-3 py-2 text-sm">
                    <span className="text-ink">{item.label}</span>
                    <span className="flex items-center gap-4">
                      <label className="flex items-center gap-2">
                        <input type="checkbox" name={`pref_${item.key}`} defaultChecked={prefs.get(item.key) !== false} />
                        In app
                      </label>
                      <label className="flex items-center gap-2 text-ink-muted">
                        <input type="checkbox" disabled />
                        Email (coming soon)
                      </label>
                    </span>
                  </li>
                ))}
              </ul>
              <button type="submit" className="btn btn-primary btn-sm">
                Save notifications
              </button>
            </form>
          </section>
        ) : null}
      </div>
    </div>
  );
}
