import "server-only";

import { CLOUDINARY_GRID, derivativeUrl } from "./cloudinary";
import { mediaDelivery, type MediaDelivery } from "./media-delivery";
import { titleFromFilename } from "./download-presets";
import { db } from "./db";
import {
  analyticsExportFilename,
  analyticsRangeInterval,
  analyticsSectionsFor,
  isAnalyticsReport,
  parseAnalyticsRange,
  parseInactiveWindow,
  parseStaleSort,
  ANALYTICS_TIME_ZONE,
  seriesMode,
  toCsv,
  type AnalyticsRange,
  type AnalyticsReport,
  type AnalyticsTab,
  type InactiveWindow,
  type StaleSort,
} from "./analytics-rules";

const LIBRARY_ASSET = (alias: string) => `
  coalesce(${alias}.uploaded_by, '') <> 'core-folder-import'
  and not exists (
    select 1 from asset_library.core_kit_variants v where v.asset_id = ${alias}.id
  )
`;

const PAGE_LIMITS = { top: 20, list: 25, search: 25, users: 40, userDownloads: 10, facilities: 100, core: 20 };
const EXPORT_LIMITS = { top: 500, list: 1000, search: 500, users: 1000, userDownloads: 100, facilities: 500, core: 500 };

export type AnalyticsQuery = {
  range: AnalyticsRange;
  inactive: InactiveWindow;
  stale: StaleSort;
  export: boolean;
};

export type TopDownloadRow = {
  id: string;
  title: string;
  thumbnailUrl: string;
  downloads: number;
  lastDownload: string;
};

export type IdleAssetRow = {
  id: string;
  title: string;
  approvedAt: string | null;
  lastDownload: string | null;
  ageDays: number | null;
};

export type FacilityStat = {
  id: string | null;
  name: string;
  downloads: number;
  approvedCount: number;
};

export type CoreKitStat = {
  id: string;
  name: string;
  downloads: number;
};

export type SearchStat = {
  query: string;
  count: number;
  users: number;
  lastSeen: string;
};

export type InactiveUserRow = {
  email: string;
  role: string;
  lastSignInAt: string | null;
  active: boolean;
};

export type UserDownloadRow = {
  email: string;
  downloads: number;
};

export type HeadlineStat = { current: number; previous: number | null };

export type SeriesPoint = { label: string; count: number };

export type PresetUsageRow = { name: string; downloads: number };

export type AnalyticsSnapshot = {
  range: AnalyticsRange;
  inactive: InactiveWindow;
  stale: StaleSort;
  topDownloads: TopDownloadRow[];
  neverDownloaded: IdleAssetRow[];
  staleAssets: IdleAssetRow[];
  facilities: FacilityStat[];
  coreKits: CoreKitStat[];
  zeroSearches: SearchStat[];
  topSearches: SearchStat[];
  inactiveUsers: InactiveUserRow[];
  activeUserCount: number;
  downloadsByUser: UserDownloadRow[];
  shareDownloads: number;
  headline: {
    downloads: HeadlineStat;
    activePeople: HeadlineStat;
    searches: HeadlineStat;
    zeroSearches: HeadlineStat;
  };
  series: SeriesPoint[];
  presetUsage: PresetUsageRow[];
};

function isMissingRelation(error: unknown): boolean {
  const code =
    typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
  return code === "42P01" || code === "3F000";
}

export function parseAnalyticsQuery(input: {
  range?: unknown;
  inactive?: unknown;
  stale?: unknown;
  export?: boolean;
}): AnalyticsQuery {
  return {
    range: parseAnalyticsRange(input.range),
    inactive: parseInactiveWindow(input.inactive),
    stale: parseStaleSort(input.stale),
    export: input.export === true,
  };
}

function limits(query: AnalyticsQuery) {
  return query.export ? EXPORT_LIMITS : PAGE_LIMITS;
}

function rangeSql(column: string, range: AnalyticsRange, params: unknown[]): string {
  const interval = analyticsRangeInterval(range);
  if (!interval) return "";
  params.push(interval);
  return `and ${column} >= now() - $${params.length}::interval`;
}

type AssetDownloadRow = {
  id: string;
  filename: string;
  cloudinary_url: string;
  mime_type: string;
  downloads: number;
  last_download: string | null;
  approved_at: string | null;
  age_days: number | null;
};

