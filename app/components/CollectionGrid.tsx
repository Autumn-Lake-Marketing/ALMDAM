"use client";

import { useCallback, type RefObject } from "react";
import { Images } from "lucide-react";
import { AssetCard, type CardAsset } from "@/app/components/library/AssetCard";
import { useScreenBatches } from "@/app/components/useScreenBatches";
import { PHOTO_GRID_CLASS } from "@/app/components/library/density";
import { EmptyState } from "@/app/components/ui/EmptyState";

const noToggle = () => undefined;

/**
 * A collection's files as Library cards (same thumbnail size and quick actions), drawn as Shelves
 * cards with a caption (redesign mix). A screen at a time like the Library: the page sends the
 * first 100, and the next batch comes from `batchUrl` about two screens before the end.
 */
export function CollectionGrid({
  assets,
  quickActions,
  expiryEnabled,
  accessRequests,
  canUseExpired,
  emptyAction,
  canCollect = true,
  peekApprover = true,
  canDownloadFiles = true,
  hasMore = false,
  batchUrl,
}: {
  assets: CardAsset[];
  /** More files than the first batch (`GET batchUrl?offset=&limit=` answers `{ assets, hasMore }`). */
  hasMore?: boolean;
  batchUrl?: string;
  quickActions: boolean;
  expiryEnabled: boolean;
  accessRequests: boolean;
  canUseExpired: boolean;
  emptyAction?: { href: string; label: string };
  /** Add to collection on each card: only for people who may add files to some collection. */
  canCollect?: boolean;
  /** The file page's loading view draws staff look-alike buttons. */
  peekApprover?: boolean;
  /** Download on each card (a Guest at Viewer level has none; a shared file can still say yes). */
  canDownloadFiles?: boolean;
}) {
  const fetchBatch = useCallback(
    async (window: { offset: number; limit: number }, signal: AbortSignal) => {
      if (!batchUrl) return { items: [] as CardAsset[], hasMore: false };
      const res = await fetch(`${batchUrl}?offset=${window.offset}&limit=${window.limit}`, { signal });
      if (!res.ok) throw new Error(`collection files ${res.status}`);
      const data = (await res.json()) as { assets?: CardAsset[]; hasMore?: boolean };
      return { items: Array.isArray(data.assets) ? data.assets : [], hasMore: data.hasMore === true };
    },
    [batchUrl],
  );
  const batches = useScreenBatches({ initial: assets, initialHasMore: hasMore && Boolean(batchUrl), fetchBatch });
  if (assets.length === 0) {
    return (
      <EmptyState
        icon={Images}
        title="No files in this collection yet"
        description="Add files from the Library with Add to collection."
        action={emptyAction}
      />
    );
  }
  return (
    <>
    <ul className={`${PHOTO_GRID_CLASS} shelf-grid`}>
      {batches.items.map((asset) => (
        <AssetCard
          key={asset.id}
          asset={asset}
          showStatus
          canCollect={canCollect}
          peekApprover={peekApprover}
          canDownloadFiles={canDownloadFiles}
          selected={false}
          selectable={false}
          quickActions={quickActions}
          allowExpired={canUseExpired}
          expiryEnabled={expiryEnabled}
          accessRequests={accessRequests}
          onToggle={noToggle}
          caption
        />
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

/** The sentinel the next batch is asked for at, "Loading more…", or Retry. */
export function ScreenBatchFooter({
  hasMore,
  loading,
  failed,
  onRetry,
  sentinelRef,
  noun = "files",
}: {
  hasMore: boolean;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  sentinelRef: RefObject<HTMLDivElement | null>;
  /** What is being loaded ("Couldn't load more files."). */
  noun?: string;
}) {
  if (!hasMore) return null;
  return (
    <div ref={sentinelRef} className="flex min-h-10 items-center justify-center py-4 text-sm text-ink-muted" aria-live="polite">
      {failed ? (
        <span className="flex items-center gap-3">
          Couldn&apos;t load more {noun}.
          <button type="button" className="btn btn-secondary" onClick={onRetry}>
            Retry
          </button>
        </span>
      ) : loading ? (
        "Loading more…"
      ) : null}
    </div>
  );
}
