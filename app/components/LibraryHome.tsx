"use client";

import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type RefObject } from "react";
import {
  Check,
  LayoutGrid,
  List,
  LoaderCircle,
  SearchX,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Upload,
  X,
} from "lucide-react";
import {
  CLEARED_LIBRARY_FILTERS,
  brandingSearchHref,
  libraryHref,
  libraryItemHrefWithReturn,
  libraryQueryString,
  librarySearchKey,
  parseLibraryQuery,
  patchLibraryQuery,
  type LibraryQuery,
} from "@/lib/library-query";
import { AssetImage, hasAlpha } from "@/app/components/AssetPreview";
import { warmAssetPage } from "@/app/components/library/assetPeek";
import { IntentLink } from "@/app/components/library/IntentLink";
import { formatFacilities } from "@/app/components/reviewEnrichment";
import { AssetCard, AssetQuickActions, cardPeekAbilities, fileExtension, type CardAsset } from "@/app/components/library/AssetCard";
import { LibrarySearch } from "@/app/components/library/LibrarySearch";
import { SearchCardTile, SeeAllBrandingTile } from "@/app/components/library/SearchCards";
import {
  consumeLibraryScroll,
  peekLibraryScroll,
  readLibraryLoaded,
  saveLibraryLoaded,
  saveLibraryScroll,
} from "@/app/components/library/scroll";
import {
  LIBRARY_BATCH_SIZE,
  LIBRARY_PREFETCH_MARGIN,
  LIBRARY_RESTORE_MAX,
  batchHasMore,
  libraryBatchQuery,
  mergeLibraryBatch,
  nextBatchOffset,
  nextBatchWindow,
  restoreLimit,
  selectAllLabel,
  shouldLoadNextBatch,
  showsEndOfList,
  uniqueById,
} from "@/lib/library-batches-rules";
import { writeHistoryUrl } from "@/app/components/library/history";
import {
  libraryHistoryStep,
  libraryStartFrom,
  type HistoryEntry,
  type LibraryHistoryEvent,
  type LibraryStart,
} from "@/lib/library-history-rules";
import { readLibrary, rememberLibrary } from "@/app/components/library/snapshot";
import {
  ServerFacetSeed,
  facetKeyOf,
  useFacetCounts,
  type FacetCounts,
  type ServerFacetPayload,
} from "@/app/components/library/facetCounts";
import { showToast } from "@/app/components/ui/ToastHost";
import { confirmDialog } from "@/app/components/ui/ConfirmDialog";
import type { DownloadPresetOption } from "@/app/components/DownloadPresetPicker";
import { PHOTO_GRID_CLASS, useCompactTiles } from "@/app/components/library/density";
import { TileSizeSlider } from "@/app/components/library/TileSizeSlider";
import { useStuck } from "@/app/components/library/useStuck";
import { Tooltip } from "@/app/components/ui/Tooltip";
import { FilterPanel, UNASSIGNED_LABEL } from "@/app/components/library/FilterPanel";
import { TypeRow, typeLabel } from "@/app/components/library/TypeRow";
import { BULK_RESULT_ID, decodeBulkResultHeader } from "@/app/components/library/bulkResult";
import { bulkAiStartLine, bulkAiToastLine } from "@/lib/bulk-ai-rerun-rules";
import { isStaleRender } from "@/app/components/ui/QuietRefresh";
import { StatusPill } from "@/app/components/ui/StatusPill";
import { ExpiryBadges } from "@/app/components/AssetExpiryCard";
import { applyCheckboxToggle, shiftFromChange, type BulkResult } from "@/lib/bulk";
import { canDownload, type AppRole } from "@/lib/auth-rules";
import { can } from "@/lib/access-grant-rules";
import { useAccess } from "@/app/components/ui/AccessContext";
import type { Facility } from "@/lib/assets";
import { creatorKeyLabel, learnCreatorNames, type CreatorNameMap } from "@/lib/creator-label-rules";
import type { LibraryCard } from "@/lib/library-card-types";

type LibraryAsset = CardAsset;

// Loaded when first needed, not with the Library (Nov 12 speed list, item 14): the bulk bar on the
// first selection, the guest access dialog when a guest asks. The bar's code is fetched while the
// page is idle, so the first selection still shows it at once.
const loadBulkBar = () => import("@/app/components/library/BulkActionBar").then((m) => m.BulkActionBar);
const BulkActionBar = dynamic(loadBulkBar, { ssr: false });
const GuestAccessDialog = dynamic(() => import("@/app/components/GuestAccessRequest").then((m) => m.GuestAccessDialog), { ssr: false });

function bulkUndoText(action: string, extra: Record<string, unknown>, count: number): string | null {
  const assets = `${count} ${count === 1 ? "asset" : "assets"}`;
  if (action === "archive") return `Archived ${assets}`;
  if (action === "add_to_collection") return `Added ${assets} to a collection`;
  if (action !== "add_tags" && action !== "remove_tags") return null;
  const tags = String(extra.tags ?? "")
    .split(",")
    .map((tag) => tag.trim())
    .filter(Boolean);
  const noun = `${tags.length} ${tags.length === 1 ? "tag" : "tags"}`;
  return action === "add_tags" ? `Added ${noun} to ${assets}` : `Removed ${noun} from ${assets}`;
}

