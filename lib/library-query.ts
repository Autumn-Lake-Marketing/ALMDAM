/** Home library URL query. Client-safe — no server-only imports. */

export const LIBRARY_CONTENT_TYPES = ["image", "video", "document"] as const;

export type LibraryContentType = (typeof LIBRARY_CONTENT_TYPES)[number];
export type LibraryType = LibraryContentType | "core" | null;
export type LibraryView = "grid" | "list";

/**
 * Result order is system logic (lib/search-ranking-rules.ts): there is no sort in the URL.
 * Source is no longer a filter (the data stays on each file). Old links that still carry
 * `sort=` or `source=` are read as if those were absent.
 */
export type LibraryQuery = {
  q: string;
  type: LibraryType;
  facilityIds: string[];
  /** Creator filter keys (`asset_creators`: the email when there is one, else the lowercased name). Any of. */
  creatorKeys: string[];
  includeRestricted: boolean;
  /**
   * "Only files I can fully use" (batch 10-28, item 3): hide files this person would see watermarked
   * or cannot download (lib/guest-access-request-rules.ts `fullyUsable`). `usable=1` in the URL.
   */
  usableOnly: boolean;
  view: LibraryView;
  /** 1-based. Omitted from the URL when it is 1. */
  page: number;
};

export const DEFAULT_LIBRARY_QUERY: LibraryQuery = {
  q: "",
  type: null,
  facilityIds: [],
  creatorKeys: [],
  includeRestricted: false,
  usableOnly: false,
  view: "grid",
  page: 1,
};

/** Most Creator keys one URL may carry. */
export const CREATOR_FILTER_MAX = 20;
const CREATOR_KEY_MAX = 254;

/** A Creator key as stored: trimmed, lowercased, at most 254 characters. Null when unusable. */
export function normalizeCreatorKey(value: string): string | null {
  const key = value.trim().toLowerCase().replace(/\s+/g, " ");
  if (!key || key.length > CREATOR_KEY_MAX) return null;
  return key;
}

type SearchParamValue = string | string[] | undefined;
type SearchParamMap = { [key: string]: SearchParamValue };

function first(value: SearchParamValue): string | undefined {
  if (value == null) return undefined;
  return Array.isArray(value) ? value[0] : value;
}

function all(value: SearchParamValue): string[] {
  if (value == null) return [];
  return (Array.isArray(value) ? value : [value]).filter(Boolean);
}

function read(
  input: URLSearchParams | SearchParamMap,
  key: string,
): { first: string | undefined; all: string[] } {
  if (input instanceof URLSearchParams) {
    const values = input.getAll(key).filter(Boolean);
    return { first: input.get(key) ?? undefined, all: values };
  }
  return { first: first(input[key]), all: all(input[key]) };
}

export function parseLibraryQuery(input: URLSearchParams | SearchParamMap): LibraryQuery {
  const q = (read(input, "q").first ?? "").trim();
  const typeRaw = read(input, "type").first;
  const type: LibraryType =
    typeRaw === "core"
      ? "core"
      : LIBRARY_CONTENT_TYPES.find((t) => t === typeRaw) ?? null;
  const creatorKeys: string[] = [];
  for (const raw of read(input, "creator").all) {
    const key = normalizeCreatorKey(raw);
    if (key && !creatorKeys.includes(key)) creatorKeys.push(key);
    if (creatorKeys.length >= CREATOR_FILTER_MAX) break;
  }
  const pageRaw = read(input, "page").first ?? "";
  const pageNum = /^\d+$/.test(pageRaw) ? Number(pageRaw) : 1;
  const page = pageNum < 1 ? 1 : pageNum > 500 ? 500 : pageNum;
  return {
    q,
    type,
    facilityIds: read(input, "facility").all,
    creatorKeys,
    includeRestricted: read(input, "restricted").first === "1",
    usableOnly: read(input, "usable").first === "1",
    view: read(input, "view").first === "list" ? "list" : "grid",
    page,
  };
}

export function libraryQueryString(query: LibraryQuery): string {
  const params = new URLSearchParams();
  if (query.q) params.set("q", query.q);
  for (const id of query.facilityIds) params.append("facility", id);
  if (query.type) params.set("type", query.type);
  for (const key of query.creatorKeys) params.append("creator", key);
  if (query.includeRestricted) params.set("restricted", "1");
  if (query.usableOnly) params.set("usable", "1");
  if (query.view !== "grid") params.set("view", query.view);
  if (query.page > 1) params.set("page", String(query.page));
  return params.toString();
}

