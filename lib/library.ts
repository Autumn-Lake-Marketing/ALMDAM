import "server-only";
import { buildAssetListFilter, countAssets, listAssets, type Asset, type AssetListFilter } from "./assets";
import { hasRole, type AppRole } from "./auth-rules";
import { can, type Access, type Capability } from "./access-grant-rules";
import { listCoreKits, type CoreKit } from "./core-kits";
import { coreAssetMatchSql, searchBrandingCards, type CoreAssetMatch } from "./core-assets";
import { searchCollections, type Collection } from "./collections";
import { reachesCollections, type CollectionGrant } from "./collection-access-rules";
import { db } from "./db";
import { coreAssetsEnabled, getFeatureFlags } from "./feature-flags";
import { refreshLibrarySafetyChecks } from "./library-safety-checks";
import { openPhiIds } from "./phi-reviews";
import { isMissingRelation } from "./pg-errors";
import { keywordMatchedIds, resolveLibrarySearch, resolveLibrarySearches, type LibrarySearchPlan } from "./smart-search";
import { profileFacilityId, rankingFor } from "./search-ranking";
import { searchTokens } from "./search-suggest-rules";
import { type LibraryContentType, type LibraryQuery } from "./library-query";
import { CREATOR_DISPLAY_SQL, CREATOR_KEY_SQL } from "./creator-sql";
import type { GuestFileGrant } from "./guest-share-rules";
import { usableOnlyIds } from "./guest-access-request-rules";
import { LIBRARY_BATCH_SIZE, type LibraryWindow } from "./library-batches-rules";

/**
 * Files per Library batch (infinite scroll, Nov 10, 2026; lib/library-batches-rules.ts). `page=N`
 * is offset (N − 1) × this. AI apps' `search_library` keeps its own page size
 * (`LIBRARY_AI_PAGE_SIZE`).
 */
export const LIBRARY_PAGE_SIZE = LIBRARY_BATCH_SIZE;
/** `search_library` (AI apps) pages: 48 files a page, as before. */
export const LIBRARY_AI_PAGE_SIZE = 48;
/**
 * Branding cards shown on the first page of a search: one facility's main layouts, at most five
 * (lib/branding-card-rules.ts). More open the Branding type.
 */
export const LIBRARY_BRANDING_CARDS = 5;
/** Collection cards shown on the first page of a search (S10). */
export const LIBRARY_COLLECTION_CARDS = 6;

/**
 * Who is asking. Results, cards, and counts depend on the role and on what the person can do
 * (collection cards show collections they may see: View Collections, or being added to one; PHI
 * marks need the Review queue; access grants can add or remove either); ranking uses the person's
 * history.
 */
export type LibraryViewer = {
  role: AppRole;
  capabilities: readonly Capability[];
  collectionGrants?: readonly CollectionGrant[];
  /** Guests: files shared with them (lib/guest-share-rules.ts); "Only files I can fully use" reads it. */
  guestFiles?: readonly GuestFileGrant[];
  id?: string | null;
  email?: string | null;
};

/** The "Only files I can fully use" condition for this person (batch 10-28, item 3). */
function usableFor(viewer: Pick<LibraryViewer, "role" | "guestFiles">): NonNullable<AssetListFilter["usable"]> {
  return { onlyIds: usableOnlyIds(viewer) };
}

export type LibraryResults = {
  assets: Asset[];
  kits: CoreKit[];
  /** One facility's main logo layouts that match the words (Viewers and up, page 1; at most five). */
  branding: CoreAssetMatch[];
  /** All Branding core assets that match (any layout or kit), of which `branding` is a few. */
  brandingTotal: number;
  /** Collections that match the words and this person may see (page 1). */
  collections: Collection[];
  total: number;
  page: number;
  pageSize: number;
  /** Where these files start in the whole ordered result (0 for the first batch). */
  offset: number;
  /** The moment the order was worked out for; later batches send it back (`as_of`). */
  asOf: string;
  hasMore: boolean;
  searchMode: "keyword" | "hybrid";
};

export type LibraryCreatorCount = { key: string; name: string; n: number };

export type LibraryFacetCounts = {
  type: { all: number; image: number; video: number; document: number };
  facility: Record<string, number>;
  /** Creators of the files that match, most files first. Empty before the Creator migration. */
  creator: LibraryCreatorCount[];
  /** Restricted assets matching q, type, facility, and creator. Ignores the include-restricted toggle. */
  restricted: number;
  /**
   * "Only files I can fully use" (batch 10-28, item 3), for the person asking: of the files every
   * other filter matches, how many they can fully use (seen clean and downloadable) and how many are
   * limited. The filter shows only when something is limited (or it is already on).
   */
  usable: number;
  limited: number;
  /**
   * Display names for the Creator keys in the query, whether or not they match the current words,
   * so a picked creator's chip and checkbox keep the display name after a search (never the key,
   * which is an email for people with an account).
   */
  creatorNames: Record<string, string>;
};