function formatBytes(n: number): string {
  if (n < 1024 * 1024) return `${Math.max(1, Math.round(n / 1024))} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}

function Tags({ tags }: { tags: string[] }) {
  if (tags.length === 0) return null;
  return (
    <ul className="flex flex-wrap gap-1">
      {tags.map((t) => (
        <li key={t} className="badge">
          {t}
        </li>
      ))}
    </ul>
  );
}

function SkeletonGrid({ compact }: { compact: boolean }) {
  return (
    <ul className={PHOTO_GRID_CLASS} aria-hidden>
      {Array.from({ length: compact ? 24 : 12 }, (_, i) => (
        <li key={i} className="asset-skeleton aspect-square w-full" />
      ))}
    </ul>
  );
}

/** Placeholder tiles at the end of the grid while the next batch loads. */
function MoreSkeletonTiles() {
  return (
    <>
      {Array.from({ length: 8 }, (_, i) => (
        <li key={`more-${i}`} className="asset-skeleton aspect-square w-full" aria-hidden />
      ))}
    </>
  );
}

/**
 * Below the grid (infinite scroll): the sentinel that asks for the next batch, a quiet loading
 * line, Retry when a batch failed, and "That's everything" once more than one batch was shown.
 */
function MoreFooter({
  sentinelRef,
  loading,
  failed,
  listView,
  end,
  onRetry,
}: {
  sentinelRef: RefObject<HTMLDivElement | null>;
  loading: boolean;
  failed: boolean;
  listView: boolean;
  end: boolean;
  onRetry: () => void;
}) {
  return (
    <div className="mt-4">
      <div ref={sentinelRef} aria-hidden className="h-px" />
      <div role="status" aria-live="polite" className="flex min-h-8 items-center justify-center gap-2 text-sm text-ink-muted">
        {failed ? (
          <>
            <span>Couldn&apos;t load more files.</span>
            <button type="button" className="btn btn-secondary btn-sm" onClick={onRetry}>
              Retry
            </button>
          </>
        ) : loading ? (
          // The grid shows placeholder tiles; the list (and screen readers) get this line.
          <span className={`inline-flex items-center gap-1.5 text-xs ${listView ? "" : "sr-only"}`}>
            <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
            Loading more…
          </span>
        ) : end ? (
          <span className="text-xs text-ink-faint">That&apos;s everything</span>
        ) : null}
      </div>
    </div>
  );
}

function asLibraryPayload(data: unknown): {
  assets: LibraryAsset[];
  cards: LibraryCard[];
  brandingTotal: number;
  total: number;
  hasMore: boolean;
  asOf?: string | null;
} {
  if (!data || typeof data !== "object") return { assets: [], cards: [], brandingTotal: 0, total: 0, hasMore: false };
  const row = data as {
    asOf?: unknown;
    assets?: unknown;
    branding?: unknown;
    brandingTotal?: unknown;
    collections?: unknown;
    total?: unknown;
    hasMore?: unknown;
  };
  const assets = Array.isArray(row.assets) ? (row.assets as LibraryAsset[]) : [];
  const cards = [
    ...(Array.isArray(row.branding) ? (row.branding as LibraryCard[]) : []),
    ...(Array.isArray(row.collections) ? (row.collections as LibraryCard[]) : []),
  ];
  const total = typeof row.total === "number" ? row.total : assets.length;
  return {
    assets,
    cards,
    brandingTotal: typeof row.brandingTotal === "number" ? row.brandingTotal : 0,
    total,
    hasMore: row.hasMore === true,
    asOf: typeof row.asOf === "string" ? row.asOf : null,
  };
}

type Chip = { key: string; label: string; remove: Partial<LibraryQuery> };

/** A stable empty map, so "the server sent new names" is not true on every render. */
const NO_CREATOR_NAMES: CreatorNameMap = Object.freeze({});

/**
 * The query the grid shows. The Library has no Branding type any more: an old `type=core` (Back to
 * an old page) reads as no type. There are no pages either (infinite scroll, Nov 10, 2026): an old
 * `page=` link opens the first batch.
 */
function gridQuery(query: LibraryQuery): LibraryQuery {
  const typed = query.type === "core" ? { ...query, type: null } : query;
  return typed.page === 1 ? typed : { ...typed, page: 1 };
}

/** One Library grid: the search and what it found. */
type LibraryGrid = {
  query: LibraryQuery;
  assets: LibraryAsset[];
  cards: LibraryCard[];
  brandingTotal: number;
  total: number;
  hasMore: boolean;
  /** Where the next batch starts: every row the server sent for this search (lib/library-batches-rules.ts). */
  nextOffset: number;
  /** The moment the server ranked this grid for; later batches are ranked as of it. */
  asOf: string | null;
  creatorNames: CreatorNameMap;
};

/** The grid fields `rememberLibrary` keeps (LibraryHome's own props). */
type RememberedGrid = {
  initialQuery?: LibraryQuery;
  initialAssets?: LibraryAsset[];
  initialCards?: LibraryCard[];
  initialBrandingTotal?: number;
  initialTotal?: number;
  initialHasMore?: boolean;
  initialNextOffset?: number;
  initialAsOf?: string | null;
  creatorNames?: CreatorNameMap;
};

/**
 * The first grid to show (item 6, `libraryStartFrom`): the server's, or, when Next rendered an
 * older entry on Back or Forward, the address bar's search with the grid this tab last showed for
 * it, or nothing yet (fetched on mount).
 */
function startingGrid(fromProps: LibraryGrid, provisional: boolean): { grid: LibraryGrid; from: LibraryStart } {
  const urlQuery =
    typeof window === "undefined" || window.location.pathname !== "/"
      ? null
      : gridQuery(parseLibraryQuery(new URLSearchParams(window.location.search)));
  const remembered = readLibrary()?.props as RememberedGrid | undefined;
  const snapshotQuery = remembered?.initialQuery ? gridQuery(remembered.initialQuery) : null;
  const from = libraryStartFrom({
    propsKey: libraryQueryString(fromProps.query),
    urlKey: urlQuery ? libraryQueryString(urlQuery) : null,
    snapshotKey: snapshotQuery ? libraryQueryString(snapshotQuery) : null,
    provisional,
    // Infinite scroll: Back from a file keeps every batch this tab had loaded for the same search.
    propsLoaded: fromProps.assets.length,
    snapshotLoaded: remembered?.initialAssets?.length ?? 0,
  });
  if (from === "props" || !urlQuery) return { grid: fromProps, from: "props" };
  if (from === "snapshot" && remembered) {
    const shown = uniqueById(remembered.initialAssets ?? []);
    return {
      from,
      grid: {
        query: urlQuery,
        assets: shown,
        cards: remembered.initialCards ?? [],
        brandingTotal: remembered.initialBrandingTotal ?? 0,
        total: remembered.initialTotal ?? 0,
        hasMore: remembered.initialHasMore === true,
        nextOffset: Math.max(shown.length, remembered.initialNextOffset ?? 0),
        asOf: remembered.initialAsOf ?? null,
        creatorNames: { ...fromProps.creatorNames, ...(remembered.creatorNames ?? {}) },
      },
    };
  }
  return {
    from: "fetch",
    grid: {
      query: urlQuery,
      assets: [],
      cards: [],
      brandingTotal: 0,
      total: 0,
      hasMore: false,
      nextOffset: 0,
      asOf: null,
      creatorNames: fromProps.creatorNames,
    },
  };
}

/** Active filters as removable chips (F7). The words stay in the search bar, not here. */
function activeChips(
  query: LibraryQuery,
  facilities: Facility[],
  creatorName: (key: string) => string,
): Chip[] {
  const chips: Chip[] = [];
  if (query.type && query.type !== "core") {
    chips.push({ key: "type", label: typeLabel(query.type), remove: { type: null } });
  }
  for (const id of query.facilityIds) {
    const name = id === "null" ? UNASSIGNED_LABEL : (facilities.find((f) => f.id === id)?.name ?? "Unknown facility");
    chips.push({
      key: `facility:${id}`,
      label: name,
      remove: { facilityIds: query.facilityIds.filter((x) => x !== id) },
    });
  }
  for (const key of query.creatorKeys) {
    chips.push({
      key: `creator:${key}`,
      label: `By ${creatorName(key)}`,
      remove: { creatorKeys: query.creatorKeys.filter((x) => x !== key) },
    });
  }
  if (query.includeRestricted) {
    chips.push({ key: "restricted", label: "Including Restricted", remove: { includeRestricted: false } });
  }
  if (query.usableOnly) {
    chips.push({ key: "usable", label: "Only files I can fully use", remove: { usableOnly: false } });
  }
  return chips;
}

/** New results replace the old grid once this many thumbnails are ready (about the first screen). */
const PRELOAD_THUMBS = 20;
/** Longest the old grid waits for new thumbnails before swapping anyway. */
const PRELOAD_WAIT_MS = 1200;

/** Fetches and decodes thumbnails so new cards draw pictures at once instead of gray tiles. */
function preloadThumbs(srcs: string[]): Promise<void> {
  const loads = srcs.filter(Boolean).map((src) => {
    const img = new Image();
    img.decoding = "async";
    img.src = src;
    return img.decode().catch(() => {});
  });
  if (loads.length === 0) return Promise.resolve();
  return Promise.race([
    Promise.all(loads).then(() => {}),
    new Promise<void>((resolve) => window.setTimeout(resolve, PRELOAD_WAIT_MS)),
  ]);
}

/**
 * Zero results (F8): say so, name the active filters, and offer a one-click remove for each
 * (plus Clear all). The words stay in the search bar.
 */
function NoResults({
  query,
  chips,
  onRemove,
  onClear,
  action,
}: {
  query: LibraryQuery;
  chips: Chip[];
  onRemove: (chip: Chip) => void;
  onClear: () => void;
  action?: { href: string; label: string; upload?: boolean };
}) {
  const words = query.q.trim();
  const title = words ? `No results for “${words}”` : chips.length > 0 ? "No results with these filters" : "Nothing has been approved yet";
  return (
    <div className="empty-state" role="status">
      <SearchX className="h-8 w-8 text-ink-faint" aria-hidden />
      <p className="text-base font-semibold text-ink">{title}</p>
      {chips.length > 0 ? (
        <>
          <p className="text-sm text-ink-muted">
            {chips.length === 1 ? "1 filter is on:" : `${chips.length} filters are on:`}
          </p>
          <ul className="flex flex-wrap justify-center gap-1.5" aria-label="Active filters">
            {chips.map((chip) => (
              <li key={chip.key}>
                <button
                  type="button"
                  className="chip hover:border-ink-faint hover:bg-subtle"
                  onClick={() => onRemove(chip)}
                  aria-label={`Remove filter ${chip.label}`}
                >
                  {chip.label}
                  <X className="h-3 w-3 text-ink-muted" aria-hidden />
                </button>
              </li>
            ))}
            {chips.length > 1 ? (
              <li>
                <button type="button" className="btn btn-ghost btn-xs" onClick={onClear}>
                  Clear all
                </button>
              </li>
            ) : null}
          </ul>
        </>
      ) : words ? (
        <p className="text-sm text-ink-muted">Try other words.</p>
      ) : null}
      {action?.upload ? (
        <Link href={action.href} className="btn btn-primary upload-cta">
          <span className="upload-cta-icon" aria-hidden>
            <Upload />
          </span>
          {action.label}
        </Link>
      ) : action ? (
        <Link href={action.href} className="btn btn-secondary btn-sm">
          {action.label}
        </Link>
      ) : null}
    </div>
  );
}

export function LibraryHome({
  facilities,
  initialQuery,
  initialAssets,
  initialCards = [],
  initialBrandingTotal = 0,
  creatorNames = NO_CREATOR_NAMES,
  initialTotal,
  initialHasMore,
  initialNextOffset,
  initialAsOf = null,
  coreEnabled = true,
  role,
  downloadPresets,
  collections,
  bulkEnabled = true,
  aiTagging = true,
  quickActions = true,
  smartSearch = true,
  undoEnabled = true,
  canUseExpired = false,
  expiryEnabled = true,
  requestsEnabled = false,
  accessRequestsEnabled = false,
  guestRequests = false,
  facetPromise = null,
  holdFacets = false,
  provisional = false,
  renderedAt,
}: {
  facilities: Facility[];
  initialQuery: LibraryQuery;
  initialAssets: LibraryAsset[];
  /** Branding (S9) and collection (S10) cards for the first page of a search, already limited to this role. */
  initialCards?: LibraryCard[];
  /** All Branding matches, of which the Branding cards are the first few. */
  initialBrandingTotal?: number;
  /** Names for Creator keys in the URL. */
  creatorNames?: Readonly<Record<string, string>>;
  initialTotal: number;
  initialHasMore: boolean;
  /** Where the next batch starts (a remembered grid); default: the files given. */
  initialNextOffset?: number;
  /** The moment the server ranked the first batch for (later batches send it back as `as_of`). */
  initialAsOf?: string | null;
  /** Branding is on and open to this role (Viewers and up): Branding cards and See all Branding logos. */
  coreEnabled?: boolean;
  role: AppRole;
  downloadPresets: readonly DownloadPresetOption[];
  collections: readonly { id: string; name: string }[];
  bulkEnabled?: boolean;
  aiTagging?: boolean;
  quickActions?: boolean;
  /** Smart search is on: the search bar shows the AI indicator (S7). */
  smartSearch?: boolean;
  undoEnabled?: boolean;
  canUseExpired?: boolean;
  expiryEnabled?: boolean;
  requestsEnabled?: boolean;
  accessRequestsEnabled?: boolean;
  /** A Guest may ask for access to selected files (batch 10-28, item 3). */
  guestRequests?: boolean;
  /** Sidebar counts started on the server, overlapping the grid query. */
  facetPromise?: Promise<ServerFacetPayload | null> | null;
  /** Instant Back grid: do not start another facet request. */
  holdFacets?: boolean;
  /** Paint the previous grid while the server page is still streaming. */
  provisional?: boolean;
  /** Server time of this render. A grid shown from the browser cache is refreshed quietly when old. */
  renderedAt?: number;
}) {
  const router = useRouter();
  const access = useAccess(role);
  // There is no Branding type in the Library any more (the Branding page has its own search); an
  // old `type=core` reads as no type. The address bar wins over an older render Next handed back on
  // Back or Forward (item 6).
  const [start] = useState(() =>
    startingGrid(
      {
        query: gridQuery(initialQuery),
        assets: initialAssets,
        cards: initialCards,
        brandingTotal: initialBrandingTotal,
        total: initialTotal,
        hasMore: initialHasMore,
        nextOffset: Math.max(initialAssets.length, initialNextOffset ?? 0),
        asOf: initialAsOf,
        creatorNames,
      },
      provisional,
    ),
  );
  const [query, setQuery] = useState(start.grid.query);
  const [assets, setAssets] = useState(start.grid.assets);
  const [cards, setCards] = useState(start.grid.cards);
  const [brandingTotal, setBrandingTotal] = useState(start.grid.brandingTotal);
  const [totalMatching, setTotalMatching] = useState(start.grid.total);
  const [hasMore, setHasMore] = useState(start.grid.hasMore);
  // Infinite scroll (lib/library-batches-rules.ts): where the next batch starts, and its request.
  const [nextOffset, setNextOffset] = useState(start.grid.nextOffset);
  const nextOffsetRef = useRef(start.grid.nextOffset);
  const asOfRef = useRef(start.grid.asOf);
  /** The first batch's total, sent back with later batches so they do not count again. */
  const totalRef = useRef(start.grid.total);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const moreRequestRef = useRef<AbortController | null>(null);
  const moreSentinelRef = useRef<HTMLDivElement>(null);
  // How many files to show again before scrolling back (Back after a full reload), set on mount.
  const restoreTargetRef = useRef(0);
  const [draftQ, setDraftQ] = useState(start.grid.query.q);
  const [knownCreatorNames, setKnownCreatorNames] = useState<CreatorNameMap>(start.grid.creatorNames);
  // The search bar (with the type row) sticks under the staff bar (Oct 27, 2026, item 13); the
  // results toolbar sticks just below it, so its sticky top follows the search bar's height.
  const [searchBarHeight, setSearchBarHeight] = useState(0);
  const { stickyRef: searchBarRef, sentinelRef: searchSentinelRef, stuck: searchStuck } = useStuck<HTMLDivElement>();
  const { stickyRef: toolbarRef, sentinelRef: toolbarSentinelRef, stuck: toolbarStuck } = useStuck<HTMLDivElement>(searchBarHeight);
  const [busy, setBusy] = useState(start.from === "fetch");
  // No results belong to the query yet while the first grid is fetched.
  const [resultsKey, setResultsKey] = useState(() => (start.from === "fetch" ? "" : librarySearchKey(start.grid.query)));
  // A saved scroll position waiting for a fetched grid to draw.
  const pendingScrollRef = useRef<number | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const compact = useCompactTiles();
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  /** Guests: the selected files they are asking access to (batch 10-28, item 3). */
  const [guestAsk, setGuestAsk] = useState<string[] | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [bulkError, setBulkError] = useState<string | null>(null);
  const [bulkResult, setBulkResult] = useState<BulkResult | null>(null);
  const [bulkResultAction, setBulkResultAction] = useState<string | null>(null);
  const anchorRef = useRef<string | null>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const queryRef = useRef(query);
  // The search the page opened with. Its first fetch is decided from `start` (skipped, quiet, or a
  // restore), the same way however often the effect runs for it (React runs effects twice in
  // development); once the search changes, it is null and every search is fetched from the start.
  const firstSearchRef = useRef<string | null>(librarySearchKey(start.grid.query));
  const drawerRef = useRef<HTMLDivElement>(null);
  const filtersButtonRef = useRef<HTMLButtonElement>(null);
  const snapshotRef = useRef({
    query,
    assets,
    cards,
    brandingTotal,
    creatorNames: knownCreatorNames,
    totalMatching,
    hasMore,
    nextOffset,
    facilities,
    coreEnabled,
    role,
    downloadPresets,
    collections,
    bulkEnabled,
    aiTagging,
    quickActions,
    smartSearch,
    undoEnabled,
    canUseExpired,
    expiryEnabled,
    requestsEnabled,
    accessRequestsEnabled,
    guestRequests,
  });
  // The bulk bar's code, fetched once the page is idle (it mounts on the first selection).
  useEffect(() => {
    if (!bulkEnabled) return;
    const warm = () => void loadBulkBar().catch(() => undefined);
    if (typeof window.requestIdleCallback === "function") {
      const handle = window.requestIdleCallback(warm, { timeout: 4000 });
      return () => window.cancelIdleCallback(handle);
    }
    const timer = window.setTimeout(warm, 1500);
    return () => window.clearTimeout(timer);
  }, [bulkEnabled]);
  useEffect(() => {
    snapshotRef.current = {
      query,
      assets,
      cards,
      brandingTotal,
      creatorNames: knownCreatorNames,
      totalMatching,
      hasMore,
      nextOffset,
      facilities,
      coreEnabled,
      role,
      downloadPresets,
      collections,
      bulkEnabled,
      aiTagging,
      quickActions,
      smartSearch,
      undoEnabled,
      canUseExpired,
      expiryEnabled,
      requestsEnabled,
      accessRequestsEnabled,
      guestRequests,
    };
  });

  useLayoutEffect(() => {
    const key = libraryQueryString(start.grid.query);
    // An old `page=` link shows the first batch; take the page off the address too.
    if (!provisional && window.location.pathname === "/" && new URLSearchParams(window.location.search).has("page")) {
      writeHistoryUrl(libraryHref(start.grid.query), "replace");
    }
    const y = provisional ? peekLibraryScroll(key) : consumeLibraryScroll(key);
    if (y != null) {
      // Back after a full reload: the grid in memory is gone, so the files that were loaded are
      // fetched again in one request (the first fetch below) before scrolling back.
      const loaded = provisional ? 0 : readLibraryLoaded(key);
      if (start.from === "fetch" || (loaded > start.grid.nextOffset && start.grid.hasMore)) {
        restoreTargetRef.current = loaded;
        pendingScrollRef.current = y;
      } else window.scrollTo(0, y);
    }
    return () => {
      const view = snapshotRef.current;
      saveLibraryScroll(libraryQueryString(view.query));
      saveLibraryLoaded(libraryQueryString(view.query), view.nextOffset);
      if (provisional) return;
      rememberLibrary({
        facilities: view.facilities,
        initialQuery: view.query,
        initialAssets: view.assets,
        initialCards: view.cards,
        initialBrandingTotal: view.brandingTotal,
        creatorNames: view.creatorNames,
        initialTotal: view.totalMatching,
        initialHasMore: view.hasMore,
        initialNextOffset: view.nextOffset,
        initialAsOf: asOfRef.current,
        coreEnabled: view.coreEnabled,
        role: view.role,
        downloadPresets: view.downloadPresets,
        collections: view.collections,
        bulkEnabled: view.bulkEnabled,
        aiTagging: view.aiTagging,
        quickActions: view.quickActions,
        smartSearch: view.smartSearch,
        undoEnabled: view.undoEnabled,
        canUseExpired: view.canUseExpired,
        expiryEnabled: view.expiryEnabled,
        requestsEnabled: view.requestsEnabled,
        accessRequestsEnabled: view.accessRequestsEnabled,
        guestRequests: view.guestRequests,
      });
    };
  }, [start, provisional]);

  // Browser history (item 7, lib/library-history-rules.ts): the words and filters live in the URL,
  // one history entry per search. Typing writes one "draft" entry (pushed, then replaced),
  // submitting settles it, filters push, and Back or Forward restore the page from the URL (onPop).
  const historyEntryRef = useRef<HistoryEntry>("settled");

  // Only refs and state setters inside, so one function serves every render (and the typing effect).
  const commitQuery = useCallback((next: LibraryQuery, event: LibraryHistoryEvent) => {
    queryRef.current = next;
    anchorRef.current = null;
    setQuery(next);
    const href = libraryHref(next);
    const changed = href !== `${window.location.pathname}${window.location.search}`;
    const step = libraryHistoryStep(historyEntryRef.current, event, changed);
    historyEntryRef.current = step.entry;
    if (step.write) writeHistoryUrl(href, step.write);
  }, []);

  /** A filter, type, view, or page change (pushes), or submitted words (settles the draft). */
  const apply = (patch: Partial<LibraryQuery>, event: "filter" | "submit" = "filter") => {
    commitQuery(patchLibraryQuery(queryRef.current, { q: draftQ.trim(), ...patch }), event);
  };

  /** Runs the words as a search the person settled on (Enter, the Search button, or a suggestion). */
  function submitWords(words: string) {
    apply({ q: words.trim() }, "submit");
  }

  useEffect(() => {
    function onPop() {
      const next = gridQuery(parseLibraryQuery(new URLSearchParams(window.location.search)));
      queryRef.current = next;
      anchorRef.current = null;
      historyEntryRef.current = libraryHistoryStep(historyEntryRef.current, "pop", false).entry;
      setQuery(next);
      setDraftQ(next.q);
    }
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      const nextQ = draftQ.trim();
      if (nextQ === queryRef.current.q) return;
      commitQuery(patchLibraryQuery(queryRef.current, { q: nextQ }), "typing");
    }, 250);
    return () => clearTimeout(t);
  }, [draftQ, commitQuery]);

  // The search's identity without the view: switching Grid and List draws the files already
  // loaded the other way, with no fetch, no dimming, and no jump to the top.
  const queryKey = librarySearchKey(query);
  const requestKey = queryKey;

  /** A fresh grid from offset 0 (a new search, a refresh, or a reload after a bulk change). */
  function replaceGrid(payload: ReturnType<typeof asLibraryPayload>) {
    moreRequestRef.current?.abort();
    moreRequestRef.current = null;
    setLoadingMore(false);
    setLoadFailed(false);
    const received = payload.assets.length;
    nextOffsetRef.current = received;
    asOfRef.current = payload.asOf ?? null;
    totalRef.current = payload.total;
    setNextOffset(received);
    setAssets(uniqueById(payload.assets));
    setCards(payload.cards);
    setBrandingTotal(payload.brandingTotal);
    setTotalMatching(payload.total);
    setHasMore(batchHasMore(payload.hasMore, received));
  }

  useEffect(() => {
    // The first render already has this query's results. When they came out of the browser
    // cache and are old, fetch them again without dimming the grid.
    let quiet = false;
    // A new search starts again from the first batch (infinite scroll).
    let limit = LIBRARY_BATCH_SIZE;
    if (firstSearchRef.current !== requestKey) firstSearchRef.current = null;
    if (firstSearchRef.current !== null) {
      // Files to show again: every batch the grid already has, or the count saved for Back.
      const restore = Math.max(start.grid.nextOffset, restoreTargetRef.current);
      if (start.from === "props") {
        const stale = !provisional && renderedAt !== undefined && isStaleRender(renderedAt);
        if (provisional || (!stale && restoreTargetRef.current <= start.grid.nextOffset)) return;
        quiet = true;
        limit = restoreLimit(restore);
      } else if (start.from === "snapshot") {
        // Back to a search Next rendered from an older entry (item 6), or with more batches loaded
        // than the server's first one: the grid this tab last showed is refreshed quietly, unless
        // it is more than one request can bring back (it stays as it is).
        if (start.grid.nextOffset > LIBRARY_RESTORE_MAX) return;
        quiet = true;
        limit = restoreLimit(restore);
      } else {
        // With no grid in memory, the address bar's search is fetched.
        limit = restoreLimit(restoreTargetRef.current);
      }
    }
    const ac = new AbortController();
    // The batch being added to the old grid is no longer wanted.
    moreRequestRef.current?.abort();
    setBusy(!quiet);
    void fetch(`/api/library?${libraryBatchQuery(requestKey, { offset: 0, limit })}`, { signal: ac.signal })
      .then((res) => {
        if (!res.ok) throw new Error(`library ${res.status}`);
        return res.json();
      })
      .then(async (data: unknown) => {
        const payload = asLibraryPayload(data);
        // Old results stay on screen until the first new thumbnails are ready (or briefly time out).
        await preloadThumbs(payload.assets.slice(0, PRELOAD_THUMBS).map((asset) => asset.media.grid));
        if (ac.signal.aborted) return;
        replaceGrid(payload);
        setResultsKey(queryKey);
        // A new search or filter starts at the top of its results; a quiet refresh or Back keeps the place.
        if (!quiet && pendingScrollRef.current == null && window.scrollY > 0) window.scrollTo(0, 0);
      })
      .catch((err: unknown) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (quiet) {
          // The grid on screen stays; a restore that failed gives up on the saved place, so the
          // sentinel can load more again.
          pendingScrollRef.current = null;
          restoreTargetRef.current = 0;
          return;
        }
        replaceGrid({ assets: [], cards: [], brandingTotal: 0, total: 0, hasMore: false });
        setResultsKey(queryKey);
      })
      .finally(() => {
        if (!ac.signal.aborted && !quiet) setBusy(false);
      });
    return () => ac.abort();
    // `provisional`, `renderedAt`, and `start` only matter for the first run, which reads them directly.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey, queryKey]);

  // A fetched first grid (item 6), or the files loaded again for Back, gets the saved scroll
  // position once it has drawn.
  useLayoutEffect(() => {
    if (pendingScrollRef.current == null || resultsKey !== queryKey || busy) return;
    if (restoreTargetRef.current > 0 && assets.length < Math.min(restoreTargetRef.current, LIBRARY_RESTORE_MAX) && hasMore) return;
    window.scrollTo(0, pendingScrollRef.current);
    pendingScrollRef.current = null;
    restoreTargetRef.current = 0;
  }, [resultsKey, queryKey, busy, assets.length, hasMore]);

  /** The next batch: asked for when the end of the grid comes within about two screens. */
  const loadMore = useCallback(async () => {
    if (moreRequestRef.current) return;
    const ac = new AbortController();
    moreRequestRef.current = ac;
    const base = nextOffsetRef.current;
    // A few files before the end too, ranked as of the first batch, so nothing is skipped.
    const batch = nextBatchWindow(base, asOfRef.current, totalRef.current);
    const key = librarySearchKey(queryRef.current);
    setLoadingMore(true);
    setLoadFailed(false);
    try {
      const res = await fetch(`/api/library?${libraryBatchQuery(key, batch)}`, { signal: ac.signal });
      if (!res.ok) throw new Error(`library ${res.status}`);
      const payload = asLibraryPayload(await res.json());
      // A new search, a reload, or a refresh replaced the grid meanwhile: this batch is not for it.
      if (ac.signal.aborted || key !== librarySearchKey(queryRef.current) || base !== nextOffsetRef.current) return;
      const received = payload.assets.length;
      nextOffsetRef.current = Math.max(base, nextBatchOffset(batch.offset, received));
      setNextOffset(nextOffsetRef.current);
      setAssets((shown) => mergeLibraryBatch(shown, payload.assets).items);
      setTotalMatching(payload.total);
      setHasMore(batchHasMore(payload.hasMore, received));
    } catch (err: unknown) {
      if (!ac.signal.aborted && !(err instanceof DOMException && err.name === "AbortError")) setLoadFailed(true);
    } finally {
      if (moreRequestRef.current === ac) {
        moreRequestRef.current = null;
        setLoadingMore(false);
      }
    }
  }, []);

  const canLoadMore = shouldLoadNextBatch({
    hasMore,
    loading: loadingMore,
    failed: loadFailed,
    busy: busy || resultsKey !== queryKey,
  });
  // A sentinel below the grid, watched about two screens ahead (LIBRARY_PREFETCH_MARGIN). It is
  // watched again after every batch, so a screen that still reaches it asks for the next one.
  useEffect(() => {
    const sentinel = moreSentinelRef.current;
    if (!sentinel || !canLoadMore || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        // Not while the grid waits to scroll back to a saved place (that grid is still filling).
        if (pendingScrollRef.current == null && entries.some((entry) => entry.isIntersecting)) void loadMore();
      },
      { rootMargin: LIBRARY_PREFETCH_MARGIN },
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [canLoadMore, loadMore, assets.length, query.view]);

  useLayoutEffect(() => {
    const bar = searchBarRef.current;
    if (!bar || typeof ResizeObserver === "undefined") return;
    const measure = () => setSearchBarHeight(Math.round(bar.getBoundingClientRect().height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    return () => observer.disconnect();
  }, [searchBarRef]);

  useEffect(() => {
    if (!drawerOpen) return;
    const trigger = filtersButtonRef.current;
    drawerRef.current?.focus();
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") setDrawerOpen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      trigger?.focus();
    };
  }, [drawerOpen]);

  const [trackedQuery, setTrackedQuery] = useState(queryKey);
  if (trackedQuery !== queryKey) {
    setTrackedQuery(queryKey);
    setSelected(new Set());
    setBulkError(null);
    setBulkResult(null);
  }

  const pageIds = useMemo(() => assets.map((asset) => asset.id), [assets]);
  const allSelected = pageIds.length > 0 && pageIds.every((id) => selected.has(id));
  const someSelected = pageIds.some((id) => selected.has(id));
  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someSelected && !allSelected;
  }, [someSelected, allSelected]);

  // Computed from the rendered selection so the state updater has no ref side effect.
  function toggleAsset(id: string, shiftKey: boolean) {
    const applied = applyCheckboxToggle(selected, pageIds, anchorRef.current, id, shiftKey);
    anchorRef.current = applied.anchorId;
    setSelected(applied.next);
  }

  function togglePage(on: boolean) {
    setSelected(on ? new Set(pageIds) : new Set());
    anchorRef.current = on ? (pageIds[0] ?? null) : null;
  }

  async function undoBulk(batchId: string) {
    const res = await fetch("/api/assets/bulk/undo", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ batch_id: batchId }),
    });
    const data = (await res.json().catch(() => ({}))) as BulkResult & { error?: string };
    if (!res.ok && !Array.isArray(data.ok)) {
      showToast({ text: data.error ?? "Could not undo that change." });
      return;
    }
    const ok = Array.isArray(data.ok) ? data.ok.length : 0;
    const failed = Array.isArray(data.failed) ? data.failed.length : 0;
    showToast({
      text: failed > 0 ? `Undid ${ok}. ${failed} could not be reversed.` : `Undid ${ok}.`,
    });
    await reloadLibrary();
    router.refresh();
  }

  function clearSelection() {
    setSelected(new Set());
    anchorRef.current = null;
    setBulkError(null);
    setBulkResult(null);
  }

  useEffect(() => {
    function onClearSelection() {
      setSelected(new Set());
      anchorRef.current = null;
    }
    window.addEventListener("almdam-clear-selection", onClearSelection);
    return () => window.removeEventListener("almdam-clear-selection", onClearSelection);
  }, []);

  async function reloadLibrary() {
    // Every file loaded so far, again in one request, so the place in the grid stays.
    const limit = restoreLimit(nextOffsetRef.current);
    const res = await fetch(`/api/library?${libraryBatchQuery(libraryQueryString(queryRef.current), { offset: 0, limit })}`);
    if (!res.ok) return;
    const payload = asLibraryPayload(await res.json());
    replaceGrid(payload);
    const alive = new Set(payload.assets.map((asset) => asset.id));
    setSelected((current) => new Set([...current].filter((id) => alive.has(id))));
  }

  async function runBulk(action: string, extra: Record<string, unknown>, download = false) {
    const ids = [...selected];
    if (ids.length === 0) return;
    setBulkBusy(true);
    setBulkError(null);
    setBulkResultAction(action);
    // Re-run AI tags reads every file again, which takes a while: say so at once.
    if (action === "ai_tags") showToast({ text: bulkAiStartLine(ids.length), ttlMs: 300_000 });
    try {
      const res = await fetch("/api/assets/bulk", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, ids, ...extra }),
      });
      const type = res.headers.get("content-type") ?? "";
      if (download && type.includes("application/zip")) {
        const header = res.headers.get("x-bulk-result");
        const parsed = header ? decodeBulkResultHeader(header) : null;
        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        const disposition = res.headers.get("content-disposition") ?? "";
        const named = disposition.match(/filename="([^"]+)"/);
        link.href = url;
        link.download = named?.[1] ?? "almdam-download.zip";
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        if (parsed) setBulkResult(parsed);
        else setBulkError("The zip downloaded. The skip report was missing from the response.");
        return;
      }
      const data = (await res.json().catch(() => ({}))) as BulkResult & { error?: string; batch_id?: string };
      const result: BulkResult = {
        ok: Array.isArray(data.ok) ? data.ok : [],
        failed: Array.isArray(data.failed) ? data.failed : [],
        ...(Array.isArray(data.separate) && data.separate.length > 0 ? { separate: data.separate } : {}),
        ...(Array.isArray(data.queued) && data.queued.length > 0 ? { queued: data.queued } : {}),
      };
      if (action === "ai_tags") {
        if (!res.ok && result.failed.length === 0) {
          showToast({ text: data.error ?? "Re-run AI tags failed.", tone: "danger" });
        } else {
          const notChanged = result.failed.length;
          showToast({
            text: bulkAiToastLine({ updated: result.ok.length, notChanged, queued: result.queued?.length ?? 0 }),
            ...(notChanged > 0
              ? {
                  actionLabel: "See why",
                  ttlMs: 8000,
                  action: () => {
                    const panel = document.getElementById(BULK_RESULT_ID);
                    panel?.scrollIntoView({ block: "nearest" });
                    panel?.focus();
                  },
                }
              : {}),
          });
        }
      }
      if (!res.ok && result.failed.length === 0 && !result.separate) {
        setBulkResult(null);
        setBulkError(data.error ?? "That bulk action failed.");
        return;
      }
      setBulkError(data.error ?? null);
      setBulkResult(result.ok.length === 0 && result.failed.length === 0 && !result.separate && data.error ? null : result);
      if (result.ok.length > 0 && !download) {
        setSelected((current) => {
          const next = new Set(current);
          for (const id of result.ok) next.delete(id);
          return next;
        });
        await reloadLibrary();
        // Drops file pages prefetched on hover, so opening a changed file shows the change.
        router.refresh();
        const batchId = typeof data.batch_id === "string" ? data.batch_id : "";
        const undoText = undoEnabled ? bulkUndoText(action, extra, result.ok.length) : null;
        if (batchId && undoText) {
          showToast({
            text: undoText,
            actionLabel: "Undo",
            ttlMs: 15_000,
            action: () => {
              void undoBulk(batchId);
            },
          });
        }
      }
    } catch {
      setBulkError("That bulk action failed.");
      if (action === "ai_tags") showToast({ text: "Re-run AI tags stopped before ALMDAM answered.", tone: "danger" });
    } finally {
      setBulkBusy(false);
    }
  }

  const [serverFacets, setServerFacets] = useState<FacetCounts | null>(null);
  const acceptServerFacets = useCallback((next: FacetCounts) => setServerFacets(next), []);
  const facetKey = facetKeyOf(query);
  const initialFacetKey = facetKeyOf(initialQuery);
  const providedFacets = serverFacets && facetKey === initialFacetKey ? serverFacets : null;
  const waitingForFacets = Boolean(facetPromise) && !holdFacets && serverFacets == null && facetKey === initialFacetKey;
  const counts = useFacetCounts(
    query,
    // In parallel with the grid's request, not after it: the counts no longer wait for the grid.
    !holdFacets && !waitingForFacets,
    providedFacets,
  );
  // Creator display names, kept once learned: a picked creator's chip and checkbox keep the name
  // when a new search matches none of their files (the key is an email; it is never shown).
  const [namesFrom, setNamesFrom] = useState<{ counts: FacetCounts; server: CreatorNameMap } | null>(null);
  if (namesFrom?.counts !== counts || namesFrom?.server !== creatorNames) {
    setNamesFrom({ counts, server: creatorNames });
    const next = learnCreatorNames(learnCreatorNames(knownCreatorNames, { creatorNames }), counts);
    if (next !== knownCreatorNames) setKnownCreatorNames(next);
  }
  const creatorName = (key: string) => creatorKeyLabel(key, knownCreatorNames);
  const chips = activeChips(query, facilities, creatorName);
  const filtered = chips.length > 0;
  // Add to collection: the server sent only the collections this person may add files to
  // (lib/collection-access-rules.ts), and the route checks again.
  const canCollect = collections.length > 0;
  // The file page's loading view draws the staff look-alike buttons for people who manage collections.
  const peekApprover = can(access, "collections");
  const total = totalMatching;
  const applyPush = (patch: Partial<LibraryQuery>) => apply(patch, "filter");
  const libraryQuery = libraryQueryString(query);
  // Branding and collection cards belong to the search that produced them (page 1 only).
  const shownCards = resultsKey === queryKey && query.page === 1 ? cards : [];
  const brandingShown = shownCards.filter((card) => card.kind === "branding").length;
  const moreBranding = coreEnabled && brandingTotal > brandingShown && brandingShown > 0;
  // "See all Branding logos" opens the Branding page with the same words.
  const seeAllBrandingHref = brandingSearchHref(query.q);
  const nothing = assets.length === 0 && shownCards.length === 0;
  // "12 assets · 3 Branding · 1 collection": files first, then the extra cards a search found.
  const collectionCount = shownCards.filter((card) => card.kind === "collection").length;
  const resultParts: { n: number; noun: string }[] = [
    ...(total > 0 || shownCards.length === 0 ? [{ n: total, noun: total === 1 ? "asset" : "assets" }] : []),
    ...(brandingShown > 0 ? [{ n: brandingTotal, noun: "Branding" }] : []),
    ...(collectionCount > 0 ? [{ n: collectionCount, noun: collectionCount === 1 ? "collection" : "collections" }] : []),
  ];

  /** Clear all (F6): every filter, Type and Facility included; the words stay. */
  function clearFilters() {
    apply(CLEARED_LIBRARY_FILTERS, "filter");
  }

  function removeChip(chip: Chip) {
    apply(chip.remove, "filter");
  }

  const panel = (
    <FilterPanel
      query={query}
      facilities={facilities}
      counts={counts}
      creatorNames={knownCreatorNames}
      apply={applyPush}
      activeCount={chips.length}
      onClearAll={clearFilters}
    />
  );

  const searchCards = (
    <>
      {shownCards.map((card) => (
        <SearchCardTile key={`${card.kind}:${card.id}`} card={card} libraryQuery={libraryQuery} />
      ))}
      {moreBranding ? <SeeAllBrandingTile href={seeAllBrandingHref} /> : null}
    </>
  );

  return (
    <div className="library-root" style={{ "--library-search-h": `${searchBarHeight}px` } as CSSProperties}>
      {facetPromise && !holdFacets ? (
        <Suspense fallback={null}>
          <ServerFacetSeed promise={facetPromise} onCounts={acceptServerFacets} />
        </Suspense>
      ) : null}
      {/* No visible page title (batch 10-29b, item 4): the Library tab says where you are. */}
      <h1 className="sr-only">Library</h1>
      {/* The type row and the search bar stay under the staff bar while the results scroll (item 13). */}
      <div ref={searchSentinelRef} aria-hidden />
      <div
        ref={searchBarRef}
        className="library-search-sticky mb-3"
        data-stuck={searchStuck && !toolbarStuck ? "true" : "false"}
      >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <TypeRow type={query.type} counts={counts} onPick={(type) => applyPush({ type })} />
        {/* With no page title (item 4), the request buttons share the type row's line. */}
        {requestsEnabled ? (
          <div className="flex flex-wrap gap-2">
            <Link href="/requests/mine" className="btn btn-secondary btn-sm">
              My requests
            </Link>
            <Link href="/requests/new" className="btn btn-primary btn-sm">
              Request an asset
            </Link>
          </div>
        ) : guestRequests ? (
          // Guests follow their access requests here (batch 10-28, item 3).
          <Link href="/requests/mine" className="btn btn-secondary btn-sm">
            My access requests
          </Link>
        ) : null}
      </div>

      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          submitWords(draftQ);
        }}
      >
        <LibrarySearch
          value={draftQ}
          smart={smartSearch}
          onType={setDraftQ}
          onSubmit={() => submitWords(draftQ)}
          onPick={(text) => {
            setDraftQ(text);
            submitWords(text);
          }}
        />
      </form>
      </div>

      <div className="grid gap-6 lg:grid-cols-[12.5rem_minmax(0,1fr)]">
        <aside
          aria-label="Filters"
          className="hidden lg:sticky lg:top-[calc(var(--header-h)+var(--library-search-h,0px)+0.5rem)] lg:block lg:max-h-[calc(100vh-var(--header-h)-var(--library-search-h,0px)-1rem)] lg:self-start lg:overflow-y-auto lg:pr-1"
        >
          <h2 className="sr-only">Filters</h2>
          {panel}
        </aside>

        <div className="min-w-0" data-tile-scope>
          {/* Once scrolled past, the results toolbar (count, Select all, size, Grid / List) sticks under the staff bar (item 4). */}
          <div ref={toolbarSentinelRef} aria-hidden />
          <div ref={toolbarRef} className="results-toolbar mb-3 flex flex-wrap items-center gap-2" data-stuck={toolbarStuck ? "true" : "false"}>
            <button
              ref={filtersButtonRef}
              type="button"
              onClick={() => setDrawerOpen(true)}
              className="btn btn-secondary btn-sm lg:hidden"
              aria-haspopup="dialog"
              aria-expanded={drawerOpen}
            >
              <SlidersHorizontal aria-hidden />
              Filters
              {filtered ? (
                <span className="badge border-primary bg-primary py-0 font-semibold text-on-primary" aria-label={`${chips.length} on`}>
                  {chips.length}
                </span>
              ) : null}
            </button>
            <p className="flex items-center gap-2 text-sm text-ink-muted" aria-live="polite">
              <span>
                {resultParts.map((part, index) => (
                  <span key={part.noun}>
                    {index > 0 ? " · " : null}
                    <span className="font-semibold text-ink tabular-nums">{part.n.toLocaleString()}</span> {part.noun}
                  </span>
                ))}
              </span>
              {busy ? (
                <span className="inline-flex items-center gap-1 text-xs">
                  <LoaderCircle className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  Updating…
                </span>
              ) : null}
            </p>
            {!bulkEnabled || !(filtered || query.q) || assets.length === 0 ? null : (
              <label className="mr-auto inline-flex cursor-pointer items-center gap-2 text-sm font-medium text-ink">
                <input
                  ref={selectAllRef}
                  type="checkbox"
                  className="h-4 w-4"
                  checked={allSelected}
                  disabled={pageIds.length === 0}
                  aria-label={selectAllLabel(pageIds.length, total)}
                  onChange={(event) => togglePage(event.target.checked)}
                />
                {/* Infinite scroll: Select all takes the files loaded so far, never ones not loaded yet. */}
                {selectAllLabel(pageIds.length, total)}
              </label>
            )}
            {!bulkEnabled || !(filtered || query.q) || assets.length === 0 ? <span className="mr-auto" /> : null}
            {query.view === "grid" ? <TileSizeSlider /> : null}
            <div className="segmented" role="group" aria-label="View">
              <Tooltip label="Grid view">
                <button type="button" aria-pressed={query.view === "grid"} onClick={() => apply({ view: "grid" }, "filter")}>
                  <LayoutGrid aria-hidden />
                </button>
              </Tooltip>
              <Tooltip label="List view">
                <button type="button" aria-pressed={query.view === "list"} onClick={() => apply({ view: "list" }, "filter")}>
                  <List aria-hidden />
                </button>
              </Tooltip>
            </div>
          </div>

          <div className="layout-reveal mb-1" data-open={filtered ? "true" : "false"}>
            <div>
              <ul className="flex flex-wrap items-center gap-1.5 pb-3" aria-label="Active filters">
                {chips.map((chip) => (
                  <li key={chip.key}>
                    <span className="chip chip-active">
                      {chip.label}
                      <Tooltip label="Remove filter" ariaLabel={`Remove filter ${chip.label}`}>
                        <button
                          type="button"
                          onClick={() => removeChip(chip)}
                          className="chip-remove flex h-5 w-5 items-center justify-center rounded-full"
                        >
                          <X className="h-3 w-3" aria-hidden />
                        </button>
                      </Tooltip>
                    </span>
                  </li>
                ))}
                {filtered ? (
                  // Clear all lives at the top of the filter panel; below lg the panel is behind the
                  // Filters button, so the row ends with its own Clear all.
                  <li className="lg:hidden">
                    <button type="button" onClick={clearFilters} className="chip chip-clear">
                      Clear all
                    </button>
                  </li>
                ) : null}
              </ul>
            </div>
          </div>

          <div className={`transition-opacity duration-150 ${busy && total > 0 ? "opacity-60" : ""}`} aria-busy={busy}>
            {busy && total === 0 && shownCards.length === 0 ? (
              <SkeletonGrid compact={compact} />
            ) : nothing ? (
              <NoResults
                query={query}
                chips={chips}
                onRemove={removeChip}
                onClear={clearFilters}
                action={
                  requestsEnabled && query.q.trim()
                    ? {
                        href: `/requests/new?title=${encodeURIComponent(query.q.trim().slice(0, 160))}`,
                        label: "Can't find it? Request it",
                      }
                    : !query.q.trim() && !filtered && can(access, "upload")
                      ? { href: "/upload", label: "Upload an asset", upload: true }
                      : undefined
                }
              />
            ) : query.view === "grid" ? (
              <ul className={PHOTO_GRID_CLASS}>
                {searchCards}
                {assets.map((a, index) => (
                  <AssetCard
                    key={a.id}
                    asset={a}
                    priority={index < 8}
                    showStatus={query.includeRestricted}
                    canCollect={canCollect}
                    peekApprover={peekApprover}
                    peekAdmin={role === "admin"}
                    canDownloadFiles={canDownload(role)}
                    selected={selected.has(a.id)}
                    selectable={bulkEnabled}
                    quickActions={quickActions}
                    allowExpired={canUseExpired}
                    expiryEnabled={expiryEnabled}
                    accessRequests={accessRequestsEnabled}
                    libraryQuery={libraryQuery}
                    onToggle={toggleAsset}
                  />
                ))}
                {loadingMore ? <MoreSkeletonTiles /> : null}
              </ul>
            ) : (
              <>
              {shownCards.length > 0 ? <ul className={`${PHOTO_GRID_CLASS} mb-3`}>{searchCards}</ul> : null}
              {assets.length === 0 ? null : (
              <div className="card overflow-x-auto">
                <table className="data-table">
                  <thead>
                    <tr>
                      {bulkEnabled ? (
                        <th scope="col">
                          <span className="sr-only">Select</span>
                        </th>
                      ) : null}
                      <th scope="col">Preview</th>
                      <th scope="col">Filename</th>
                      <th scope="col">Facility</th>
                      <th scope="col">Type</th>
                      <th scope="col">Size</th>
                      <th scope="col">Status</th>
                      <th scope="col">Tags</th>
                      <th scope="col">Added</th>
                      {quickActions ? <th scope="col"><span className="sr-only">Actions</span></th> : null}
                    </tr>
                  </thead>
                  <tbody>
                    {assets.map((a) => {
                      const href = libraryItemHrefWithReturn(a, libraryQuery);
                      const warm = a.core_kit_id
                        ? undefined
                        : () =>
                            warmAssetPage(
                              a,
                              hasAlpha(a.mime_type, a.filename),
                              cardPeekAbilities(a, {
                                canDownloadFiles: canDownload(role),
                                allowExpired: canUseExpired,
                                approver: peekApprover,
                                admin: role === "admin",
                                expiryEnabled,
                                libraryQuery,
                              }),
                            );
                      return (
                      <tr
                        key={a.id}
                        data-library-card
                        tabIndex={-1}
                        className={`group outline-none data-[kbd-focus=true]:ring-2 data-[kbd-focus=true]:ring-inset data-[kbd-focus=true]:ring-primary-strong ${selected.has(a.id) ? "bg-primary-tint" : ""}`}
                      >
                        {bulkEnabled ? (
                          <td className="w-10">
                            <Tooltip label="Select" ariaLabel={`Select ${a.filename}`}>
                              <input
                                type="checkbox"
                                className="h-4 w-4"
                                data-select-asset=""
                                checked={selected.has(a.id)}
                                onClick={(event) => event.stopPropagation()}
                                onChange={(event) => toggleAsset(a.id, shiftFromChange(event))}
                              />
                            </Tooltip>
                          </td>
                        ) : null}
                        <td className="w-20">
                          <IntentLink
                            href={href}
                            className="relative block h-12 w-16 overflow-hidden rounded-md border border-border"
                            warm={warm}
                            onClick={() => saveLibraryScroll(libraryQuery)}
                          >
                            <AssetImage
                              src={a.media.grid}
                              alt=""
                              filename={a.filename}
                              className="h-12 w-16"
                            />
                            {bulkEnabled ? (
                              <span aria-hidden className="select-wash" data-on={selected.has(a.id) ? "true" : undefined}>
                                <span className="select-wash-check" data-size="sm">
                                  <Check className="h-2.5 w-2.5" strokeWidth={3.5} />
                                </span>
                              </span>
                            ) : null}
                          </IntentLink>
                        </td>
                        <td className="max-w-xs truncate font-medium">
                          <IntentLink
                            href={href}
                            className="text-ink hover:underline"
                            warm={warm}
                            onClick={() => saveLibraryScroll(libraryQuery)}
                          >
                            {a.filename}
                          </IntentLink>
                          {a.smart_match ? (
                            <span className="badge ml-2 py-0 align-middle">
                              <Sparkles className="mr-0.5 inline h-3 w-3" aria-hidden />
                              Smart match
                            </span>
                          ) : null}
                          {a.phi_open ? (
                            <span className="badge ml-2 py-0 align-middle">
                              <Shield className="mr-0.5 inline h-3 w-3" aria-hidden />
                              PHI
                            </span>
                          ) : null}
                        </td>
                        <td className="text-ink-muted">{formatFacilities(a.facilities)}</td>
                        <td className="whitespace-nowrap text-ink-muted">{fileExtension(a.filename) ?? a.mime_type}</td>
                        <td className="whitespace-nowrap tabular-nums text-ink-muted">{formatBytes(a.file_size_bytes)}</td>
                        <td>
                          <span className="flex flex-wrap items-center gap-1">
                            <StatusPill status={a.status} label={a.restriction_reason === "asset_expired" ? "Expired" : undefined} />
                            {expiryEnabled ? (
                              <ExpiryBadges
                                expiresAt={a.expires_at}
                                restrictionReason={a.restriction_reason}
                                status={a.status}
                                showExpired={false}
                              />
                            ) : null}
                          </span>
                        </td>
                        <td>
                          <Tags tags={a.tags} />
                        </td>
                        <td className="whitespace-nowrap tabular-nums text-ink-muted">{a.created_at.slice(0, 10)}</td>
                        {quickActions ? (
                          <td>
                            <AssetQuickActions
                              asset={a}
                              canCollect={canCollect}
                              canDownloadFiles={canDownload(role)}
                              placement="row"
                              allowExpired={canUseExpired}
                              accessRequests={accessRequestsEnabled}
                            />
                          </td>
                        ) : null}
                      </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              )}
              </>
            )}
            {nothing ? null : (
              <MoreFooter
                sentinelRef={moreSentinelRef}
                loading={loadingMore}
                failed={loadFailed}
                listView={query.view === "list"}
                end={showsEndOfList({ loaded: nextOffset, hasMore })}
                onRetry={() => {
                  setLoadFailed(false);
                  void loadMore();
                }}
              />
            )}
          </div>
        </div>
      </div>

      {bulkEnabled && selected.size > 0 ? <div className="h-40" aria-hidden /> : null}
      {bulkEnabled && selected.size > 0 ? (
      <BulkActionBar
        count={selected.size}
        role={role}
        presets={downloadPresets}
        collections={collections}
        busy={bulkBusy}
        error={bulkError}
        result={bulkResult}
        resultWords={bulkResultAction === "ai_tags" ? { ok: "updated", failed: "not changed" } : undefined}
        names={new Map(assets.map((asset) => [asset.id, asset.filename]))}
        onClear={clearSelection}
        onAddTags={(tags) => void runBulk("add_tags", { tags })}
        onRemoveTags={(tags) => void runBulk("remove_tags", { tags })}
        onCollection={(collectionId) => void runBulk("add_to_collection", { collection_id: collectionId })}
        onApprove={() => {
          const n = selected.size;
          void confirmDialog({
            title: `Approve ${n} ${n === 1 ? "asset" : "assets"}?`,
            body: "They show in the Library for everyone who can browse it.",
            confirmLabel: "Approve",
          }).then((ok) => {
            if (ok) void runBulk("approve", {});
          });
        }}
        onArchive={() => {
          const n = selected.size;
          void confirmDialog({
            title: `Archive ${n} ${n === 1 ? "asset" : "assets"}?`,
            body: "They leave the Library and downloads turn off. Approvers can still open them, and Undo brings them back.",
            confirmLabel: "Archive",
            tone: "danger",
          }).then((ok) => {
            if (ok) void runBulk("archive", {});
          });
        }}
        onAiTags={() => void runBulk("ai_tags", {})}
        onDownload={(preset) => void runBulk("download", { preset }, true)}
        aiTagging={aiTagging}
        expiryEnabled={expiryEnabled}
        onSetExpiry={(expiresAt, action) => void runBulk("set_expiry", { expires_at: expiresAt, expiry_action: action })}
        onRequestAccess={guestRequests ? () => setGuestAsk([...selected]) : undefined}
      />
      ) : null}
      {guestAsk ? (
        <GuestAccessDialog
          assetIds={guestAsk}
          names={new Map(assets.map((asset) => [asset.id, asset.filename]))}
          onClose={() => setGuestAsk(null)}
          onSent={clearSelection}
        />
      ) : null}

      {drawerOpen ? (
        <div className="fixed inset-0 z-50 lg:hidden">
          <button
            type="button"
            className="absolute inset-0 h-full w-full bg-scrim/40"
            aria-label="Close filters"
            tabIndex={-1}
            onClick={() => setDrawerOpen(false)}
          />
          <div
            ref={drawerRef}
            role="dialog"
            aria-modal="true"
            aria-label="Filters"
            tabIndex={-1}
            className="absolute inset-y-0 left-0 flex w-80 max-w-[88vw] flex-col bg-surface shadow-pop outline-none"
          >
            <div className="flex items-center justify-between border-b border-border px-4 py-3">
              <h2 className="section-title">Filters</h2>
              <div className="flex items-center gap-1">
                <Tooltip label="Close filters">
                  <button type="button" onClick={() => setDrawerOpen(false)} className="btn btn-ghost btn-sm btn-icon">
                    <X aria-hidden />
                  </button>
                </Tooltip>
              </div>
            </div>
            <div className="flex-1 overflow-y-auto px-3 pb-6">{panel}</div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
