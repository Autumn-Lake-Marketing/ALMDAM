import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { can } from "@/lib/access-grant-rules";
import { getFeatureFlag } from "@/lib/feature-flags";
import { countAssetsAwaitingReview } from "@/lib/review-count";
import { reviewPendingTitle } from "@/lib/notification-rules";
import { listNotificationsForUser } from "@/lib/notifications";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export type { NotificationItem } from "@/lib/notifications";

function missingTable(error: unknown): boolean {
  const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
  return code === "42P01";
}

export async function GET(request: Request) {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  if (!(await getFeatureFlag("notifications_enabled"))) {
    return NextResponse.json({ error: "Notifications are turned off." }, { status: 403 });
  }

  const url = new URL(request.url);
  const since = url.searchParams.get("since");
  const sinceDate = since ? new Date(since) : null;
  const limit = Math.min(100, Math.max(1, Number(url.searchParams.get("limit")) || 20));
  const pending = can(auth, "review_queue");

  try {
    // The Review count is the header's (remembered 5 seconds), read beside the list.
    const [{ items: rows, unread }, reviewPending] = await Promise.all([
      listNotificationsForUser(auth.id, { limit, since: sinceDate }),
      pending ? countAssetsAwaitingReview() : Promise.resolve(0),
    ]);
    return NextResponse.json(
      {
        items: rows,
        unread,
        review_pending: reviewPending,
        review_title: reviewPending > 0 ? reviewPendingTitle(reviewPending) : null,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    if (missingTable(error)) {
      return NextResponse.json({ items: [], unread: 0, review_pending: 0, review_title: null });
    }
    throw error;
  }
}