/** Analytics is admin-only, so the thumbnail is the clean grid picture. */
function toTop(row: AssetDownloadRow, media: MediaDelivery): TopDownloadRow {
  return {
    id: row.id,
    title: titleFromFilename(row.filename) || "Untitled",
    thumbnailUrl: media.url(
      derivativeUrl(row.cloudinary_url, row.mime_type, CLOUDINARY_GRID, row.filename),
      { assetId: row.id, mime: row.mime_type },
      { audience: { kind: "role", role: "admin" } },
    ),
    downloads: row.downloads,
    lastDownload: row.last_download ?? "",
  };
}

function toIdle(row: AssetDownloadRow): IdleAssetRow {
  return {
    id: row.id,
    title: titleFromFilename(row.filename) || "Untitled",
    approvedAt: row.approved_at,
    lastDownload: row.last_download,
    ageDays: row.age_days,
  };
}

async function topDownloads(query: AnalyticsQuery): Promise<TopDownloadRow[]> {
  const params: unknown[] = [];
  const range = rangeSql("e.created_at", query.range, params);
  params.push(limits(query).top);
  const { rows } = await db().query<AssetDownloadRow>(
    `select a.id::text as id,
            a.filename,
            a.cloudinary_url,
            a.mime_type,
            count(*)::int as downloads,
            max(e.created_at)::text as last_download,
            null::text as approved_at,
            null::int as age_days
       from asset_library.download_events e
       join asset_library.assets a on a.id = e.asset_id
      where ${LIBRARY_ASSET("a")}
        ${range}
      group by a.id
      order by downloads desc, max(e.created_at) desc
      limit $${params.length}`,
    params,
  );
  const media = await mediaDelivery({ assetIds: rows.map((row) => row.id) });
  return rows.map((row) => toTop(row, media));
}

async function neverDownloaded(query: AnalyticsQuery): Promise<IdleAssetRow[]> {
  const cap = limits(query).list;
  const { rows } = await db().query<AssetDownloadRow>(
    `select a.id::text as id,
            a.filename,
            a.cloudinary_url,
            a.mime_type,
            0::int as downloads,
            null::text as last_download,
            a.approved_at::text as approved_at,
            case when a.approved_at is null then null
                 else floor(extract(epoch from (now() - a.approved_at)) / 86400)::int end as age_days
       from asset_library.assets a
      where a.status = 'approved'
        and ${LIBRARY_ASSET("a")}
        and not exists (
          select 1 from asset_library.download_events e where e.asset_id = a.id
        )
      order by a.approved_at asc nulls first, a.id
      limit $1`,
    [cap],
  );
  return rows.map(toIdle);
}

async function staleAssets(query: AnalyticsQuery): Promise<IdleAssetRow[]> {
  const cap = limits(query).list;
  const direction = query.stale === "newest" ? "desc" : "asc";
  const { rows } = await db().query<AssetDownloadRow>(
    `select a.id::text as id,
            a.filename,
            a.cloudinary_url,
            a.mime_type,
            coalesce(d.downloads, 0)::int as downloads,
            d.last_download::text as last_download,
            a.approved_at::text as approved_at,
            floor(extract(epoch from (now() - coalesce(d.last_download, a.approved_at))) / 86400)::int as age_days
       from asset_library.assets a
       left join (
         select asset_id, count(*)::int as downloads, max(created_at) as last_download
           from asset_library.download_events
          group by asset_id
       ) d on d.asset_id = a.id
      where a.status = 'approved'
        and ${LIBRARY_ASSET("a")}
        and (
          (d.last_download is not null and d.last_download < now() - interval '180 days')
          or (
            d.last_download is null
            and a.approved_at is not null
            and a.approved_at < now() - interval '180 days'
          )
        )
      order by coalesce(d.last_download, a.approved_at) ${direction} nulls last, a.id
      limit $1`,
    [cap],
  );
  return rows.map(toIdle);
}

