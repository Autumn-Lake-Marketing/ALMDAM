import Link from "next/link";
import { connection } from "next/server";
import { Inbox } from "lucide-react";
import { RequestCard } from "@/app/components/requests/RequestCard";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { listStaffRequests, type StaffRequest } from "@/lib/asset-requests";
import { utcDay, type RequestListQuery } from "@/lib/asset-request-rules";
import { requireRole } from "@/lib/auth";
import { early } from "@/lib/early";
import { getFeatureFlags } from "@/lib/feature-flags";
import { isMissingRelation } from "@/lib/pg-errors";
import { SectionSettings } from "../section-settings";

const ALL_REQUESTS: RequestListQuery = { status: "", facilityId: "", due: "", type: "", source: "" };

function RequestSettingsInbox({
  rows,
  today,
  unavailable,
  closedCount,
}: {
  rows: StaffRequest[];
  today: string;
  unavailable: boolean;
  closedCount: number;
}) {
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-ink">Open requests</h3>
          <p className="mt-1 text-sm text-ink-muted">
            Who asked, what they need, and where each one stands.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link href="/requests" className="btn btn-secondary btn-sm">
            Open the queue
          </Link>
          <Link href="/requests/new" className="btn btn-primary btn-sm">
            New request
          </Link>
        </div>
      </div>
      {unavailable ? (
        <p className="text-sm text-ink-muted">Asset requests are not in the database yet. Apply the migration, then reload.</p>
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title="No open requests"
          description={
            closedCount > 0
              ? "Nothing is waiting. Fulfilled and declined requests are on the queue."
              : "When staff or a request link asks for a file, it will show up here."
          }
          action={
            closedCount > 0
              ? { href: "/requests", label: "See fulfilled and declined" }
              : { href: "/requests/new", label: "New request" }
          }
        />
      ) : (
        <ul className="space-y-3">
          {rows.map((row) => (
            <li key={row.id}>
              <RequestCard row={row} today={today} />
            </li>
          ))}
        </ul>
      )}
      {!unavailable && rows.length > 0 && closedCount > 0 ? (
        <p className="text-sm text-ink-muted">
          <Link href="/requests" className="link">
            See fulfilled and declined
          </Link>
        </p>
      ) : null}
    </div>
  );
}

export const metadata = { title: "Settings – Requests" };

export default async function RequestsSettingsPage() {
  await connection();
  const queueP = early(listStaffRequests(ALL_REQUESTS));
  const user = await requireRole("admin");
  if (user instanceof Response) return null;
  const flags = await getFeatureFlags();
  let rows: StaffRequest[] = [];
  let unavailable = false;
  try {
    rows = await queueP;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    unavailable = true;
  }
  const today = utcDay();
  const open = rows.filter((row) => row.status === "new" || row.status === "in_progress");
  const closedCount = rows.length - open.length;

  return (
    <div className="space-y-6">
      <SectionSettings
        section="requests"
        flags={flags}
        intro={
          <RequestSettingsInbox rows={open} today={today} unavailable={unavailable} closedCount={closedCount} />
        }
      />
    </div>
  );
}
