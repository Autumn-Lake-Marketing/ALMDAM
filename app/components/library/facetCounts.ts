"use client";

import { use, useEffect, useState } from "react";
import { libraryQueryString, type LibraryQuery } from "@/lib/library-query";

export type TypeCounts = { all: number; image: number; video: number; document: number };

export type CreatorCount = { key: string; name: string; n: number };

export type FacetCounts = {
  type: TypeCounts | null;
  /** Keyed by facility id; `"null"` is Unassigned. */
  facility: Record<string, number> | null;
  /** Creators of the matching files, most files first. */
  creator: CreatorCount[] | null;
  restricted: number | null;
  /** "Only files I can fully use": how many the person can fully use, and how many are limited. */
  usable?: number | null;
  limited?: number | null;
  /** Display names for the picked Creator keys, matching the words or not. */
  creatorNames?: Record<string, string> | null;
};

export type ServerFacetPayload = {
  type: TypeCounts;
  facility: Record<string, number>;
  creator: CreatorCount[];
  restricted: number;
  usable?: number;
  limited?: number;
  creatorNames?: Record<string, string>;
};

const EMPTY: FacetCounts = { type: null, facility: null, creator: null, restricted: null, usable: null, limited: null, creatorNames: null };

function asNames(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, string> = {};
  for (const [key, name] of Object.entries(value as Record<string, unknown>)) {
    if (typeof name === "string" && name.trim()) out[key] = name;
  }
  return out;
}

function asCreators(value: unknown): CreatorCount[] | null {
  if (!Array.isArray(value)) return null;
  return value.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const item = row as Record<string, unknown>;
    if (typeof item.key !== "string" || typeof item.name !== "string") return [];
    return [{ key: item.key, name: item.name, n: Number(item.n) || 0 }];
  });
}

function asCounts(data: unknown): FacetCounts {
  if (!data || typeof data !== "object") return EMPTY;
  const row = data as {
    type?: TypeCounts;
    facility?: Record<string, number>;
    creator?: unknown;
    restricted?: number;
    usable?: number;
    limited?: number;
    creatorNames?: unknown;
  };
  return {
    type: row.type ?? null,
    facility: row.facility ?? null,
    creator: asCreators(row.creator),
    restricted: typeof row.restricted === "number" ? row.restricted : null,
    usable: typeof row.usable === "number" ? row.usable : null,
    limited: typeof row.limited === "number" ? row.limited : null,
    creatorNames: asNames(row.creatorNames),
  };
}

/** Applies filter counts that the server started with the grid, without a second request. */
export function ServerFacetSeed({
  promise,
  onCounts,
}: {
  promise: Promise<ServerFacetPayload | null>;
  onCounts: (counts: FacetCounts) => void;
}) {
  const data = use(promise);
  useEffect(() => {
    onCounts(data ? asCounts(data) : EMPTY);
  }, [data, onCounts]);
  return null;
}

/** The filter part of a query (what counts depend on): no view or page. */
export function facetKeyOf(query: LibraryQuery): string {
  return libraryQueryString({ ...query, view: "grid", page: 1 });
}

/**
 * One aggregate request for the filter counts. Counts are not derived from the current page of
 * rows. `provided` is the server result for the current filters; it skips the client request.
 * While new counts load, the last ones stay (so rows do not flicker or jump).
 */
export function useFacetCounts(query: LibraryQuery, ready: boolean, provided?: FacetCounts | null): FacetCounts {
  const [counts, setCounts] = useState<FacetCounts>(EMPTY);
  const key = facetKeyOf(query);

  useEffect(() => {
    if (!ready || provided?.type) return;
    // Asked at once, beside the grid's own request (the search itself is already debounced).
    const ac = new AbortController();
    void fetch(`/api/library/facets?${key}`, { signal: ac.signal })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("facets"))))
      .then((data: unknown) => {
        if (ac.signal.aborted) return;
        setCounts(asCounts(data));
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
      });
    return () => ac.abort();
  }, [key, provided, ready]);

  if (provided?.type) return provided;
  return counts;
}
