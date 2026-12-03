"use client";

import Link from "next/link";
import { useCallback } from "react";
import { formatScopes } from "@/lib/photo-release-rules";
import type { PhotoRelease } from "@/lib/photo-releases";
import { ScreenBatchFooter } from "@/app/components/CollectionGrid";
import { useScreenBatches } from "@/app/components/useScreenBatches";
import { ReleaseStatusPill, formatDay, subjectSummary } from "@/app/components/releases/ReleaseStatusPill";

/**
 * The Releases list, a screen at a time (Nov 12, 2026 speed list, item 12): the page renders the
 * first 100 and the next batch comes from `GET /api/releases?offset=&limit=` about two screens
 * ahead (useScreenBatches, the Library's pattern).
 */
export function ReleasesTable({
  initial,
  hasMore,
  q,
  today,
}: {
  initial: PhotoRelease[];
  hasMore: boolean;
  q: string;
  today: string;
}) {
  const fetchBatch = useCallback(
    async (window: { offset: number; limit: number }, signal: AbortSignal) => {
      const params = new URLSearchParams({ offset: String(window.offset), limit: String(window.limit) });
      if (q) params.set("q", q);
      const res = await fetch(`/api/releases?${params}`, { signal, cache: "no-store" });
      if (!res.ok) throw new Error(`releases ${res.status}`);
      const data = (await res.json()) as { releases?: PhotoRelease[]; hasMore?: boolean };
      return { items: Array.isArray(data.releases) ? data.releases : [], hasMore: data.hasMore === true };
    },
    [q],
  );
  const batches = useScreenBatches({ initial, initialHasMore: hasMore, fetchBatch });
  return (
    <>
      <div className="card overflow-x-auto">
        <table className="data-table">
          <thead>
            <tr>
              <th scope="col">People pictured</th>
              <th scope="col">Facility</th>
              <th scope="col">Signed</th>
              <th scope="col">Expires</th>
              <th scope="col">Scope</th>
              <th scope="col">Status</th>
              <th scope="col">Form</th>
              <th scope="col" className="text-right">
                Assets
              </th>
            </tr>
          </thead>
          <tbody>
            {batches.items.map((r) => (
              <tr key={r.id}>
                <td>
                  <Link href={`/releases/${r.id}`} className="font-medium text-ink hover:underline">
                    {subjectSummary(r.subjects)}
                  </Link>
                </td>
                <td>{r.facility_name ?? "—"}</td>
                <td className="tabular-nums whitespace-nowrap">{formatDay(r.signed_on)}</td>
                <td className="tabular-nums whitespace-nowrap">{r.expires_on ? formatDay(r.expires_on) : "No expiry"}</td>
                <td>{formatScopes(r.scopes)}</td>
                <td>
                  <ReleaseStatusPill release={r} status={r.status} today={today} />
                </td>
                <td>{r.has_form ? "On file" : <span className="badge">Missing</span>}</td>
                <td className="text-right tabular-nums">{r.linked_asset_count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <ScreenBatchFooter
        hasMore={batches.hasMore}
        loading={batches.loading}
        failed={batches.failed}
        onRetry={() => void batches.retry()}
        sentinelRef={batches.sentinelRef}
        noun="releases"
      />
    </>
  );
}
