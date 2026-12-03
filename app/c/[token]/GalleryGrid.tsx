"use client";

import { useCallback } from "react";
import { AssetImage } from "@/app/components/AssetPreview";
import { ScreenBatchFooter } from "@/app/components/CollectionGrid";
import { useScreenBatches } from "@/app/components/useScreenBatches";

export type GalleryFile = { id: string; filename: string; media: { grid: string } };

/** A public gallery's files, a screen at a time (the next batch from `/api/c/<token>/files`). */
export function GalleryGrid({ token, initial, hasMore }: { token: string; initial: GalleryFile[]; hasMore: boolean }) {
  const fetchBatch = useCallback(
    async (window: { offset: number; limit: number }, signal: AbortSignal) => {
      const res = await fetch(`/api/c/${encodeURIComponent(token)}/files?offset=${window.offset}&limit=${window.limit}`, { signal });
      if (!res.ok) throw new Error(`gallery files ${res.status}`);
      const data = (await res.json()) as { assets?: GalleryFile[]; hasMore?: boolean };
      return { items: Array.isArray(data.assets) ? data.assets : [], hasMore: data.hasMore === true };
    },
    [token],
  );
  const batches = useScreenBatches({ initial, initialHasMore: hasMore, fetchBatch });
  return (
    <>
      <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
        {batches.items.map((a) => (
          <li key={a.id} className="card overflow-hidden">
            <AssetImage src={a.media.grid} alt={a.filename} className="aspect-[4/3] w-full" />
            <p className="truncate border-t border-border px-3 py-2 text-xs font-medium text-ink" title={a.filename}>
              {a.filename}
            </p>
          </li>
        ))}
      </ul>
      <ScreenBatchFooter
                hasMore={batches.hasMore}
                loading={batches.loading}
                failed={batches.failed}
                onRetry={() => void batches.retry()}
                sentinelRef={batches.sentinelRef}
              />
    </>
  );
}
