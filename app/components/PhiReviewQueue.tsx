"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useState } from "react";
import { Shield } from "lucide-react";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { PHI_CATEGORY_LABELS, isPhiCategory } from "@/lib/ai-analysis-rules";
import { ScreenBatchFooter } from "@/app/components/CollectionGrid";
import { useScreenBatches } from "@/app/components/useScreenBatches";

export type PhiQueueItem = {
  id: string;
  filename: string;
  status: string;
  categories: string[];
  reasons: string[];
};

/**
 * Review's PHI tab, a screen at a time (Nov 12, 2026 speed list, item 12): the page sends the first
 * 100 and the next batch comes from `GET /api/review/phi` about two screens ahead. A cleared flag
 * leaves the list at once.
 */
export function PhiReviewQueue({
  rows: initial,
  hasMore: initialHasMore = false,
  consumed,
}: {
  rows: PhiQueueItem[];
  hasMore?: boolean;
  /** Queue rows the first batch read (some unreadable-screen flags are left out after reading). */
  consumed?: number;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cleared, setCleared] = useState<ReadonlySet<string>>(() => new Set());
  const fetchBatch = useCallback(async (window: { offset: number; limit: number }, signal: AbortSignal) => {
    const res = await fetch(`/api/review/phi?offset=${window.offset}&limit=${window.limit}`, { signal, cache: "no-store" });
    if (!res.ok) throw new Error(`phi ${res.status}`);
    const data = (await res.json()) as { rows?: PhiQueueItem[]; hasMore?: boolean; consumed?: number };
    const items = Array.isArray(data.rows) ? data.rows : [];
    return { items, hasMore: data.hasMore === true, consumed: typeof data.consumed === "number" ? data.consumed : items.length };
  }, []);
  const batches = useScreenBatches({ initial, initialHasMore, initialConsumed: consumed, fetchBatch });
  const rows = batches.items.filter((row) => !cleared.has(row.id));

  async function act(id: string, action: "clear_phi" | "restrict") {
    setPending(id);
    setError(null);
    const res = await fetch(`/api/review/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action }),
    });
    setPending(null);
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? "Request failed.");
      return;
    }
    if (action === "clear_phi") {
      // The flag is closed: the row leaves the queue, so every later row moved up one.
      setCleared((shown) => new Set(shown).add(id));
      batches.shift(1);
    }
    router.refresh();
  }

  if (rows.length === 0 && !batches.hasMore) {
    return (
      <EmptyState
        icon={Shield}
        title="No open PHI flags"
        description="Approved and pending files with an open review flag show up here."
      />
    );
  }

  return (
    <div className="space-y-3">
      {error ? (
        <p role="alert" className="alert alert-danger">
          {error}
        </p>
      ) : null}
      <ul className="space-y-3">
        {rows.map((row) => (
          <li key={row.id} className="card flex flex-col gap-3 p-4 md:flex-row md:items-start md:justify-between">
            <div className="min-w-0 space-y-2">
              <p className="truncate font-medium text-ink">{row.filename}</p>
              <p className="text-xs capitalize text-ink-muted">{row.status}</p>
              <ul className="flex flex-wrap gap-1.5">
                {row.categories.filter(isPhiCategory).map((category) => (
                  <li key={category} className="badge">
                    {PHI_CATEGORY_LABELS[category]}
                  </li>
                ))}
              </ul>
              {row.reasons.length > 0 ? (
                <ul className="list-disc space-y-1 pl-4 text-sm text-ink-muted">
                  {row.reasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
              ) : null}
            </div>
            <div className="flex shrink-0 flex-wrap gap-2">
              <Link href={`/assets/${row.id}`} className="btn btn-secondary btn-sm">
                Open
              </Link>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={pending === row.id}
                onClick={() => act(row.id, "clear_phi")}
              >
                Clear flag (no PHI)
              </button>
              <button
                type="button"
                className="btn btn-restrict btn-sm"
                disabled={pending === row.id}
                onClick={() => act(row.id, "restrict")}
              >
                Restrict
              </button>
            </div>
          </li>
        ))}
      </ul>
      <ScreenBatchFooter
        hasMore={batches.hasMore}
        loading={batches.loading}
        failed={batches.failed}
        onRetry={() => void batches.retry()}
        sentinelRef={batches.sentinelRef}
        noun="flags"
      />
    </div>
  );
}