async function facilities(query: AnalyticsQuery): Promise<FacilityStat[]> {
  const params: unknown[] = [];
  const range = rangeSql("e.created_at", query.range, params);
  const [downloadRows, approvedRows] = await Promise.all([
    db().query<{ id: string | null; name: string; downloads: number }>(
    `select f.id::text as id, f.name, count(*)::int as downloads
       from asset_library.download_events e
       join asset_library.assets a on a.id = e.asset_id
       join asset_library.asset_facilities af on af.asset_id = a.id
       join asset_library.facilities f on f.id = af.facility_id
      where ${LIBRARY_ASSET("a")}
        ${range}
      group by f.id, f.name
      union all
      select null::text as id, 'Unassigned' as name, count(*)::int as downloads
        from asset_library.download_events e
        join asset_library.assets a on a.id = e.asset_id
       where ${LIBRARY_ASSET("a")}
         ${range}
         and not exists (
           select 1 from asset_library.asset_facilities af where af.asset_id = a.id
         )
      group by 1, 2`,
      params,
    ),
    db().query<{ id: string | null; name: string; approved: number }>(
    `select f.id::text as id, f.name, count(distinct a.id)::int as approved
       from asset_library.facilities f
       join asset_library.asset_facilities af on af.facility_id = f.id
       join asset_library.assets a on a.id = af.asset_id
      where a.status = 'approved'
        and ${LIBRARY_ASSET("a")}
      group by f.id, f.name
      union all
      select null::text as id, 'Unassigned' as name, count(*)::int as approved
        from asset_library.assets a
       where a.status = 'approved'
         and ${LIBRARY_ASSET("a")}
         and not exists (
           select 1 from asset_library.asset_facilities af where af.asset_id = a.id
         )`,
    ),
  ]);
  const byKey = new Map<string, FacilityStat>();
  for (const row of approvedRows.rows) {
    const key = row.id ?? "unassigned";
    byKey.set(key, { id: row.id, name: row.name, downloads: 0, approvedCount: row.approved });
  }
  for (const row of downloadRows.rows) {
    const key = row.id ?? "unassigned";
    const current = byKey.get(key);
    if (current) current.downloads = row.downloads;
    else byKey.set(key, { id: row.id, name: row.name, downloads: row.downloads, approvedCount: 0 });
  }
  return [...byKey.values()]
    .filter((row) => row.downloads > 0 || row.approvedCount > 0)
    .sort((a, b) => b.downloads - a.downloads || a.name.localeCompare(b.name))
    .slice(0, limits(query).facilities);
}

async function coreKits(query: AnalyticsQuery): Promise<CoreKitStat[]> {
  const params: unknown[] = [];
  const range = rangeSql("e.created_at", query.range, params);
  params.push(limits(query).core);
  const { rows } = await db().query<CoreKitStat>(
    `select k.id::text as id, k.name, count(*)::int as downloads
       from asset_library.download_events e
       join asset_library.core_kit_variants v on v.asset_id = e.asset_id
       join asset_library.core_kits k on k.id = v.kit_id
      where true
        ${range}
      group by k.id, k.name
      order by downloads desc, k.name
      limit $${params.length}`,
    params,
  );
  return rows;
}

async function searches(query: AnalyticsQuery, zeroOnly: boolean): Promise<SearchStat[]> {
  const params: unknown[] = [];
  const range = rangeSql("occurred_at", query.range, params);
  params.push(limits(query).search);
  const zero = zeroOnly ? "and result_count = 0" : "";
  const { rows } = await db().query<SearchStat>(
    `select lower(btrim(query)) as query,
            count(*)::int as count,
            count(distinct coalesce(user_id::text, lower(user_email)))::int as users,
            max(occurred_at)::text as "lastSeen"
       from asset_library.search_events
      where btrim(query) <> ''
        ${zero}
        ${range}
      group by lower(btrim(query))
      order by count desc, max(occurred_at) desc
      limit $${params.length}`,
    params,
  );
  return rows;
}

function periodClause(
  column: string,
  range: AnalyticsRange,
  which: "current" | "previous",
  params: unknown[],
): string | null {
  const interval = analyticsRangeInterval(range);
  if (!interval) return which === "current" ? "" : null;
  params.push(interval);
  const first = params.length;
  if (which === "current") return `and ${column} >= now() - $${first}::interval`;
  params.push(interval);
  const second = params.length;
  return `and ${column} >= now() - ($${first}::interval + $${second}::interval) and ${column} < now() - $${first}::interval`;
}

async function scalar(sql: string, params: unknown[]): Promise<number> {
  const { rows } = await db().query<{ n: number }>(sql, params);
  return rows[0]?.n ?? 0;
}

