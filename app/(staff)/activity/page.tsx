import Link from "next/link";
import { connection } from "next/server";
import { requireRole } from "@/lib/auth";
import { activityQueryString, listActivity, parseActivityFilter } from "@/lib/activity";
import { ACTIVITY_KINDS, activityActionLabel, activityItem, activityRangeLabel, formatHistoryStart } from "@/lib/activity-labels";
import { activityLogEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { InfoTip } from "@/app/components/ui/InfoTip";
import { LocalTime } from "@/app/components/LocalTime";
import { AiBadge } from "@/app/components/AiBadge";

const KIND_LABEL: Record<(typeof ACTIVITY_KINDS)[number], string> = {
  files: "Files",
  downloads: "Downloads",
  searches: "Searches",
  requests: "Requests",
  sharing: "Sharing",
  people: "People",
  settings: "Settings",
  alerts: "Alerts",
  ai: "AI apps",
};

export const metadata = { title: "Activity" };

export default async function ActivityPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const [user, sp, flags] = await Promise.all([requireRole("admin"), searchParams, getFeatureFlags()]);
  if (user instanceof Response) return null;
  if (!activityLogEnabled(flags)) return null;
  const filter = parseActivityFilter(sp, { limit: 50 });
  const page = filter.offset / filter.limit + 1;
  let rows: Awaited<ReturnType<typeof listActivity>>["rows"] = [];
  let hasMore = false;
  let total: number | null = null;
  let historyStarts: string | null = null;
  let unavailable = false;
  try {
    const listed = await listActivity(filter);
    rows = listed.rows;
    hasMore = listed.hasMore;
    total = listed.total;
    historyStarts = listed.historyStarts;
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
    if (code !== "42P01") throw error;
    unavailable = true;
  }
  const prev = activityQueryString(filter, page - 1);
  const next = activityQueryString(filter, page + 1);
  const historyLabel = historyStarts ? formatHistoryStart(historyStarts) : null;

  return (
    <>
      <PageHeader
        title="Activity"
        subtitle="Who changed what, newest first."
        back={{ href: "/admin", label: "Admin" }}
        actions={<InfoTip id="activity_log_enabled" label="About activity" />}
      />
      {historyLabel ? <p className="mb-4 text-sm text-ink-muted">History starts {historyLabel}.</p> : null}
      <form method="get" className="card mb-4 grid gap-3 p-4 sm:grid-cols-2 lg:grid-cols-6">
        <label className="text-sm">
          <span className="mb-1 block text-ink-muted">Type</span>
          <select name="kind" defaultValue={filter.kind} className="field w-full">
            <option value="">All</option>
            {ACTIVITY_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {KIND_LABEL[kind]}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-ink-muted">Done by</span>
          <select name="who" defaultValue={filter.who} className="field w-full">
            <option value="">Anyone</option>
            <option value="people">People</option>
            <option value="ai">AI apps</option>
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-ink-muted">Person</span>
          <input name="actor" defaultValue={filter.actor} placeholder="Email" className="field w-full" />
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-ink-muted">From</span>
          <input type="date" name="from" defaultValue={filter.from} className="field w-full" />
        </label>
        <label className="text-sm">
          <span className="mb-1 block text-ink-muted">To</span>
          <input type="date" name="to" defaultValue={filter.to} className="field w-full" />
        </label>
        <div className="flex items-end">
          {filter.connectionId ? <input type="hidden" name="connection" value={filter.connectionId} /> : null}
          <button type="submit" className="btn btn-primary btn-sm">
            Filter
          </button>
        </div>
      </form>
      {filter.connectionId ? (
        <p className="mb-4 text-sm text-ink-muted">
          Showing one AI connection.{" "}
          <Link href={`/activity?${activityQueryString({ ...filter, connectionId: "" }, 1)}`} className="link">
            Show everything
          </Link>
        </p>
      ) : null}
      {unavailable ? (
        <p className="text-sm text-ink-muted">Activity is not available yet.</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-ink-muted">Nothing matches this view.</p>
      ) : (
        <div className="card overflow-x-auto">
          <p className="border-b border-border px-4 py-2 text-sm text-ink-muted">
            {activityRangeLabel({ offset: filter.offset, shown: rows.length, total })}
          </p>
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">When</th>
                <th scope="col">Who</th>
                <th scope="col">What</th>
                <th scope="col">Item</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const item = activityItem(row);
                return (
                  <tr key={row.id}>
                    <td className="whitespace-nowrap text-ink-muted">
                      <LocalTime value={row.occurred_at} />
                    </td>
                    <td className="whitespace-nowrap">
                      {row.actor_email ?? "—"}
                      {row.actor_kind === "ai" ? <AiBadge /> : null}
                    </td>
                    <td>{activityActionLabel(row.action, row.summary)}</td>
                    <td className="whitespace-nowrap">
                      {item ? (
                        <Link href={item.href} className="link">
                          {item.label}
                        </Link>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <nav className="mt-4 flex items-center justify-between" aria-label="Pages">
        {page > 1 ? (
          <Link href={prev ? `/activity?${prev}` : "/activity"} className="btn btn-secondary btn-sm">
            Previous
          </Link>
        ) : (
          <span />
        )}
        <p className="text-sm text-ink-muted">
          Page <span className="tabular-nums text-ink">{page}</span>
        </p>
        {hasMore ? (
          <Link href={`/activity?${next}`} className="btn btn-secondary btn-sm">
            Next
          </Link>
        ) : (
          <span />
        )}
      </nav>
    </>
  );
}
