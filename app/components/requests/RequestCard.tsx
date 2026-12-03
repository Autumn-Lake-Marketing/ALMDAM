import Link from "next/link";
import { Building2, Link2, Paperclip } from "lucide-react";
import { RequestStatusChip } from "@/app/components/requests/RequestStatusChip";
import {
  deliverableKindLabels,
  dueTone,
  requestDeliveryLabel,
  requestDueLabel,
  requesterLabel,
  shortRequestDay,
  type RequestStatus,
} from "@/lib/asset-request-rules";
import type { StaffRequest } from "@/lib/asset-requests";

function dueClass(tone: ReturnType<typeof dueTone>): string {
  if (tone === "overdue") return "font-semibold text-danger";
  if (tone === "soon") return "font-semibold text-[color:var(--color-status-pending-fg)]";
  return "text-ink";
}

function initials(label: string): string {
  const words = label
    .replace(/@.*/, "")
    .split(/\s+/)
    .map((word) => word.replace(/[^A-Za-z0-9]/g, ""))
    .filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return `${words[0][0]}${words[1][0]}`.toUpperCase();
}

export function RequestCard({ row, today }: { row: StaffRequest; today: string }) {
  const status = row.status as RequestStatus;
  const tone = dueTone(row.due_on, status, today);
  const due = requestDueLabel(row.due_on, status, today);
  const kinds = deliverableKindLabels(row.deliverable_kinds);
  const delivery = requestDeliveryLabel({
    status,
    shareToken: row.fulfilled_share_token,
    shareActive: row.fulfilled_share_active,
  });
  const details = row.details?.trim();
  const who = requesterLabel(row);
  const asked = shortRequestDay(row.created_at.slice(0, 10), today);
  const open = status === "new" || status === "in_progress";

  // Atrium row card (redesign mix): what was asked on the left; who, when, and where it stands on
  // the right. Same facts and actions as before.
  return (
    <article className="request-row card p-4 sm:px-5">
      <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:gap-6">
        <div className="min-w-0 flex-1">
          <p className="text-base font-semibold leading-snug text-ink">
            <Link
              href={`/requests/${row.id}`}
              className="rounded-sm break-words text-ink hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--color-focus)]"
            >
              {row.title}
            </Link>
          </p>
          <dl className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink-faint">
            <div>
              <dt className="sr-only">Asked</dt>
              <dd>Asked {asked}</dd>
            </div>
            <div className="inline-flex min-w-0 items-center gap-1.5">
              <Building2 className="h-3.5 w-3.5 shrink-0" aria-hidden />
              <dt className="sr-only">Facility</dt>
              <dd className="truncate">{row.facility_name ?? "Any facility"}</dd>
            </div>
            {row.identifiable_residents !== "no" && row.request_type === "asset" ? (
              <div>
                <dt className="sr-only">Residents</dt>
                <dd>{row.identifiable_residents === "yes" ? "Shows residents" : "May show residents"}</dd>
              </div>
            ) : null}
          </dl>
          {details ? <p className="mt-1.5 line-clamp-2 text-sm text-ink-muted">{details}</p> : null}
          {row.request_type !== "asset" || kinds.length > 0 ? (
            <ul className="mt-2 flex flex-wrap gap-1.5">
              {row.request_type === "access" ? <li className="badge">Access</li> : null}
              {row.request_type === "guest_access" ? <li className="badge">Guest access</li> : null}
              {kinds.map((label) => (
                <li key={label} className="badge">
                  {label}
                </li>
              ))}
            </ul>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 lg:justify-end">
          <span className="inline-flex max-w-[14rem] items-center gap-2 rounded-full border border-border bg-surface py-0.5 pr-3 pl-0.5" title={who}>
            {row.source === "public_link" ? (
              <span aria-hidden className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-primary-tint text-primary-strong">
                <Link2 className="h-3.5 w-3.5" />
              </span>
            ) : (
              <span
                aria-hidden
                className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-secondary-tint text-[10px] font-bold uppercase text-ink"
              >
                {initials(who)}
              </span>
            )}
            <span className="truncate text-sm font-semibold text-ink">{who}</span>
          </span>
          {due ? <span className={`text-sm ${dueClass(tone)}`}>{due}</span> : null}
          {row.assignee_email ? (
            <span className="max-w-[12rem] truncate text-sm text-ink-muted" title={`Assigned to ${row.assignee_email}`}>
              Assigned to {row.assignee_email.split("@")[0]}
            </span>
          ) : open ? (
            <span className="text-sm text-ink-faint">Unassigned</span>
          ) : null}
          <RequestStatusChip status={status} label={delivery.label} />
          <div className="flex flex-wrap items-center gap-1.5">
            <Link href={`/requests/${row.id}`} className="btn btn-secondary btn-sm">
              Open
            </Link>
            {row.has_example ? (
              <a href={`/api/requests/${row.id}/example`} className="btn btn-ghost btn-sm">
                <Paperclip aria-hidden />
                Example
              </a>
            ) : null}
            {delivery.filesHref ? (
              <a href={delivery.filesHref} target="_blank" rel="noreferrer" className="btn btn-ghost btn-sm">
                Open files
              </a>
            ) : delivery.turnedOff ? (
              <span className="inline-flex h-8 items-center text-xs text-ink-faint">Link off</span>
            ) : null}
          </div>
        </div>
      </div>
    </article>
  );
}