async function pairedCount(
  range: AnalyticsRange,
  sqlFor: (clause: string, params: unknown[]) => string,
): Promise<HeadlineStat> {
  const currentParams: unknown[] = [];
  const currentClause = periodClause("occurred_at", range, "current", currentParams) ?? "";
  const current = await scalar(sqlFor(currentClause, currentParams), currentParams);
  const previousClauseParams: unknown[] = [];
  const previousClause = periodClause("occurred_at", range, "previous", previousClauseParams);
  if (previousClause == null) return { current, previous: null };
  const previous = await scalar(sqlFor(previousClause, previousClauseParams), previousClauseParams);
  return { current, previous };
}

async function headline(range: AnalyticsRange): Promise<AnalyticsSnapshot["headline"]> {
  const downloads = await (async () => {
    const run = async (which: "current" | "previous") => {
      const params: unknown[] = [];
      const clause = periodClause("e.created_at", range, which, params);
      if (clause == null) return null;
      return scalar(
        `select count(*)::int as n
           from asset_library.download_events e
           join asset_library.assets a on a.id = e.asset_id
          where ${LIBRARY_ASSET("a")}
            ${clause}`,
        params,
      );
    };
    return { current: (await run("current")) ?? 0, previous: await run("previous") };
  })();
  const activePeople = await (async () => {
    const run = async (which: "current" | "previous") => {
      const params: unknown[] = [];
      const downloadClause = periodClause("e.created_at", range, which, params);
      if (downloadClause == null) return null;
      const searchClause = periodClause("s.occurred_at", range, which, params) ?? "";
      return scalar(
        `select count(distinct email)::int as n from (
           select lower(e.user_email) as email
             from asset_library.download_events e
             join asset_library.assets a on a.id = e.asset_id
            where e.user_email not like 'share:%'
              and ${LIBRARY_ASSET("a")}
              ${downloadClause}
           union
           select lower(s.user_email) as email
             from asset_library.search_events s
            where s.user_email is not null
              and btrim(s.user_email) <> ''
              ${searchClause}
         ) people`,
        params,
      );
    };
    return { current: (await run("current")) ?? 0, previous: await run("previous") };
  })();
  const searches = await pairedCount(
    range,
    (clause) =>
      `select count(*)::int as n from asset_library.search_events where btrim(query) <> '' ${clause}`,
  );
  const zeroSearches = await pairedCount(
    range,
    (clause) =>
      `select count(*)::int as n from asset_library.search_events where btrim(query) <> '' and result_count = 0 ${clause}`,
  );
  return { downloads, activePeople, searches, zeroSearches };
}

async function downloadSeries(range: AnalyticsRange): Promise<SeriesPoint[]> {
  const zone = ANALYTICS_TIME_ZONE;
  const local = `(e.created_at at time zone '${zone}')`;
  const bucket = seriesMode(range);
  if (range === "all") {
    const { rows } = await db().query<SeriesPoint>(
      `with first as (
         select date_trunc('week', min(${local}))::date as start_week
           from asset_library.download_events e
           join asset_library.assets a on a.id = e.asset_id
          where ${LIBRARY_ASSET("a")}
       ),
       bounds as (
         select start_week,
                date_trunc('week', (now() at time zone '${zone}'))::date as end_week
           from first
          where start_week is not null
       ),
       buckets as (
         select generate_series(start_week, end_week, interval '1 week')::date as bucket
           from bounds
       ),
       counts as (
         select date_trunc('week', ${local})::date as bucket, count(*)::int as count
           from asset_library.download_events e
           join asset_library.assets a on a.id = e.asset_id
          where ${LIBRARY_ASSET("a")}
          group by 1
       )
       select to_char(b.bucket, 'YYYY-MM-DD') as label,
              coalesce(c.count, 0)::int as count
         from buckets b
         left join counts c on c.bucket = b.bucket
        order by b.bucket`,
    );
    return rows;
  }
  const span = range === "30" ? 29 : 89;
  const step = bucket === "day" ? "1 day" : "1 week";
  const trunc = bucket === "day" ? "day" : "week";
  const { rows } = await db().query<SeriesPoint>(
    `with zone as (
       select (now() at time zone '${zone}')::date as today
     ),
     bounds as (
       select date_trunc('${trunc}', ((select today from zone) - ${span})::timestamp)::date as start_on,
              date_trunc('${trunc}', (select today from zone)::timestamp)::date as end_on
     ),
     buckets as (
       select generate_series(start_on, end_on, interval '${step}')::date as bucket
         from bounds
     ),
     counts as (
       select date_trunc('${trunc}', ${local})::date as bucket, count(*)::int as count
         from asset_library.download_events e
         join asset_library.assets a on a.id = e.asset_id
        where ${LIBRARY_ASSET("a")}
          and ${local}::date >= (select today from zone) - ${span}
          and ${local}::date <= (select today from zone)
        group by 1
     )
     select to_char(b.bucket, 'YYYY-MM-DD') as label,
            coalesce(c.count, 0)::int as count
       from buckets b
       left join counts c on c.bucket = b.bucket
      order by b.bucket`,
  );
  return rows;
}