const CONTENT_TYPES: readonly LibraryContentType[] = ["image", "video", "document"];
/** Most Creator rows one facet answer carries. */
const CREATOR_FACET_MAX = 300;

/** Branding (kits, Branding cards, the Branding type) is open to Viewers and up while the module is on. */
export function brandingVisible(role: AppRole, coreOn: boolean): boolean {
  return coreOn && hasRole(role, "viewer");
}

/**
 * Branding kits for the Branding type: kits with an approved, unexpired file whose name or
 * description contains the words, or that hold a logo matching every word (the same rule as the
 * Branding cards, so "logo" lists every kit).
 */
function coreKitMatchSql(q: string | undefined, params: unknown[], useLogos: boolean, useFacilities = false): string {
  const conditions = [
    `exists (
      select 1 from asset_library.core_kit_variants v
      join asset_library.assets a on a.id = v.asset_id
      where v.kit_id = k.id and a.status = 'approved' and a.expired_at is null
    )`,
  ];
  const text = q?.trim();
  if (text) {
    params.push(text);
    const whole = `$${params.length}`;
    const tokens = searchTokens(text);
    const logos = useLogos && tokens.length > 0
      ? ` or exists (select 1 from asset_library.core_assets ca where ca.kit_id = k.id and ${coreAssetMatchSql(tokens, params, { facilities: useFacilities })})`
      : "";
    conditions.push(`(
      position(lower(${whole}) in lower(k.name)) > 0
      or position(lower(${whole}) in lower(coalesce(k.description, ''))) > 0${logos}
    )`);
  }
  return conditions.join(" and ");
}

async function withoutCoreAssets<T>(run: (useLogos: boolean) => Promise<T>): Promise<T> {
  try {
    return await run(true);
  } catch (error) {
    // Before the core assets migration: kit names and descriptions only.
    if (!isMissingRelation(error)) throw error;
    return run(false);
  }
}

/**
 * Ids of the Branding kits that match these words: a kit with an approved, unexpired file whose
 * name or description holds the words, or that holds a logo matching every word (the Branding
 * cards' rule, facility details included, so "logo" finds every kit and "See all Branding logos"
 * finds the kits its cards came from). The Branding page's search (`/branding?q=`) and the AI
 * app's search_library `type: "core"` use it.
 */
export async function matchingCoreKitIds(q: string): Promise<Set<string>> {
  const run = async (useLogos: boolean, useFacilities: boolean) => {
    const params: unknown[] = [];
    const { rows } = await db().query<{ id: string }>(
      `select k.id::text as id from asset_library.core_kits k where ${coreKitMatchSql(q, params, useLogos, useFacilities)}`,
      params,
    );
    return new Set(rows.map((row) => row.id));
  };
  try {
    // Like the Branding cards, a kit also matches by the facility it is linked to in facility details.
    return await run(true, true);
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    // Before the facility details migration: the same without facility names.
    return withoutCoreAssets((useLogos) => run(useLogos, false));
  }
}

/** Kits for the AI app's search_library `type: "core"` (same rule as matchingCoreKitIds). */
async function listMatchingCoreKits(q: string): Promise<CoreKit[]> {
  const text = q.trim();
  const all = await listCoreKits({ approvedOnly: true });
  if (!text) return all;
  const ids = await matchingCoreKitIds(text);
  return all.filter((kit) => ids.has(kit.id));
}

/**
 * Library files: approved, plus restricted with the toggle. Branding kit files never show one by
 * one (S9); a search shows one Branding card per logo instead.
 */
function browseFilter(query: LibraryQuery, type: LibraryContentType | undefined): AssetListFilter {
  return {
    facilityIds: query.facilityIds,
    creatorKeys: query.creatorKeys,
    type,
    status: query.includeRestricted ? ["approved", "restricted"] : ["approved"],
    q: query.q || undefined,
    excludeCoreKitMembers: true,
  };
}

function plannedFilter(filter: AssetListFilter, plan: LibrarySearchPlan) {
  if (plan.mode === "keyword") return { filter, mode: "keyword" as const, smartIds: [] as string[] };
  return {
    filter: { ...filter, q: undefined, matchIds: plan.matchIds },
    mode: "hybrid" as const,
    smartIds: plan.smartIds,
  };
}

