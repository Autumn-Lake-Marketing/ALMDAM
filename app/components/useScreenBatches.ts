"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  LIBRARY_PREFETCH_MARGIN,
  batchHasMore,
  mergeLibraryBatch,
  nextBatchOffset,
  nextBatchWindow,
} from "@/lib/library-batches-rules";

/**
 * One batch from the server. `consumed` is how many of the server's rows it read when some were
 * left out after reading (the PHI tab); the next batch starts after those. Default: `items.length`.
 */
export type ScreenBatch<T> = { items: T[]; hasMore: boolean; consumed?: number };

/**
 * A screen at a time (lib/screen-batches-rules.ts): the page renders the first batch, and a
 * sentinel under the list asks for the next one about two screens ahead, the Library's pattern
 * (each batch starts a few files early and is merged by id). `fetchBatch` gets the window.
 * `shift(n)` moves the next offset back by n (Review: rows that left the queue moved every later
 * file up). A new `initial` (a quiet refresh) replaces the first rows and keeps the ones after it.
 */
export function useScreenBatches<T extends { id: string }>({
  initial,
  initialHasMore,
  initialConsumed,
  fetchBatch,
}: {
  initial: T[];
  initialHasMore: boolean;
  /** Server rows the first batch read, when some were left out after reading. */
  initialConsumed?: number;
  fetchBatch: (window: { offset: number; limit: number }, signal: AbortSignal) => Promise<ScreenBatch<T>>;
}) {
  const [extra, setExtra] = useState<T[]>([]);
  const [hasMore, setHasMore] = useState(initialHasMore);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  /** The next offset to ask the server for. */
  const nextRef = useRef(initialConsumed ?? initial.length);
  /** Rows that left the server's list since the request in flight started. */
  const shiftedRef = useRef(0);
  const requestRef = useRef<AbortController | null>(null);
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const fetchRef = useRef(fetchBatch);
  useEffect(() => {
    fetchRef.current = fetchBatch;
  }, [fetchBatch]);

  // A quiet refresh brings a new first batch: it replaces those rows, and the rows loaded after it
  // stay (merged by id), so the person keeps their place.
  useEffect(() => {
    nextRef.current = Math.max(nextRef.current, initialConsumed ?? initial.length);
  }, [initial, initialConsumed]);

  const items = extra.length === 0 ? initial : mergeLibraryBatch(initial, extra).items;

  /** One more batch; null when one is already on its way or it failed. */
  const fetchNext = useCallback(async (): Promise<ScreenBatch<T> | null> => {
    if (requestRef.current) return null;
    const ac = new AbortController();
    requestRef.current = ac;
    shiftedRef.current = 0;
    const window = nextBatchWindow(nextRef.current);
    try {
      const batch = await fetchRef.current({ offset: window.offset, limit: window.limit }, ac.signal);
      if (ac.signal.aborted) return null;
      const read = batch.consumed ?? batch.items.length;
      nextRef.current = Math.max(0, nextBatchOffset(window.offset, read) - shiftedRef.current);
      setExtra((shown) => mergeLibraryBatch(shown, batch.items).items);
      const more = batchHasMore(batch.hasMore, read);
      setHasMore(more);
      return { items: batch.items, hasMore: more };
    } finally {
      if (requestRef.current === ac) requestRef.current = null;
    }
  }, []);

  const loadMore = useCallback(async () => {
    setLoading(true);
    setFailed(false);
    try {
      await fetchNext();
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "AbortError")) setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [fetchNext]);

  /** Every remaining batch (Review's Approve all works on the whole upload). Returns the rows added. */
  const loadAll = useCallback(async (): Promise<T[]> => {
    const added: T[] = [];
    for (let guard = 0; guard < 200; guard += 1) {
      while (requestRef.current) await new Promise((resolve) => setTimeout(resolve, 50));
      const batch = await fetchNext();
      if (!batch) break;
      added.push(...batch.items);
      if (!batch.hasMore) break;
    }
    return added;
  }, [fetchNext]);

  const shift = useCallback((n: number) => {
    nextRef.current = Math.max(0, nextRef.current - n);
    shiftedRef.current += n;
  }, []);

  const canLoad = hasMore && !loading && !failed;
  useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || !canLoad || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: LIBRARY_PREFETCH_MARGIN },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [canLoad, loadMore, items.length]);

  return { items, hasMore, loading, failed, retry: loadMore, loadAll, shift, sentinelRef };
}