async function presetUsage(range: AnalyticsRange): Promise<PresetUsageRow[]> {
  const params: unknown[] = [];
  const clause = periodClause("e.created_at", range, "current", params) ?? "";
  const { rows } = await db().query<PresetUsageRow>(
    `select coalesce(p.name, 'Custom size') as name, count(*)::int as downloads
       from asset_library.download_events e
       join asset_library.assets a on a.id = e.asset_id
       left join asset_library.download_presets p on p.id = e.preset_id
      where ${LIBRARY_ASSET("a")}
        ${clause}
      group by 1
      order by downloads desc, name
      limit 40`,
    params,
  );
  return rows;
}

async function users(query: AnalyticsQuery): Promise<{
  inactiveUsers: InactiveUserRow[];
  activeUserCount: number;
  downloadsByUser: UserDownloadRow[];
  shareDownloads: number;
}> {
  const inactiveInterval = query.range === "90" ? "90 days" : query.range === "all" ? null : "30 days";
  const params: unknown[] = [];
  const range = rangeSql("e.created_at", query.range, params);
  params.push(limits(query).userDownloads);
  const shareParams: unknown[] = [];
  const shareRange = rangeSql("e.created_at", query.range, shareParams);
  const [inactive, active, byUser, share] = await Promise.all([
    db().query<InactiveUserRow>(
      inactiveInterval
        ? `select email, role::text as role, last_sign_in_at::text as "lastSignInAt", active
             from asset_library.app_users
            where last_sign_in_at is null
               or last_sign_in_at < now() - $1::interval
            order by last_sign_in_at nulls first, email
            limit $2`
        : `select email, role::text as role, last_sign_in_at::text as "lastSignInAt", active
             from asset_library.app_users
            where last_sign_in_at is null
            order by email
            limit $1`,
      inactiveInterval ? [inactiveInterval, limits(query).users] : [limits(query).users],
    ),
    db().query<{ n: number }>(
      inactiveInterval
        ? `select count(*)::int as n
             from asset_library.app_users
            where last_sign_in_at >= now() - $1::interval`
        : `select count(*)::int as n
             from asset_library.app_users
            where last_sign_in_at is not null`,
      inactiveInterval ? [inactiveInterval] : [],
    ),
    db().query<UserDownloadRow>(
      `select e.user_email as email, count(*)::int as downloads
         from asset_library.download_events e
         join asset_library.assets a on a.id = e.asset_id
        where e.user_email not like 'share:%'
          and ${LIBRARY_ASSET("a")}
          ${range}
        group by e.user_email
        order by downloads desc, e.user_email
        limit $${params.length}`,
      params,
    ),
    db().query<{ n: number }>(
      `select count(*)::int as n
         from asset_library.download_events e
         join asset_library.assets a on a.id = e.asset_id
        where e.user_email like 'share:%'
          and ${LIBRARY_ASSET("a")}
          ${shareRange}`,
      shareParams,
    ),
  ]);
  return {
    inactiveUsers: inactive.rows,
    activeUserCount: active.rows[0]?.n ?? 0,
    downloadsByUser: byUser.rows,
    shareDownloads: share.rows[0]?.n ?? 0,
  };
}

/**
 * The Analytics snapshot. The page passes the tab on screen and only that tab's tables are built
 * (plus the headline cards and the chart); the others stay empty until that tab is opened. The CSV
 * export and the AI tool pass no tab and get everything.
 */
