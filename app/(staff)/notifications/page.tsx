import Link from "next/link";
import { connection } from "next/server";
import { Bell } from "lucide-react";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { requireRole } from "@/lib/auth";
import { can } from "@/lib/access-grant-rules";
import { db } from "@/lib/db";
import { getFeatureFlags, notificationsEnabled } from "@/lib/feature-flags";
import { countAssetsAwaitingReview } from "@/lib/review-count";
import { reviewPendingTitle } from "@/lib/notification-rules";
import { MarkAllRead } from "./mark-all";

export const dynamic = "force-dynamic";
export const metadata = { title: "Notifications" };

type Row = {
  id: string;
  title: string;
  link_path: string | null;
  created_at: string;
  read_at: string | null;
  kind: string;
};

export default async function NotificationsPage() {
  await connection();
  const [user, flags] = await Promise.all([requireRole("guest"), getFeatureFlags()]);
  if (user instanceof Response) return null;
  if (!notificationsEnabled(flags)) {
    return (
      <EmptyState
        icon={Bell}
        title="Notifications are turned off"
        description="An admin can turn them back on under Settings, Notifications."
        action={{ href: "/", label: "Back to Library" }}
      />
    );
  }

  let rows: Row[] = [];
  let reviewPending = 0;
  try {
    const result = await db().query<Row>(
      `select id::text as id, title, link_path, created_at::text as created_at, read_at::text as read_at, kind
         from asset_library.notifications
        where recipient_user_id = $1::uuid
        order by created_at desc
        limit 100`,
      [user.id],
    );
    rows = result.rows;
    if (can(user, "review_queue")) reviewPending = await countAssetsAwaitingReview();
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
    if (code !== "42P01") throw error;
  }

  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <PageHeader
        title="Notifications"
        subtitle="Review, expiry, and share-link notices for your account."
        actions={<MarkAllRead />}
      />
      {reviewPending > 0 ? (
        <Link href="/review" className="card card-section block hover:border-border-strong">
          <span className="font-medium text-ink">{reviewPendingTitle(reviewPending)}</span>
          <span className="mt-1 block text-sm text-ink-muted">Open Review</span>
        </Link>
      ) : null}
      {rows.length === 0 ? (
        <EmptyState icon={Bell} title="No notifications yet" description="New review items, expiries, and share-link opens show up here." />
      ) : (
        // Wall notifications (redesign mix): a soft icon, the notice, when, and an accent dot while unread.
        <ul className="card divide-y divide-border overflow-hidden">
          {rows.map((row) => {
            const unread = !row.read_at;
            const when = `${row.created_at.slice(0, 16).replace("T", " ")} UTC`;
            return row.kind === "review_request" && row.link_path ? (
              <li key={row.id} className={`flex items-center gap-3 px-4 py-3.5 ${unread ? "bg-subtle/60" : ""}`}>
                <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary-tint text-ink-muted">
                  <Bell className="h-4 w-4" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className={`block text-sm ${unread ? "font-semibold text-ink" : "text-ink-muted"}`}>{row.title}</span>
                  <span className="text-xs text-ink-faint">{when}</span>
                </span>
                {unread ? <span className="h-2 w-2 shrink-0 rounded-full bg-accent" aria-label="Unread" /> : null}
                <Link href={row.link_path} className="btn btn-primary btn-sm shrink-0">
                  Review
                </Link>
              </li>
            ) : (
              <li key={row.id}>
                <Link
                  href={row.link_path || "/"}
                  className={`flex items-center gap-3 px-4 py-3.5 text-ink hover:bg-subtle ${unread ? "bg-subtle/60" : ""}`}
                >
                  <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-secondary-tint text-ink-muted">
                    <Bell className="h-4 w-4" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className={`block text-sm ${unread ? "font-semibold text-ink" : "text-ink-muted"}`}>{row.title}</span>
                    <span className="text-xs text-ink-faint">{when}</span>
                  </span>
                  {unread ? <span className="h-2 w-2 shrink-0 rounded-full bg-accent" aria-label="Unread" /> : null}
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
