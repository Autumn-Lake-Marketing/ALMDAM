"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { X } from "lucide-react";
import {
  requestFiltersActive,
  requestQueueHref,
  type RequestListQuery,
} from "@/lib/asset-request-rules";

type Facility = { id: string; name: string };

/** Facility, due, type, and source for the Requests queue. A change applies right away. */
export function RequestFilters({ query, facilities }: { query: RequestListQuery; facilities: readonly Facility[] }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function go(patch: Partial<RequestListQuery>) {
    startTransition(() => router.push(requestQueueHref(query, patch), { scroll: false }));
  }

  const select = "field h-8 min-h-8 py-1 text-xs";
  return (
    <div className="flex flex-wrap items-center gap-2" aria-busy={pending}>
      <label>
        <span className="sr-only">Facility</span>
        <select className={`${select} max-w-[12rem]`} value={query.facilityId} onChange={(event) => go({ facilityId: event.target.value })}>
          <option value="">All facilities</option>
          {facilities.map((facility) => (
            <option key={facility.id} value={facility.id}>
              {facility.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        <span className="sr-only">Due</span>
        <select className={select} value={query.due} onChange={(event) => go({ due: event.target.value as RequestListQuery["due"] })}>
          <option value="">Any due date</option>
          <option value="soon">Due in 3 days</option>
          <option value="overdue">Overdue</option>
        </select>
      </label>
      <label>
        <span className="sr-only">Request type</span>
        <select className={select} value={query.type} onChange={(event) => go({ type: event.target.value as RequestListQuery["type"] })}>
          <option value="">Files and access</option>
          <option value="asset">Files</option>
          <option value="access">Access</option>
          <option value="guest_access">Guest access</option>
        </select>
      </label>
      <label>
        <span className="sr-only">Source</span>
        <select className={select} value={query.source} onChange={(event) => go({ source: event.target.value as RequestListQuery["source"] })}>
          <option value="">Staff and links</option>
          <option value="staff">Staff</option>
          <option value="public_link">Request links</option>
        </select>
      </label>
      {requestFiltersActive(query) ? (
        <Link
          href={requestQueueHref(query, { facilityId: "", due: "", type: "", source: "" })}
          scroll={false}
          className="btn btn-ghost btn-xs"
        >
          <X aria-hidden />
          Clear filters
        </Link>
      ) : null}
    </div>
  );
}