export async function loadAnalytics(
  query: AnalyticsQuery,
  options: { tab?: AnalyticsTab | null } = {},
): Promise<AnalyticsSnapshot | { unavailable: true }> {
  const want = analyticsSectionsFor(options.tab ?? null);
  const none = <T,>(value: T) => Promise.resolve(value);
  const noPeople = { inactiveUsers: [], activeUserCount: 0, downloadsByUser: [], shareDownloads: 0 };
  const noHeadline = {
    downloads: { current: 0, previous: null },
    activePeople: { current: 0, previous: null },
    searches: { current: 0, previous: null },
    zeroSearches: { current: 0, previous: null },
  };
  try {
    const [top, never, stale, facilityRows, kits, zero, topSearch, people, cards, bars, sizes] = await Promise.all([
      want.has("files") ? topDownloads(query) : none([]),
      want.has("files") ? neverDownloaded(query) : none([]),
      want.has("files") ? staleAssets(query) : none([]),
      want.has("facilities") ? facilities(query) : none([]),
      want.has("core") ? coreKits(query) : none([]),
      want.has("searches") ? searches(query, true) : none([]),
      want.has("searches") ? searches(query, false) : none([]),
      want.has("people") ? users(query) : none(noPeople),
      want.has("headline") ? headline(query.range) : none(noHeadline),
      want.has("series") ? downloadSeries(query.range) : none([]),
      want.has("sizes") ? presetUsage(query.range) : none([]),
    ]);
    return {
      range: query.range,
      inactive: query.inactive,
      stale: query.stale,
      topDownloads: top,
      neverDownloaded: never,
      staleAssets: stale,
      facilities: facilityRows,
      coreKits: kits,
      zeroSearches: zero,
      topSearches: topSearch,
      ...people,
      headline: cards,
      series: bars,
      presetUsage: sizes,
    };
  } catch (error) {
    if (isMissingRelation(error)) return { unavailable: true };
    throw error;
  }
}

function snapshotCsv(report: AnalyticsReport, data: AnalyticsSnapshot): string {
  switch (report) {
    case "top_downloads":
      return toCsv(
        ["asset_id", "title", "downloads", "last_download"],
        data.topDownloads.map((row) => [row.id, row.title, row.downloads, row.lastDownload]),
      );
    case "never_downloaded":
      return toCsv(
        ["asset_id", "title", "approved_at", "age_days"],
        data.neverDownloaded.map((row) => [row.id, row.title, row.approvedAt ?? "", row.ageDays ?? ""]),
      );
    case "stale":
      return toCsv(
        ["asset_id", "title", "approved_at", "last_download", "age_days"],
        data.staleAssets.map((row) => [row.id, row.title, row.approvedAt ?? "", row.lastDownload ?? "", row.ageDays ?? ""]),
      );
    case "facilities":
      return toCsv(
        ["facility_id", "facility", "downloads", "approved_assets"],
        data.facilities.map((row) => [row.id ?? "", row.name, row.downloads, row.approvedCount]),
      );
    case "core_kits":
      return toCsv(
        ["kit_id", "kit", "downloads"],
        data.coreKits.map((row) => [row.id, row.name, row.downloads]),
      );
    case "zero_searches":
      return toCsv(
        ["query", "count", "users", "last_seen"],
        data.zeroSearches.map((row) => [row.query, row.count, row.users, row.lastSeen]),
      );
    case "top_searches":
      return toCsv(
        ["query", "count", "users", "last_seen"],
        data.topSearches.map((row) => [row.query, row.count, row.users, row.lastSeen]),
      );
    case "inactive_users":
      return toCsv(
        ["email", "role", "last_sign_in_at", "active"],
        data.inactiveUsers.map((row) => [row.email, row.role, row.lastSignInAt ?? "", row.active ? "yes" : "no"]),
      );
    case "downloads_by_user":
      return toCsv(
        ["email", "downloads"],
        data.downloadsByUser.map((row) => [row.email, row.downloads]),
      );
    case "download_sizes":
      return toCsv(
        ["size", "downloads"],
        data.presetUsage.map((row) => [row.name, row.downloads]),
      );
  }
}

export async function exportAnalyticsCsv(input: {
  report: unknown;
  range: unknown;
  inactive: unknown;
  stale: unknown;
}): Promise<{ filename: string; body: string } | { error: string; status: number } | { unavailable: true }> {
  if (!isAnalyticsReport(input.report)) return { error: "Unknown report.", status: 404 };
  const query = parseAnalyticsQuery({ ...input, export: true });
  const loaded = await loadAnalytics(query);
  if ("unavailable" in loaded) return loaded;
  return {
    filename: analyticsExportFilename(input.report, query.range),
    body: snapshotCsv(input.report, loaded),
  };
}