export type PreparedLibrarySearch = Promise<{ plan: LibrarySearchPlan }>;

/**
 * The parts of a Library search that do not depend on who asks: the smart-search plan (the slow,
 * AI part). Pages start this together with the sign-in check and pass it to listLibraryResults.
 * The library-wide expiry and photo-release checks start here too, at most once a minute and
 * without the photos waiting on them (lib/library-safety-checks.ts).
 */
export function prepareLibrarySearch(query: LibraryQuery): PreparedLibrarySearch {
  const type = CONTENT_TYPES.find((t) => t === query.type);
  void refreshLibrarySafetyChecks();
  return resolveLibrarySearch(browseFilter(query, type), query.q || undefined).then((plan) => ({ plan }));
}

/** Cards appear for words with no Type, Facility, or Creator filter narrowing the grid, on the first batch. */
function wantsCards(query: LibraryQuery, offset: number): boolean {
  return Boolean(query.q.trim()) && offset === 0 && !query.type && query.facilityIds.length === 0 && query.creatorKeys.length === 0;
}

/**
 * The Library grid, in ranked order (lib/search-ranking-rules.ts), for one person. On page 1 of
 * a search it also returns Branding cards (Viewers and up, Branding on) and collection cards
 * (collections this person may see: View Collections, or being added to one;
 * lib/collection-access-rules.ts), each limited to what that person may open.
 */
export async function listLibraryResults(
  query: LibraryQuery,
  viewer: LibraryViewer,
  prepared?: PreparedLibrarySearch,
  /** Which files: `offset` and `limit` (infinite scroll). Default: `query.page` in batches of 100. */
  window?: LibraryWindow,
): Promise<LibraryResults> {
  const { offset, limit } = window ?? { offset: (query.page - 1) * LIBRARY_PAGE_SIZE, limit: LIBRARY_PAGE_SIZE };
  const page = Math.floor(offset / Math.max(1, limit)) + 1;
  const pageSize = limit;
  const asOf = window?.asOf ?? new Date().toISOString();
  const flags = await getFeatureFlags();
  const branding = brandingVisible(viewer.role, coreAssetsEnabled(flags));
  const empty = { branding: [] as CoreAssetMatch[], brandingTotal: 0, collections: [] as Collection[] };
  if (query.type === "core") {
    if (!branding) {
      // Branding is not open to this role (or is off): the Branding type lists nothing.
      return { assets: [], kits: [], ...empty, total: 0, page, pageSize, offset, asOf, hasMore: false, searchMode: "keyword" };
    }
    const kits = await listMatchingCoreKits(query.q);
    return { assets: [], kits, ...empty, total: kits.length, page, pageSize, offset, asOf, hasMore: false, searchMode: "keyword" };
  }
  const type = CONTENT_TYPES.find((t) => t === query.type);
  const tokens = wantsCards(query, offset) ? searchTokens(query.q) : [];
  const [{ plan }, ranking, brandingFound, collectionsFound] = await Promise.all([
    prepared ?? prepareLibrarySearch(query),
    rankingFor(viewer, query.q),
    branding && tokens.length > 0
      ? // The searcher's own facility's logos first, else Corporate (Oct 27, 2026, item 2).
        profileFacilityId(viewer.id).then((facilityId) => searchBrandingCards(tokens, { facilityId }))
      : Promise.resolve({ matches: [] as CoreAssetMatch[], total: 0 }),
    reachesCollections(viewer) && tokens.length > 0
      ? searchCollections(tokens, LIBRARY_COLLECTION_CARDS, viewer)
      : Promise.resolve([] as Collection[]),
  ]);
  const planned = plannedFilter(browseFilter(query, type), plan);
  // "Only files I can fully use" depends on the person, so it is added after the shared search plan.
  const filter: AssetListFilter = query.usableOnly ? { ...planned.filter, usable: usableFor(viewer) } : planned.filter;
  // A later batch that sends the first batch's total does not count every match again: one row
  // past the batch says whether there is more (item 3 of the Nov 12 speed list).
  const knownTotal = offset > 0 && window?.knownTotal != null ? window.knownTotal : null;
  const [fetched, counted] = await Promise.all([
    listAssets({ ...filter, sort: "ranked", ranking: { ...ranking, asOf }, limit: knownTotal != null ? limit + 1 : limit, offset }),
    knownTotal != null ? Promise.resolve(null) : countAssets(filter),
  ]);
  const listed = knownTotal != null ? fetched.slice(0, limit) : fetched;
  const more = knownTotal != null ? fetched.length > limit : null;
  const total = counted ?? Math.max(knownTotal ?? 0, offset + listed.length + (more ? 1 : 0));
  const smart = new Set(planned.smartIds);
  const assets = listed.map((asset) => (smart.has(asset.id) ? { ...asset, smart_match: true } : asset));
  const results: LibraryResults = {
    assets,
    kits: [],
    branding: brandingFound.matches,
    brandingTotal: brandingFound.total,
    collections: collectionsFound,
    total,
    page,
    pageSize,
    offset,
    asOf,
    hasMore: more ?? offset + assets.length < total,
    searchMode: planned.mode,
  };
  return markOpenPhi(results, viewer);
}