export function libraryHref(query: LibraryQuery): string {
  const qs = libraryQueryString(query);
  return qs ? `/?${qs}` : "/";
}

/**
 * The Branding page with these words searched (`/branding?q=`). "See all Branding logos" in a
 * Library search opens it, and old Library links with `type=core` are sent there.
 */
export function brandingSearchHref(q: string | null | undefined): string {
  const words = (q ?? "").trim();
  return words ? `/branding?${new URLSearchParams({ q: words }).toString()}` : "/branding";
}

/** Canonical search identity: filters and q, without page or view. */
export function librarySearchKey(query: LibraryQuery): string {
  return libraryQueryString({ ...query, page: 1, view: "grid" });
}

export function librarySearchFilters(query: LibraryQuery): {
  type: LibraryType;
  facilityIds: string[];
  creatorKeys: string[];
  includeRestricted: boolean;
  usableOnly: boolean;
} {
  return {
    type: query.type,
    facilityIds: [...query.facilityIds],
    creatorKeys: [...query.creatorKeys],
    includeRestricted: query.includeRestricted,
    usableOnly: query.usableOnly,
  };
}

/** Any filter (not the words): Type, Facility, Creator, Restricted, or Only files I can fully use. */
export function hasLibraryFilters(query: LibraryQuery): boolean {
  return Boolean(
    query.type || query.facilityIds.length > 0 || query.creatorKeys.length > 0 || query.includeRestricted || query.usableOnly,
  );
}

/** Clear filters (F6): every filter, Type and Facility included. The words stay. */
export const CLEARED_LIBRARY_FILTERS: Pick<LibraryQuery, "type" | "facilityIds" | "creatorKeys" | "includeRestricted" | "usableOnly"> = {
  type: null,
  facilityIds: [],
  creatorKeys: [],
  includeRestricted: false,
  usableOnly: false,
};

/** Page 1 with a query or any filter. View-only changes are not searches. */
export function shouldLogLibrarySearch(query: LibraryQuery): boolean {
  if (query.page !== 1) return false;
  return Boolean(query.q || hasLibraryFilters(query));
}

/**
 * `from` is a library query string (no path). Anything else returns the library root.
 */
export function safeLibraryReturnHref(from: string | null | undefined): string {
  if (!from) return "/";
  const value = from.trim();
  if (!value || value.includes("://") || value.startsWith("/") || value.startsWith("\\") || value.includes("..")) {
    return "/";
  }
  return libraryHref(parseLibraryQuery(new URLSearchParams(value)));
}

export function libraryItemHrefWithReturn(
  asset: { id: string; core_kit_id?: string | null },
  libraryQuery: string,
): string {
  const path = libraryItemHref(asset);
  if (!libraryQuery) return path;
  return `${path}?from=${encodeURIComponent(libraryQuery)}`;
}

export function describeSearchFilters(filters: {
  type?: string | null;
  facilityIds?: string[];
  creatorKeys?: string[];
  includeRestricted?: boolean;
  usableOnly?: boolean;
}): string[] {
  const chips: string[] = [];
  if (filters.type === "core") chips.push("Branding kits");
  else if (filters.type === "image") chips.push("Images");
  else if (filters.type === "video") chips.push("Videos");
  else if (filters.type === "document") chips.push("Docs");
  else if (filters.type) chips.push(filters.type);
  const facilities = filters.facilityIds?.length ?? 0;
  if (facilities === 1) chips.push("1 facility");
  else if (facilities > 1) chips.push(`${facilities} facilities`);
  const creators = filters.creatorKeys?.length ?? 0;
  if (creators === 1) chips.push("1 creator");
  else if (creators > 1) chips.push(`${creators} creators`);
  if (filters.includeRestricted) chips.push("Restricted");
  if (filters.usableOnly) chips.push("Only files I can fully use");
  return chips;
}

const PAGE_RESET_KEYS = ["q", "type", "facilityIds", "creatorKeys", "includeRestricted", "usableOnly"] as const;

export function patchLibraryQuery(
  current: LibraryQuery,
  patch: Partial<LibraryQuery>,
): LibraryQuery {
  const next = { ...current, ...patch };
  const filterChanged = PAGE_RESET_KEYS.some((key) => key in patch);
  if (filterChanged && patch.page === undefined) next.page = 1;
  return next;
}

/** Branding kit members open the download studio, not the normal asset detail page. */
export function libraryItemHref(asset: { id: string; core_kit_id?: string | null }): string {
  return asset.core_kit_id ? `/branding/${asset.core_kit_id}` : `/assets/${asset.id}`;
}
