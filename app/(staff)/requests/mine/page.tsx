import Link from "next/link";
import { connection } from "next/server";
import { Inbox } from "lucide-react";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { RequestStatusText } from "@/app/components/requests/DeliveredFiles";
import { deliverableKindLabels } from "@/lib/asset-request-rules";
import { listMyRequests } from "@/lib/asset-requests";
import { requireRole } from "@/lib/auth";
import { can } from "@/lib/access-grant-rules";
import { isMissingRelation } from "@/lib/pg-errors";

export const metadata = { title: "My requests" };

export default async function MyRequestsPage() {
  await connection();
  // Guests see their access requests here (batch 10-28, item 3); they cannot ask for new files.
  const user = await requireRole("guest");
  if (user instanceof Response) return null;
  const guest = user.role === "guest";
  let rows: Awaited<ReturnType<typeof listMyRequests>> = [];
  let unavailable = false;
  try {
    rows = await listMyRequests(user.id);
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    unavailable = true;
  }
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader
        title="My requests"
        subtitle={guest ? "Files you asked to see clean, and the answers." : "Status of the assets you asked for."}
        actions={
          <div className="flex flex-wrap gap-2">
            {can(user, "requests") ? (
              <Link href="/requests" className="btn btn-secondary">
                Queue
              </Link>
            ) : null}
            {guest ? null : (
              <Link href="/requests/new" className="btn btn-primary">
                New request
              </Link>
            )}
          </div>
        }
      />
      {unavailable ? (
        <p className="text-sm text-ink-muted">Asset requests are not in the database yet. Apply the migration, then reload.</p>
      ) : rows.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title="No requests yet"
          description={guest ? "On a file's page, or with files selected in the Library, choose Request access." : undefined}
          action={guest ? { href: "/", label: "Back to Library" } : { href: "/requests/new", label: "Request an asset" }}
        />
      ) : (
        // Atrium request cards (redesign mix): the title, what kind and when it is due, and the
        // status on the right. The title's link covers the card, so the whole card opens the request
        // as the table rows did; "Open files" sits above it (no nested links).
        <ul className="space-y-2.5">
          {rows.map((row) => {
            const kinds = deliverableKindLabels(row.deliverable_kinds);
            return (
              <li
                key={row.id}
                className="request-row card relative flex flex-col gap-2 p-4 sm:flex-row sm:items-center sm:gap-4 sm:px-5"
              >
                <div className="min-w-0 flex-1">
                  <Link
                    href={`/requests/mine/${row.id}`}
                    className="block font-semibold text-ink after:absolute after:inset-0 after:rounded-[inherit] hover:underline"
                  >
                    {row.title}
                  </Link>
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-faint">
                    {row.request_type === "guest_access" ? (
                      <span>Access to files</span>
                    ) : kinds.length > 0 ? (
                      <>
                        <span className="sr-only">Type: </span>
                        {kinds.map((label) => (
                          <span key={label} className="badge py-0">
                            {label}
                          </span>
                        ))}
                      </>
                    ) : null}
                    <span>{row.due_on ? `Due ${row.due_on}` : "No due date"}</span>
                  </p>
                </div>
                <div className="relative shrink-0 text-sm">
                  <RequestStatusText
                    status={row.status}
                    shareToken={row.fulfilled_share_token}
                    shareActive={row.fulfilled_share_active}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