/**
 * People with the Review queue see which files still have an open PHI flag. Split from
 * listLibraryResults so the Library page can start the grid query before it knows the person.
 */
export async function markOpenPhi(results: LibraryResults, viewer: Access): Promise<LibraryResults> {
  if (!can(viewer, "review_queue") || results.assets.length === 0) return results;
  const open = await openPhiIds(results.assets.map((asset) => asset.id));
  if (open.size === 0) return results;
  return { ...results, assets: results.assets.map((asset) => (open.has(asset.id) ? { ...asset, phi_open: true } : asset)) };
}

async function creatorCounts(filter: AssetListFilter): Promise<LibraryCreatorCount[]> {
  const built = buildAssetListFilter(filter);
  try {
    const { rows } = await db().query<{ key: string; name: string; n: number }>(
      `select ${CREATOR_KEY_SQL} as key,
              mode() within group (order by ${CREATOR_DISPLAY_SQL}) as name,
              count(distinct a.id)::int as n
         from asset_library.assets a
         join asset_library.asset_creators cr on cr.asset_id = a.id
         ${built.where}
        group by 1
        order by n desc, lower(mode() within group (order by ${CREATOR_DISPLAY_SQL})), 1
        limit ${CREATOR_FACET_MAX}`,
      built.params,
    );
    return rows.map((row) => ({ key: row.key, name: row.name, n: Number(row.n) || 0 }));
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

/** Names for Creator keys in the URL (chips), from the files this role may see. */
export async function creatorLabels(keys: readonly string[]): Promise<Record<string, string>> {
  const wanted = [...new Set(keys.map((key) => key.trim().toLowerCase()).filter(Boolean))];
  if (wanted.length === 0) return {};
  try {
    const { rows } = await db().query<{ key: string; name: string }>(
      `select ${CREATOR_KEY_SQL} as key, mode() within group (order by ${CREATOR_DISPLAY_SQL}) as name
         from asset_library.asset_creators cr
         join asset_library.assets a on a.id = cr.asset_id
        where ${CREATOR_KEY_SQL} = any($1::text[])
          and a.status in ('approved', 'restricted')
        group by 1`,
      [wanted],
    );
    return Object.fromEntries(rows.map((row) => [row.key, row.name]));
  } catch (error) {
    if (isMissingRelation(error)) return {};
    throw error;
  }
}

/**
 * Filter counts (F9) in a few aggregate queries. Each group ignores its own filter and respects
 * the others ("how many if I picked this"): Type counts ignore the current type, Facility counts
 * the current facilities, Creator counts the current creators. All respect the words and the
 * Restricted toggle, and count only Library files (approved, plus restricted with the toggle;
 * never Branding kit files, pending, rejected, or archived ones). The Restricted count is
 * restricted files only, with everything else applied. Branding kits are not a Library type, so
 * they are not counted here (the Branding page has its own search).
 */
export async function libraryFacetCounts(
  query: LibraryQuery,
  viewer: Pick<LibraryViewer, "role" | "guestFiles"> = { role: "viewer" },
): Promise<LibraryFacetCounts> {
  const status = query.includeRestricted ? (["approved", "restricted"] as const) : (["approved"] as const);
  const usable = usableFor(viewer);
  const shared: AssetListFilter = {
    status: [...status],
    q: query.q || undefined,
    excludeCoreKitMembers: true,
    ...(query.usableOnly ? { usable } : {}),
  };
  const contentType = CONTENT_TYPES.find((t) => t === query.type);
  const filters: AssetListFilter[] = [
    { ...shared, facilityIds: query.facilityIds, creatorKeys: query.creatorKeys },
    { ...shared, type: contentType, creatorKeys: query.creatorKeys },
    { ...shared, type: contentType, facilityIds: query.facilityIds },
    { ...shared, type: contentType, creatorKeys: query.creatorKeys, facilityIds: ["null"] },
    {
      status: ["restricted"],
      q: query.q || undefined,
      excludeCoreKitMembers: true,
      type: contentType,
      facilityIds: query.facilityIds,
      creatorKeys: query.creatorKeys,
    },
    // Everything the other filters match, without and with "Only files I can fully use".
    { ...shared, usable: undefined, type: contentType, facilityIds: query.facilityIds, creatorKeys: query.creatorKeys },
    { ...shared, usable, type: contentType, facilityIds: query.facilityIds, creatorKeys: query.creatorKeys },
  ];
  void refreshLibrarySafetyChecks();
  // The words are matched once, for every Library file this toggle could show (`broad`); each
  // count then narrows that one matched set with ordinary filters (smart search keeps each count's
  // own top keyword candidates from the one list, so the counts are what they were).
  const broad: AssetListFilter = { status: ["approved", "restricted"], q: query.q || undefined, excludeCoreKitMembers: true };
  const plans = await resolveLibrarySearches(filters, query.q || undefined, broad);
  const keywordOnly = plans.every((plan) => plan.mode === "keyword");
  const matched = query.q.trim() && keywordOnly ? await keywordMatchedIds(broad) : null;
  const [typePlanned, facilityPlanned, creatorPlanned, unassignedPlanned, restrictedPlanned, allPlanned, usablePlanned] = filters.map(
    (filter, index) =>
      matched ? plannedFilter({ ...filter, q: undefined, matchIds: matched }, { mode: "keyword" }) : plannedFilter(filter, plans[index] ?? { mode: "keyword" }),
  );
  const typeFilter = buildAssetListFilter(typePlanned.filter);
  const facilityFilter = buildAssetListFilter(facilityPlanned.filter);
  const unassignedFilter = buildAssetListFilter(unassignedPlanned.filter);
  const restrictedFilter = buildAssetListFilter(restrictedPlanned.filter);
  const allFilter = buildAssetListFilter(allPlanned.filter);
  const usableFilter = buildAssetListFilter(usablePlanned.filter);

  const [typeRows, facilityRows, creator, unassignedRows, restrictedRows, creatorNames, allRows, usableRows] = await Promise.all([
    db().query<{ all: number; image: number; video: number; document: number }>(
      `select count(*)::int as all,
              count(*) filter (where split_part(a.mime_type, '/', 1) = 'image')::int as image,
              count(*) filter (where split_part(a.mime_type, '/', 1) = 'video')::int as video,
              count(*) filter (where split_part(a.mime_type, '/', 1) in ('application', 'text'))::int as document
         from asset_library.assets a
         ${typeFilter.where}`,
      typeFilter.params,
    ),
    db().query<{ id: string; n: number }>(
      `select af.facility_id::text as id, count(distinct a.id)::int as n
         from asset_library.assets a
         join asset_library.asset_facilities af on af.asset_id = a.id
         ${facilityFilter.where}
        group by af.facility_id`,
      facilityFilter.params,
    ),
    creatorCounts(creatorPlanned.filter),
    db().query<{ n: number }>(
      `select count(*)::int as n from asset_library.assets a ${unassignedFilter.where}`,
      unassignedFilter.params,
    ),
    db().query<{ n: number }>(
      `select count(*)::int as n from asset_library.assets a ${restrictedFilter.where}`,
      restrictedFilter.params,
    ),
    creatorLabels(query.creatorKeys),
    db().query<{ n: number }>(`select count(*)::int as n from asset_library.assets a ${allFilter.where}`, allFilter.params),
    db().query<{ n: number }>(`select count(*)::int as n from asset_library.assets a ${usableFilter.where}`, usableFilter.params),
  ]);
  const usableCount = usableRows.rows[0]?.n ?? 0;

  const type = typeRows.rows[0] ?? { all: 0, image: 0, video: 0, document: 0 };
  const facility: Record<string, number> = {};
  for (const row of facilityRows.rows) facility[row.id] = row.n;
  const unassigned = unassignedRows.rows[0]?.n ?? 0;
  if (unassigned > 0) facility.null = unassigned;
  return {
    type,
    facility,
    creator,
    restricted: restrictedRows.rows[0]?.n ?? 0,
    usable: usableCount,
    limited: Math.max(0, (allRows.rows[0]?.n ?? 0) - usableCount),
    creatorNames,
  };
}

export type { CoreAssetMatch, Collection };
