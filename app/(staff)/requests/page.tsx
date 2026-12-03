import Link from "next/link";
import { connection } from "next/server";
import { Inbox, Link2, Plus } from "lucide-react";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { QuietRefresh } from "@/app/components/ui/QuietRefresh";
import { RequestCard } from "@/app/components/requests/RequestCard";
import { RequestFilters } from "@/app/components/requests/RequestFilters";
import {
  dueTone,
  parseRequestListQuery,
  requestFiltersActive,
  requestQueueHref,
  utcDay,
  type RequestListQuery,
  type RequestStatus,
} from "@/lib/asset-request-rules";
import { countStaffRequestsByStatus, listStaffRequests, type StaffRequest } from "@/lib/asset-requests";
import { listFacilities } from "@/lib/assets";
import { requireCapability } from "@/lib/auth";
import { early } from "@/lib/early";
import { getFeatureFlags, publicRequestLinksEnabled } from "@/lib/feature-flags";
import { isMissingRelation } from "@/lib/pg-errors";
import { serverNow } from "@/lib/server-time";

export const metadata = { title: "Requests" };

const TABS: { status: RequestListQuery["status"]; label: string }[] = [
  { status: "", label: "All" },
  { status: "new", label: "New" },
  { status: "in_progress", label: "In progress" },
  { status: "fulfilled", label: "Fulfilled" },
  { status: "declined", label: "Declined" },
];

export default async function RequestsPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const sp = await searchParams;
  const query = parseRequestListQuery(sp);
  // The queue loads with the sign-in check and is read only after requireRole passes (lib/early.ts).
  const queueP = early(Promise.all([listStaffRequests(query), listFacilities(), countStaffRequestsByStatus(query)]));
  const [user, flags] = await Promise.all([requireCapability("requests"), getFeatureFlags()]);
  if (user instanceof Response) return null;
  const linksOn = publicRequestLinksEnabled(flags);
  const today = utcDay();
  let rows: StaffRequest[] = [];
  let facilities: Awaited<ReturnType<typeof listFacilities>> = [];
  let counts: Record<RequestStatus, number> = { new: 0, in_progress: 0, fulfilled: 0, declined: 0 };
  let unavailable = false;
  try {
    [rows, facilities, counts] = await queueP;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    unavailable = true;
  }

  const total = counts.new + counts.in_progress + counts.fulfilled + counts.declined;
  const open = rows.filter((row) => row.status === "new" || row.status === "in_progress");
  const closed = rows.filter((row) => row.status !== "new" && row.status !== "in_progress");
  const groups = query.status
    ? [{ key: "all", label: null as string | null, rows }]
    : [
        { key: "open", label: "Open", rows: open },
        { key: "closed", label: "Closed", rows: closed },
      ].filter((group) => group.rows.length > 0);
  const filtered = requestFiltersActive(query);
  const overdue = rows.filter((row) => dueTone(row.due_on, row.status as RequestStatus, today) === "overdue").length;

  return (
    <div className="mx-auto max-w-6xl">
      <QuietRefresh renderedAt={serverNow()} />
      <PageHeader
        title="Requests"
        subtitle="What staff and request links have asked for. Open a request to assign it, reply, or send files."
        actions={
          <>
            {linksOn ? (
              <Link href="/requests/links" className="btn btn-ghost">
                <Link2 aria-hidden />
                Request links
              </Link>
            ) : null}
            <Link href="/requests/mine" className="btn btn-secondary">
              My requests
            </Link>
            <Link href="/requests/new" className="btn btn-primary">
              <Plus aria-hidden />
              New request
            </Link>
          </>
        }
      />
      {unavailable ? (
        <p className="text-sm text-ink-muted">Asset requests are not in the database yet. Apply the migration, then reload.</p>
      ) : (
        <section className="space-y-4" aria-label="Request queue">
          {/* Atrium: quiet underline tabs with counts, then one line of filters. */}
          <nav aria-label="Status" className="underline-tabs overflow-x-auto">
            {TABS.map((tab) => {
              const active = query.status === tab.status;
              const count = tab.status ? counts[tab.status] : total;
              return (
                <Link
                  key={tab.label}
                  href={requestQueueHref(query, { status: tab.status })}
                  scroll={false}
                  aria-current={active ? "page" : undefined}
                >
                  {tab.label}
                  <em>{count}</em>
                </Link>
              );
            })}
          </nav>
          <div className="flex flex-wrap items-center justify-between gap-3 py-1">
            <RequestFilters query={query} facilities={facilities} />
            <p className="text-sm text-ink-faint tabular-nums">
              {rows.length === 1 ? "1 request" : `${rows.length} requests`}
              {overdue > 0 ? (
                <span className="ml-2 font-semibold text-danger">{overdue} overdue</span>
              ) : null}
            </p>
          </div>
          {rows.length === 0 ? (
            <EmptyState
              icon={Inbox}
              title={filtered || query.status ? "Nothing matches" : "No requests yet"}
              description={
                filtered || query.status
                  ? "Try another status, or show every request."
                  : "When staff or a request link asks for a file, it will show up here."
              }
              action={
                filtered || query.status
                  ? { href: "/requests", label: "Show all requests" }
                  : { href: "/requests/new", label: "New request" }
              }
            />
          ) : (
            <div className="space-y-6">
              {groups.map((group) => (
                <div key={group.key} className="space-y-3">
                  {group.label ? (
                    <h2 className="eyebrow px-1">
                      {group.label} <span className="tabular-nums">· {group.rows.length}</span>
                    </h2>
                  ) : null}
                  <ul className="space-y-3">
                    {group.rows.map((row) => (
                      <li key={row.id}>
                        <RequestCard row={row} today={today} />
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
