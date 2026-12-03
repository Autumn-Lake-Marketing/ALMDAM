import "server-only";

import { db } from "./db";
import { isUuid } from "./assets";
import { pgErrorCode } from "./pg-errors";
import { activityTotal, isActivityKind, kindLikePrefixes, type ActivityKind } from "./activity-labels";

export type ActivityRow = {
  id: string;
  occurred_at: string;
  actor_email: string | null;
  /** "ai" when an AI app did it for actor_email; "service" for another app's token (the Marketing Portal). */
  actor_kind: "user" | "ai" | "service";
  ai_connection_id: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  asset_id: string | null;
  summary: string;
};

export const ACTIVITY_WHO = ["people", "ai"] as const;
export type ActivityWho = (typeof ACTIVITY_WHO)[number];

export type ActivityFilter = {
  action: string;
  kind: ActivityKind | "";
  actor: string;
  /** People only, AI apps only, or everyone (""). */
  who: ActivityWho | "";
  /** One AI connection's rows. */
  connectionId: string;
  assetId: string;
  from: string;
  to: string;
  limit: number;
  offset: number;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function parseActivityFilter(
  input: { [key: string]: string | string[] | undefined } | URLSearchParams,
  defaults?: { limit?: number },
): ActivityFilter {
  const read = (key: string) => {
    if (input instanceof URLSearchParams) return input.get(key)?.trim() ?? "";
    const value = input[key];
    return (Array.isArray(value) ? value[0] : value)?.trim() ?? "";
  };
  const pageRaw = read("page");
  const pageNum = /^\d+$/.test(pageRaw) ? Number(pageRaw) : 1;
  const page = Math.min(500, Math.max(1, pageNum));
  const limit = defaults?.limit ?? 50;
  const kindRaw = read("kind");
  const whoRaw = read("who");
  const connectionRaw = read("connection");
  return {
    action: read("action").slice(0, 80),
    kind: isActivityKind(kindRaw) ? kindRaw : "",
    actor: read("actor").slice(0, 200),
    who: (ACTIVITY_WHO as readonly string[]).includes(whoRaw) ? (whoRaw as ActivityWho) : "",
    connectionId: isUuid(connectionRaw) ? connectionRaw : "",
    assetId: read("asset"),
    from: DATE_RE.test(read("from")) ? read("from") : "",
    to: DATE_RE.test(read("to")) ? read("to") : "",
    limit,
    offset: (page - 1) * limit,
  };
}

export function activityQueryString(filter: ActivityFilter, page: number): string {
  const params = new URLSearchParams();
  if (filter.action) params.set("action", filter.action);
  if (filter.kind) params.set("kind", filter.kind);
  if (filter.actor) params.set("actor", filter.actor);
  if (filter.who) params.set("who", filter.who);
  if (filter.connectionId) params.set("connection", filter.connectionId);
  if (filter.assetId) params.set("asset", filter.assetId);
  if (filter.from) params.set("from", filter.from);
  if (filter.to) params.set("to", filter.to);
  if (page > 1) params.set("page", String(page));
  return params.toString();
}

export type ActivityPage = {
  rows: ActivityRow[];
  hasMore: boolean;
  /**
   * How many rows match. Exact when asked for (`countTotal`, the API and the AI tool) or when this
   * is the last page; null on a page that has more and was not counted (the Activity page).
   */
  total: number | null;
  historyStarts: string | null;
};

/** Options for listActivity. The Activity page leaves `countTotal` off so it never counts the whole feed. */
export type ActivityListOptions = { countTotal?: boolean };

/** When history starts changes only when the oldest row goes, so it is remembered a while. */
const HISTORY_START_TTL_MS = 10 * 60_000;
let historyStartCache: { ts: string | null; at: number } | null = null;

async function historyStart(): Promise<string | null> {
  const now = Date.now();
  if (historyStartCache && now - historyStartCache.at < HISTORY_START_TTL_MS) return historyStartCache.ts;
  const { rows } = await db().query<{ ts: string | null }>(
    `select min(ts)::text as ts from (
       select min(occurred_at) as ts from asset_library.audit_log
       union all
       select min(created_at) from asset_library.download_events
       union all
       select min(occurred_at) from asset_library.search_events
     ) starts`,
  );
  const ts = rows[0]?.ts ?? null;
  historyStartCache = { ts, at: now };
  return ts;
}

/** Null until known. False on a database without 20261014120200_audit_actor_kind.sql. */
let aiColumns: boolean | null = null;

export async function listActivity(filter: ActivityFilter, options: ActivityListOptions = {}): Promise<ActivityPage> {
  if (filter.assetId && !isUuid(filter.assetId)) {
    return { rows: [], hasMore: false, total: 0, historyStarts: null };
  }
  const empty: ActivityPage = { rows: [], hasMore: false, total: 0, historyStarts: null };
  // Without the AI columns there are no AI rows to show.
  const needsAi = filter.who === "ai" || Boolean(filter.connectionId);
  if (aiColumns !== false) {
    try {
      const page = await queryActivityWithNote(filter, true, options);
      aiColumns = true;
      return page;
    } catch (error) {
      if (pgErrorCode(error) !== "42703") throw error;
      aiColumns = false;
    }
  }
  if (needsAi) return empty;
  return queryActivityWithNote(filter, false, options);
}

async function queryActivityWithNote(filter: ActivityFilter, withAi: boolean, options: ActivityListOptions): Promise<ActivityPage> {
  try {
    return await queryActivity(filter, true, withAi, options);
  } catch (error) {
    if (pgErrorCode(error) !== "42703") throw error;
    return queryActivity(filter, false, withAi, options);
  }
}

function queryActivity(filter: ActivityFilter, withNote: boolean, withAi: boolean, options: ActivityListOptions): Promise<ActivityPage> {
  const params: unknown[] = [];
  const branches = activityBranches(filter, params, withNote, withAi);
  const feed = branches.join(" union all ");
  const limit = filter.limit + 1;
  const listed = db().query<ActivityRow>(
    `select id, occurred_at::text as occurred_at, actor_email, actor_kind, ai_connection_id, action,
            entity_type, entity_id, asset_id, summary
       from (${feed}) feed
      order by ts desc, id desc
      limit ${limit} offset ${filter.offset}`,
    params,
  );
  // The whole feed is counted only when asked; the extra row above already says whether there is more.
  const counted = options.countTotal
    ? db()
        .query<{ n: number }>(`select count(*)::int as n from (${feed}) feed`, params)
        .then((result) => result.rows[0]?.n ?? 0)
    : Promise.resolve(null);
  return Promise.all([listed, counted, historyStart()]).then(([list, count, start]) => {
    const hasMore = list.rows.length > filter.limit;
    const rows = hasMore ? list.rows.slice(0, filter.limit) : list.rows;
    return {
      rows,
      hasMore,
      total: count ?? activityTotal({ offset: filter.offset, shown: rows.length, hasMore }),
      historyStarts: start,
    };
  });
}

function activityBranches(filter: ActivityFilter, params: unknown[], withNote: boolean, withAi: boolean): string[] {
  const branches: string[] = [];
  // Downloads and searches are always a person's own. AI calls live in audit_log only.
  const peopleFeeds = filter.who !== "ai" && !filter.connectionId;
  if (filter.kind !== "searches") branches.push(auditBranch(filter, params, withAi));
  if (peopleFeeds && (filter.kind === "downloads" || (filter.kind === "" && !filter.action))) {
    branches.push(downloadBranch(filter, params, withNote));
  }
  if (peopleFeeds && (filter.kind === "searches" || (filter.kind === "" && !filter.action)) && !filter.assetId) {
    branches.push(searchBranch(filter, params));
  }
  return branches.length > 0 ? branches : [auditBranch(filter, params, withAi)];
}

function auditBranch(filter: ActivityFilter, params: unknown[], withAi: boolean): string {
  const where: string[] = [];
  if (filter.kind === "downloads") {
    where.push(`action = 'core.download'`);
  } else if (filter.kind) {
    const parts = kindLikePrefixes(filter.kind).map((prefix) => {
      params.push(`${prefix}%`);
      return `action like $${params.length}`;
    });
    if (parts.length > 0) where.push(`(${parts.join(" or ")})`);
  } else if (filter.action) {
    params.push(`${filter.action.replace(/[\\%_]/g, (char) => `\\${char}`)}%`);
    where.push(`action like $${params.length} escape '\\'`);
  }
  pushCommon(where, params, filter, "actor_email", "occurred_at", "asset_id");
  if (withAi) {
    if (filter.who === "ai") where.push(`actor_kind = 'ai'`);
    if (filter.who === "people") where.push(`actor_kind = 'user'`);
    if (filter.connectionId) {
      params.push(filter.connectionId);
      where.push(`ai_connection_id = $${params.length}::uuid`);
    }
  }
  const aiColumnsSql = withAi
    ? `actor_kind, ai_connection_id::text as ai_connection_id`
    : `'user'::text as actor_kind, null::text as ai_connection_id`;
  return `select id::text as id, occurred_at as ts, occurred_at, actor_email, ${aiColumnsSql}, action, entity_type,
                 entity_id, asset_id::text as asset_id, summary
            from asset_library.audit_log
           ${where.length ? `where ${where.join(" and ")}` : ""}`;
}

function downloadBranch(filter: ActivityFilter, params: unknown[], withNote: boolean): string {
  const size = withNote
    ? `coalesce(p.name, nullif(btrim(e.note), ''), 'Custom size')`
    : `coalesce(p.name, 'Custom size')`;
  const where: string[] = [];
  pushCommon(where, params, filter, "e.user_email", "e.created_at", "e.asset_id");
  return `select 'd:' || e.id::text as id, e.created_at as ts, e.created_at as occurred_at, e.user_email as actor_email,
                 'user'::text as actor_kind, null::text as ai_connection_id,
                 case when e.user_email like 'share:%' then 'download.share' else 'download.file' end as action,
                 'asset' as entity_type, e.asset_id::text as entity_id, e.asset_id::text as asset_id,
                 case when e.user_email like 'share:%' then 'Downloaded from a shared link'
                      else 'Downloaded ' || left(coalesce(nullif(btrim(a.filename), ''), 'a file'), 120) || ' (' || ${size} || ')'
                 end as summary
            from asset_library.download_events e
            join asset_library.assets a on a.id = e.asset_id
            left join asset_library.download_presets p on p.id = e.preset_id
           ${where.length ? `where ${where.join(" and ")}` : ""}`;
}

function searchBranch(filter: ActivityFilter, params: unknown[]): string {
  const where = [`btrim(query) <> ''`];
  pushCommon(where, params, filter, "user_email", "occurred_at", null);
  return `select 's:' || id::text as id, occurred_at as ts, occurred_at, user_email as actor_email,
                 'user'::text as actor_kind, null::text as ai_connection_id,
                 'search.query' as action, 'search' as entity_type, null::text as entity_id, null::text as asset_id,
                 'Searched for “' || left(regexp_replace(query, E'[\\n\\r]+', ' ', 'g'), 160) || '”' as summary
            from asset_library.search_events
           where ${where.join(" and ")}`;
}

function pushCommon(
  where: string[],
  params: unknown[],
  filter: ActivityFilter,
  actorColumn: string,
  timeColumn: string,
  assetColumn: string | null,
) {
  if (filter.actor) {
    params.push(filter.actor.toLowerCase());
    where.push(`position($${params.length} in lower(coalesce(${actorColumn}, ''))) > 0`);
  }
  if (filter.assetId && assetColumn) {
    params.push(filter.assetId);
    where.push(`${assetColumn} = $${params.length}::uuid`);
  }
  if (filter.from) {
    params.push(filter.from);
    where.push(`${timeColumn} >= $${params.length}::date`);
  }
  if (filter.to) {
    params.push(filter.to);
    where.push(`${timeColumn} < ($${params.length}::date + 1)`);
  }
}
