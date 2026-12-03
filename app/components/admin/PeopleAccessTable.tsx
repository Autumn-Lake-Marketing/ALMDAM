"use client";

import Link from "next/link";
import { useCallback } from "react";
import { CAPABILITY_INFO, ROLE_WORD, type AccessGrant } from "@/lib/access-grant-rules";
import type { AppRole } from "@/lib/auth-rules";
import { ScreenBatchFooter } from "@/app/components/CollectionGrid";
import { useScreenBatches } from "@/app/components/useScreenBatches";

export type PeopleAccessRow = {
  id: string;
  email: string;
  display_name: string | null;
  role: AppRole;
  active: boolean;
  changes: AccessGrant[];
  /** A typed Creator name matches their display name (Review page fixes, item 11). */
  creatorMatch: boolean;
};

/**
 * Admin → Access's people, a screen at a time (Nov 12, 2026 speed list, item 12): searched on the
 * server, the first 100 from the page and the next from `GET /api/admin/access/people`.
 */
export function PeopleAccessTable({
  initial,
  hasMore,
  q,
  show,
}: {
  initial: PeopleAccessRow[];
  hasMore: boolean;
  q: string;
  show: string;
}) {
  const fetchBatch = useCallback(
    async (window: { offset: number; limit: number }, signal: AbortSignal) => {
      const params = new URLSearchParams({ offset: String(window.offset), limit: String(window.limit) });
      if (q) params.set("q", q);
      if (show) params.set("show", show);
      const res = await fetch(`/api/admin/access/people?${params}`, { signal, cache: "no-store" });
      if (!res.ok) throw new Error(`people ${res.status}`);
      const data = (await res.json()) as { people?: PeopleAccessRow[]; hasMore?: boolean };
      return { items: Array.isArray(data.people) ? data.people : [], hasMore: data.hasMore === true };
    },
    [q, show],
  );
  const batches = useScreenBatches({ initial, initialHasMore: hasMore, fetchBatch });
  return (
    <div className="card overflow-x-auto">
      <table className="data-table">
        <thead>
          <tr>
            <th scope="col">Person</th>
            <th scope="col">Role</th>
            <th scope="col">Changed from their role</th>
            <th scope="col">
              <span className="sr-only">Edit</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {batches.items.length === 0 ? (
            <tr>
              <td colSpan={4} className="text-ink-muted">
                No one matches.
              </td>
            </tr>
          ) : (
            batches.items.map((person) => (
              <tr key={person.id}>
                <td>
                  {person.display_name ? (
                    <>
                      <span className="font-medium text-ink">{person.display_name}</span>
                      <span className="block text-xs text-ink-muted">{person.email}</span>
                    </>
                  ) : (
                    <span className="font-medium text-ink">{person.email}</span>
                  )}
                  {person.active ? null : <span className="badge ml-2">Inactive</span>}
                  {person.creatorMatch ? <span className="badge badge-core ml-2">Possible Creator match</span> : null}
                </td>
                <td className="text-sm">{ROLE_WORD[person.role]}</td>
                <td>
                  {person.changes.length === 0 ? (
                    <span className="text-sm text-ink-muted">Role defaults</span>
                  ) : (
                    <span className="flex flex-wrap gap-1">
                      {person.changes.map((change) => (
                        <span key={change.capability} className={change.effect === "add" ? "badge badge-core" : "badge"}>
                          {change.effect === "add" ? "+ " : "− "}
                          {CAPABILITY_INFO[change.capability].label}
                        </span>
                      ))}
                    </span>
                  )}
                </td>
                <td className="text-right">
                  <Link href={`/admin/access/${person.id}`} prefetch={true} className="btn btn-secondary btn-sm" aria-label={`Edit access for ${person.email}`}>
                    Edit access
                  </Link>
                </td>
              </tr>
            ))
          )}
        </tbody>
      </table>
      <ScreenBatchFooter
        hasMore={batches.hasMore}
        loading={batches.loading}
        failed={batches.failed}
        onRetry={() => void batches.retry()}
        sentinelRef={batches.sentinelRef}
        noun="people"
      />
    </div>
  );
}
