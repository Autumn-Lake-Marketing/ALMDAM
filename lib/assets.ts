import "server-only";
import type { PoolClient, QueryResult, QueryResultRow } from "pg";
import { isSha256Hex, type DuplicateMatch } from "./content-sha256";
import { buildAuditSummary, logAudit, type AuditEntry } from "./audit";
import { pendingAssetNotice } from "./asset-expiry";
import { notify } from "./notifications";
import { dedupeKey } from "./notification-rules";
import { versionStatusAfterUpload, type VersionStatusChange } from "./version-status";
import { titleFromFilename } from "./download-presets";
import { db } from "./db";
import { isMissingRelation, pgErrorCode } from "./pg-errors";
import { assetRestrictionFor, utcToday } from "./photo-release-rules";
import { normalizeEmbedded, type EmbeddedMetadata } from "./embedded-metadata";
import { parseKeepRejected, parsePurgedAt } from "./rejected-purge";
import type { AssetCreator, CreatorDraft } from "./creator-rules";
import { listAssetCreators, writeAssetCreators } from "./creators";
import { keywordMatchSql } from "./search-match-sql";
import { CREATOR_KEY_SQL } from "./creator-sql";
import { closeReviewRequestsForDecision } from "./review-request-access";
import { attachAssetRegions } from "./regions";
import {
  hybridRelevanceSql,
  keywordRelevanceSql,
  rankScoreSql,
  type FacilityAffinity,
  type RankingWeights,
} from "./search-ranking-rules";

export type { DuplicateMatch, EmbeddedMetadata };
export { parseRejectionReason, REJECTION_REASON_MAX } from "./rejection-reason";

export type Facility = { id: string; name: string };

export type AssetStatus = "pending" | "approved" | "restricted" | "rejected" | "archived";
export type AssetSource = "manual" | "upload_link" | "approval_portal" | "isaiah_approval" | "dropbox";
export const ASSET_SOURCES: AssetSource[] = [
  "manual",
  "upload_link",
  "approval_portal",
  "isaiah_approval",
  "dropbox",
];

export type AiTag = {
  name: string;
  confidence: number | null;
};

export type Asset = {
  id: string;
  cloudinary_public_id: string;
  cloudinary_url: string;
  filename: string;
  mime_type: string;
  file_size_bytes: number;
  status: AssetStatus;
  source: AssetSource;
  upload_link_id: string | null;
  upload_link_name: string | null;
  facilities: Facility[];
  /** User + upload-link descriptive tags only. AI tags are not included. */
  tags: string[];
  /** Loaded for Review chips + search. Home / library / collections / public do not render these. */
  ai_tags: AiTag[];
  created_at: string;
  /** Present on library listings. Core kit variants open `/branding/[kitId]` instead of `/assets/[id]`. */
  core_kit_id?: string | null;
  /** Soft-reject reason (intake). Null when never rejected, or after approve/restrict. */
  rejection_reason: string | null;
  /** manual, release_expired, release_revoked, or asset_expired while Restricted; null otherwise. */
  restriction_reason?: string | null;
  expires_at?: string | null;
  expiry_action?: "restrict" | "archive" | null;
  expired_at?: string | null;
  embedded_metadata: EmbeddedMetadata | null;
  /** Approver+ only. Open PHI review on this asset. */
  phi_open?: boolean;
  /** This row matched the vector list and not the keyword list. */
  smart_match?: boolean;
  /** Stored pixels. Null or missing means the download menu shows every size. */
  width?: number | null;
  height?: number | null;
  /** True when Cloudinary reported a transparent background. */
  has_alpha?: boolean | null;
  /** Files created by one submit share this id. Null on older rows. */
  upload_batch_id?: string | null;
  uploaded_by?: string | null;
  /** When the current rejection was recorded. Review uses this for the delete countdown. */
  rejected_at?: string | null;
  /** Approver asked the 30-day cleanup to leave this rejection's files in place. */
  keep_rejected?: boolean;
  /** Set once every stored copy of a rejected file has been deleted. The row stays. */
  purged_at?: string | null;
  /** Review only: the uploader's display name, when they are an ALMDAM person with one. */
  uploader_name?: string | null;
};

export type AssetVersion = {
  id: string;
  version_number: number;
  cloudinary_public_id: string;
  cloudinary_url: string;
  filename: string;
  mime_type: string;
  file_size_bytes: number;
  uploaded_by: string | null;
  created_at: string;
};

export type AssetDetail = Asset & {
  uploaded_by: string | null;
  submitted_at: string;
  approved_at: string | null;
  approved_by: string | null;
  rejected_at: string | null;
  rejected_by: string | null;
  restricted_at: string | null;
  updated_at: string;
  current_version_id: string | null;
  versions: AssetVersion[];
  /** Who made it (one or more), in order. Empty only before the Creator migration is applied. */
  creators: AssetCreator[];
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

/** Both pixels, or nothing. Out of range is ignored so a bad client value never fails the upload. */
export function parsePixelPair(width: unknown, height: unknown): { width: number; height: number } | null {
  const w = typeof width === "number" ? width : Number(String(width ?? "").trim());
  const h = typeof height === "number" ? height : Number(String(height ?? "").trim());
  if (!Number.isInteger(w) || !Number.isInteger(h)) return null;
  if (w < 1 || h < 1 || w > 30000 || h > 30000) return null;
  return { width: w, height: h };
}

function asPixel(value: number | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function asBool(value: boolean | string | null | undefined): boolean | null {
  if (value === true || value === "true") return true;
  if (value === false || value === "false") return false;
  return null;
}

/** `to_jsonb` so a missing width column reads as null instead of failing the library. */
const PIXEL_SQL = `(to_jsonb(a)->>'width')::int as width, (to_jsonb(a)->>'height')::int as height`;

/**
 * Runs `withColumn`; on a database without `original_storage` yet (42703) runs `without`.
 * Inside a transaction, so a savepoint keeps the rest of it alive.
 */
async function queryOriginalStorage(
  client: { query: (sql: string, params?: unknown[]) => Promise<unknown> },
  withColumn: string,
  without: string,
  params: unknown[],
): Promise<void> {
  await client.query("savepoint original_storage_column");
  try {
    await client.query(withColumn, params);
    await client.query("release savepoint original_storage_column");
  } catch (error) {
    if (pgErrorCode(error) !== "42703") throw error;
    await client.query("rollback to savepoint original_storage_column");
    await client.query(without, params);
  }
}

type Queryable = { query: (sql: string, params?: unknown[]) => Promise<unknown> };

/** A new rejection starts the 30-day clock. Missing column (migration not applied) is ignored. */
async function clearRejectedKeep(client: Queryable, id: string | readonly string[]): Promise<void> {
  await client.query("savepoint rejected_keep");
  try {
    await client.query(`update asset_library.assets set keep_rejected = false where id = any($1::uuid[])`, [
      typeof id === "string" ? [id] : [...id],
    ]);
    await client.query("release savepoint rejected_keep");
  } catch (error) {
    if (pgErrorCode(error) !== "42703") throw error;
    await client.query("rollback to savepoint rejected_keep");
    await client.query("release savepoint rejected_keep");
  }
}

/** A new file version replaces the rejected copies, so the purge mark and keep flag go away. */
async function clearRejectedRetention(client: Queryable, id: string): Promise<void> {
  await client.query("savepoint rejected_retention");
  try {
    await client.query(
      `update asset_library.assets set keep_rejected = false, purged_at = null where id = $1`,
      [id],
    );
    await client.query("release savepoint rejected_retention");
  } catch (error) {
    if (pgErrorCode(error) !== "42703") throw error;
    await client.query("rollback to savepoint rejected_retention");
    await client.query("release savepoint rejected_retention");
  }
}

async function writePixels(sql: string, params: unknown[]): Promise<void> {
  try {
    await db().query(sql, params);
  } catch (error) {
    if (pgErrorCode(error) === "42703") return;
    throw error;
  }
}

/** Save width and height found on demand. A missing column is ignored. */
export async function rememberAssetPixels(
  id: string,
  width: number,
  height: number,
  hasAlpha: boolean | null,
): Promise<void> {
  if (hasAlpha == null) {
    await writePixels(`update asset_library.assets set width = $2, height = $3 where id = $1`, [id, width, height]);
    return;
  }
  await writePixels(`update asset_library.assets set width = $2, height = $3, has_alpha = $4 where id = $1`, [
    id,
    width,
    height,
    hasAlpha,
  ]);
}

/** Top-level MIME types the library filter supports. */
export const ASSET_TYPES = ["image", "video", "application", "text"] as const;
export type AssetType = (typeof ASSET_TYPES)[number];

/** Home content-type pills. Docs = application/* and text/*. */
export const CONTENT_FILTERS = ["image", "video", "document"] as const;
export type ContentFilter = (typeof CONTENT_FILTERS)[number];

export const ASSET_SORTS = ["updated", "popular"] as const;
/** `ranked` is the Library's order (lib/search-ranking-rules.ts); it needs `ranking`. */
/** `created_asc` is oldest first (Review's single upload or person, a screen at a time). */
export type AssetSort = (typeof ASSET_SORTS)[number] | "created" | "created_asc" | "ranked";

/** What `sort: "ranked"` needs beyond the filter. Built by lib/search-ranking.ts. */
export type AssetRanking = {
  weights: RankingWeights;
  /** The words, for keyword match tiers. Ignored when `matchIds` (smart search) is set. */
  q?: string;
  /** Lowercase email of the person searching, for their own download history. */
  email?: string | null;
  affinity?: readonly FacilityAffinity[];
  /** ISO time the order is worked out for (infinite scroll keeps it across batches); default now. */
  asOf?: string | null;
};

const FACILITIES_JSON = `coalesce(
  (select json_agg(json_build_object('id', f.id::text, 'name', f.name) order by case when lower(f.name) = 'corporate' then 0 else 1 end, f.name)
     from asset_library.asset_facilities af
     join asset_library.facilities f on f.id = af.facility_id
    where af.asset_id = a.id),
  '[]'::json
) as facilities`;

const AI_TAGS_JSON = `coalesce(
  (select json_agg(json_build_object('name', t.name, 'confidence', aat.confidence) order by aat.confidence desc nulls last, t.name)
     from asset_library.asset_ai_tags aat
     join asset_library.ai_tags t on t.id = aat.ai_tag_id
    where aat.asset_id = a.id),
  '[]'::json
) as ai_tags`;

function asFacilities(value: Facility[] | string | null | undefined): Facility[] {
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      return Array.isArray(parsed) ? (parsed as Facility[]) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function asAiTags(value: AiTag[] | string | null | undefined): AiTag[] {
  const rows = (() => {
    if (Array.isArray(value)) return value;
    if (typeof value === "string") {
      try {
        const parsed = JSON.parse(value) as unknown;
        return Array.isArray(parsed) ? parsed : [];
      } catch {
        return [];
      }
    }
    return [];
  })();
  return rows.flatMap((row) => {
    if (!row || typeof row !== "object") return [];
    const name = "name" in row && typeof row.name === "string" ? row.name.trim() : "";
    if (!name) return [];
    const raw = "confidence" in row ? row.confidence : null;
    const n = raw == null ? null : Number(raw);
    return [{ name, confidence: n != null && Number.isFinite(n) ? n : null }];
  });
}

export async function listFacilities(): Promise<Facility[]> {
  const { rows } = await db().query<Facility>(
    "select id, name from asset_library.facilities order by case when lower(name) = 'corporate' then 0 else 1 end, name",
  );
  return rows;
}

export async function listDescriptiveTags(): Promise<string[]> {
  const { rows } = await db().query<{ name: string }>(
    "select name from asset_library.descriptive_tags order by lower(name)",
  );
  return rows.map((r) => r.name);
}

export type AssetListFilter = {
  /** May include the sentinel `"null"` for unassigned (no join rows). Match is ANY of the selected facilities. */
  facilityIds?: string[];
  type?: AssetType | ContentFilter;
  status?: AssetStatus | AssetStatus[]; // defaults to all statuses when omitted
  source?: AssetSource;
  uploadLinkId?: string;
  /** Only files with no outside upload link (Review's per-person groups). */
  noUploadLink?: boolean;
  /** One upload (`upload_batch_id`), for Review's single-upload page. */
  uploadBatchId?: string;
  /** The uploader as Review groups key them (`uploaderKey` in lib/review-groups.ts). */
  uploaderKey?: string;
  /** Case-insensitive substring on filename, descriptive tag, AI tag, or facility name. */
  q?: string;
  excludeAssetIds?: string[];
  /** Hide files that belong to a Branding kit (the Library shows one Branding card per logo instead). */
  excludeCoreKitMembers?: boolean;
  /**
   * Creator filter keys (`asset_creators`: the email when there is one, else the lowercased name).
   * Match is ANY of them. Needs 20261023120000_asset_creators.sql.
   */
  creatorKeys?: string[];
  /**
   * Ordered ids from hybrid search. When set, replaces `q` (an empty list matches nothing).
   * Popular sort still orders by view count; other sorts follow this order.
   */
  matchIds?: string[];
  /**
   * "Only files I can fully use" (batch 10-28, item 3): approved and not expired, and when `onlyIds`
   * is set (a Guest's Full-access files) only those ids. An empty list matches nothing.
   */
  usable?: { onlyIds: string[] | null };
};

/**
 * The uploader key Review groups by (`uploaderKey` in lib/review-groups.ts): the email inside
 * "Name <email>", else the whole `uploaded_by`, trimmed and lower case; "unknown" when empty.
 */
export const UPLOADER_KEY_SQL = `coalesce(nullif(lower(coalesce(substring(btrim(coalesce(a.uploaded_by, '')) from '<([^>]+)>'), btrim(coalesce(a.uploaded_by, '')))), ''), 'unknown')`;

/** Shared WHERE for list and count queries. Alias is `a`. */
export function buildAssetListFilter(filter: AssetListFilter): {
  where: string;
  params: (string | null | string[])[];
  /** 1-based param index of `matchIds`, when that list is non-empty. */
  matchParam: number | null;
} {
  const conditions: string[] = [];
  const params: (string | null | string[])[] = [];

  if (filter.facilityIds && filter.facilityIds.length > 0) {
    const wantUnassigned = filter.facilityIds.includes("null");
    const uuids = filter.facilityIds.filter((id) => id !== "null");
    const facilityMatch: string[] = [];
    if (uuids.length > 0) {
      params.push(uuids);
      facilityMatch.push(`exists (
        select 1 from asset_library.asset_facilities af
         where af.asset_id = a.id and af.facility_id = any($${params.length}::uuid[])
      )`);
    }
    if (wantUnassigned) {
      facilityMatch.push(`not exists (
        select 1 from asset_library.asset_facilities af where af.asset_id = a.id
      )`);
    }
    if (facilityMatch.length > 0) {
      conditions.push(`(${facilityMatch.join(" or ")})`);
    }
  }

  if (filter.type === "document") {
    conditions.push(`split_part(a.mime_type, '/', 1) in ('application', 'text')`);
  } else if (filter.type) {
    params.push(filter.type);
    conditions.push(`split_part(a.mime_type, '/', 1) = $${params.length}`);
  }

  if (filter.status) {
    const statuses = Array.isArray(filter.status) ? filter.status : [filter.status];
    params.push(statuses);
    conditions.push(`a.status = any($${params.length}::asset_library.asset_status[])`);
  }

  if (filter.source) {
    params.push(filter.source);
    conditions.push(`a.source = $${params.length}::asset_library.asset_source`);
  }

  if (filter.uploadLinkId) {
    params.push(filter.uploadLinkId);
    conditions.push(`a.upload_link_id = $${params.length}::uuid`);
  }
  if (filter.noUploadLink) conditions.push("a.upload_link_id is null");
  if (filter.uploadBatchId) {
    params.push(filter.uploadBatchId);
    // Read through to_jsonb, like the column itself, so a database without it matches nothing.
    conditions.push(`(to_jsonb(a)->>'upload_batch_id') = $${params.length}::text`);
  }
  if (filter.uploaderKey) {
    params.push(filter.uploaderKey);
    conditions.push(`${UPLOADER_KEY_SQL} = $${params.length}::text`);
  }

  const creatorKeys = [...new Set((filter.creatorKeys ?? []).map((key) => key.trim().toLowerCase()).filter(Boolean))];
  if (creatorKeys.length > 0) {
    params.push(creatorKeys);
    conditions.push(`exists (
      select 1 from asset_library.asset_creators cr
       where cr.asset_id = a.id
         and ${CREATOR_KEY_SQL} = any($${params.length}::text[])
    )`);
  }

  let matchParam: number | null = null;
  if (filter.matchIds) {
    const ids = [...new Set(filter.matchIds.filter((id) => isUuid(id)))];
    if (ids.length === 0) {
      conditions.push("false");
    } else {
      params.push(ids);
      matchParam = params.length;
      conditions.push(`a.id = any($${matchParam}::uuid[])`);
    }
  }

  // Keyword search (lib/search-match-sql.ts): the whole text in a name, facility, tag, AI tag,
  // Branding kit, or Creator, or every word on its own ("flyer Joe made" finds Joe's flyers).
  const q = filter.matchIds ? "" : filter.q?.trim();
  if (q) {
    const match = keywordMatchSql(q, params as unknown[]);
    if (match) conditions.push(match);
  }

  if (filter.usable) {
    conditions.push(`a.status = 'approved' and a.expired_at is null`);
    if (filter.usable.onlyIds) {
      const ids = [...new Set(filter.usable.onlyIds.filter((id) => isUuid(id)))];
      if (ids.length === 0) conditions.push("false");
      else {
        params.push(ids);
        conditions.push(`a.id = any($${params.length}::uuid[])`);
      }
    }
  }

  if (filter.excludeCoreKitMembers) {
    conditions.push(`not exists (
      select 1 from asset_library.core_kit_variants v where v.asset_id = a.id
    )`);
  }

  if (filter.excludeAssetIds && filter.excludeAssetIds.length > 0) {
    const ids = filter.excludeAssetIds.filter((id) => isUuid(id));
    if (ids.length > 0) {
      params.push(ids);
      conditions.push(`a.id <> all($${params.length}::uuid[])`);
    }
  }

  const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
  return { where, params, matchParam };
}

export async function countAssets(filter: AssetListFilter): Promise<number> {
  const { where, params } = buildAssetListFilter(filter);
  const { rows } = await db().query<{ n: number }>(
    `select count(*)::int as n from asset_library.assets a ${where}`,
    params,
  );
  return rows[0]?.n ?? 0;
}

function queryAssets<T extends QueryResultRow>(sql: string, params: unknown[]): Promise<QueryResult<T>> {
  return db().query<T>(sql, params);
}

/**
 * The ranked Library list scores every matching file before the page is cut, which makes
 * Postgres's cost estimate large enough to switch on JIT compilation; compiling the score took
 * far longer than running it (about 0.9 s against 10 ms on 5,000 files). JIT is turned off for
 * this one statement only (SET LOCAL inside its own transaction).
 */
async function queryWithoutJit<T extends QueryResultRow>(sql: string, params: unknown[]): Promise<QueryResult<T>> {
  const client = await db().connect();
  try {
    await client.query("begin; set local jit = off");
    const result = await client.query<T>(sql, params);
    await client.query("commit");
    return result;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function listAssets(
  filter: AssetListFilter & {
    /** created = insert time (review/galleries). updated/popular used on home. */
    sort?: AssetSort;
    limit?: number;
    offset?: number;
    /** Review list/rows. Home, library, collections, and public galleries omit this. */
    includeAiTags?: boolean;
    /** Required for `sort: "ranked"`. */
    ranking?: AssetRanking;
  },
): Promise<Asset[]> {
  const { where, params, matchParam } = buildAssetListFilter(filter);
  const sort = filter.sort ?? "created";
  let orderBy: string;
  let rankJoins = "";
  let rankScore = "0::float8";
  let rankPrimary = "0::float8";
  if (sort === "ranked") {
    const ranking = filter.ranking;
    if (!ranking) throw new Error("A ranked list needs ranking weights.");
    // Parameters are added only for signals that count, so every one is used by the SQL.
    const w = ranking.weights;
    let relevanceSql: string | null = null;
    if (w.relevance > 0 && matchParam) relevanceSql = hybridRelevanceSql(matchParam);
    else if (w.relevance > 0 && !filter.matchIds && ranking.q?.trim()) {
      relevanceSql = keywordRelevanceSql(ranking.q.trim(), params as unknown[]);
    }
    let emailParam: number | null = null;
    if (w.history > 0 && ranking.email?.trim()) {
      params.push(ranking.email.trim().toLowerCase());
      emailParam = params.length;
    }
    const facilities: { param: number; weight: number }[] = [];
    if (w.facility > 0) {
      for (const row of ranking.affinity ?? []) {
        if (!isUuid(row.facilityId) || !Number.isFinite(row.weight) || row.weight <= 0) continue;
        params.push(row.facilityId);
        facilities.push({ param: params.length, weight: Math.min(1, row.weight) });
      }
    }
    // No words (and no smart-search match list): the Library's default order, most popular first.
    const browse = !matchParam && !filter.matchIds && !ranking.q?.trim();
    let asOfParam: number | null = null;
    // Only when a signal reads the clock (rankScoreSql), so every parameter is used by the SQL.
    const readsClock = w.newness > 0 || w.popularity > 0 || (w.history > 0 && emailParam != null);
    if (readsClock && ranking.asOf && Number.isFinite(Date.parse(ranking.asOf))) {
      params.push(new Date(ranking.asOf).toISOString());
      asOfParam = params.length;
    }
    const ranked = rankScoreSql({ weights: ranking.weights, relevanceSql, emailParam, facilities, browse, asOfParam });
    rankJoins = ranked.joins;
    rankScore = ranked.score;
    if (ranked.primary) rankPrimary = `(${ranked.primary})::float8`;
    orderBy = `${ranked.primary ? `${ranked.primary} desc, ` : ""}(${ranked.score}) desc, a.created_at desc, a.id desc`;
  } else {
    orderBy =
      matchParam && sort !== "popular"
        ? `array_position($${matchParam}::uuid[], a.id)`
        : sort === "popular"
          ? "a.view_count desc, a.updated_at desc, a.id desc"
          : sort === "updated"
            ? "a.updated_at desc, a.id desc"
            : sort === "created_asc"
              ? "a.created_at asc, a.id asc"
              : "a.created_at desc, a.id desc";
  }
  const limitNum =
    typeof filter.limit === "number" && filter.limit > 0 ? Math.min(Math.floor(filter.limit), 500) : null;
  const offsetNum =
    limitNum != null && typeof filter.offset === "number" && filter.offset > 0
      ? Math.min(Math.floor(filter.offset), 100_000)
      : 0;
  const limit =
    limitNum != null ? ` limit ${limitNum}${offsetNum > 0 ? ` offset ${offsetNum}` : ""}` : "";

  const columns = `a.id, a.cloudinary_public_id, a.cloudinary_url, a.filename, a.mime_type,
            a.file_size_bytes::float8 as file_size_bytes, ${PIXEL_SQL}, a.status, a.source,
            a.upload_link_id::text as upload_link_id,
            (select ul.name from asset_library.upload_links ul where ul.id = a.upload_link_id) as upload_link_name,
            a.uploaded_by,
            (to_jsonb(a)->>'upload_batch_id') as upload_batch_id,
            (to_jsonb(a)->>'has_alpha') as has_alpha,
            a.created_at::text as created_at,
            a.rejected_at::text as rejected_at,
            (to_jsonb(a)->>'keep_rejected') as keep_rejected,
            (to_jsonb(a)->>'purged_at') as purged_at,
            a.rejection_reason,
            a.restriction_reason,
            a.expires_at::text as expires_at,
            a.expiry_action,
            a.expired_at::text as expired_at,
            a.embedded_metadata,
            (select v.kit_id::text from asset_library.core_kit_variants v where v.asset_id = a.id) as core_kit_id,
            ${FACILITIES_JSON},
            coalesce(
              (select array_agg(t.name order by t.name)
                 from asset_library.asset_descriptive_tags adt
                 join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
                where adt.asset_id = a.id),
              '{}'::text[]
            ) as tags${
              filter.includeAiTags
                ? `,
            ${AI_TAGS_JSON}`
                : ""
            }`;
  // Ranked: score and cut the page on ids first, then build tags and facilities for that page
  // only (otherwise Postgres builds them for every matching file before sorting).
  const { rows } = await (sort === "ranked"
    ? queryWithoutJit<Asset>(
        `select ${columns}
           from (
             select a.id as page_id, ${rankPrimary} as page_primary, (${rankScore}) as page_score, a.created_at as page_created
               from asset_library.assets a
               ${rankJoins}
               ${where}
              order by ${orderBy}${limit}
           ) page
           join asset_library.assets a on a.id = page.page_id
          order by page.page_primary desc, page.page_score desc, page.page_created desc, a.id desc`,
        params,
      )
    : queryAssets<Asset>(
        `select ${columns}
           from asset_library.assets a
          ${where}
          order by ${orderBy}${limit}`,
        params,
      ));
  return rows.map((row) => ({
    ...row,
    facilities: asFacilities(row.facilities),
    ai_tags: filter.includeAiTags ? asAiTags(row.ai_tags) : [],
    core_kit_id: row.core_kit_id ?? null,
    rejection_reason: row.rejection_reason ?? null,
    restriction_reason: row.restriction_reason ?? null,
    expires_at: row.expires_at ?? null,
    expiry_action: row.expiry_action === "archive" ? "archive" : "restrict",
    expired_at: row.expired_at ?? null,
    embedded_metadata: normalizeEmbedded(row.embedded_metadata),
    width: asPixel(row.width),
    height: asPixel(row.height),
    has_alpha: asBool(row.has_alpha),
    upload_batch_id: row.upload_batch_id ?? null,
    uploaded_by: row.uploaded_by ?? null,
    rejected_at: row.rejected_at ?? null,
    keep_rejected: parseKeepRejected(row.keep_rejected),
    purged_at: parsePurgedAt(row.purged_at),
  }));
}

const ASSET_DETAIL_SELECT = `select a.id, a.cloudinary_public_id, a.cloudinary_url, a.filename, a.mime_type,
            a.file_size_bytes::float8 as file_size_bytes, ${PIXEL_SQL}, a.status, a.source,
            a.upload_link_id::text as upload_link_id,
            (select ul.name from asset_library.upload_links ul where ul.id = a.upload_link_id) as upload_link_name,
            a.created_at::text as created_at,
            a.uploaded_by, a.submitted_at::text as submitted_at,
            a.approved_at::text as approved_at, a.approved_by,
            a.rejected_at::text as rejected_at, a.rejected_by,
            (to_jsonb(a)->>'keep_rejected') as keep_rejected,
            (to_jsonb(a)->>'purged_at') as purged_at,
            a.rejection_reason,
            a.restriction_reason, a.restricted_at::text as restricted_at,
            a.expires_at::text as expires_at,
            a.expiry_action,
            a.expired_at::text as expired_at,
            a.embedded_metadata,
            a.updated_at::text as updated_at,
            a.current_version_id::text as current_version_id,
            ${FACILITIES_JSON},
            coalesce(
              (select array_agg(t.name order by t.name)
                 from asset_library.asset_descriptive_tags adt
                 join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
                where adt.asset_id = a.id),
              '{}'::text[]
            ) as tags,
            ${AI_TAGS_JSON}
       from asset_library.assets a`;

export async function getAsset(id: string): Promise<AssetDetail | null> {
  if (!isUuid(id)) return null;
  // Both reads at once: the file page waits on this, and an unknown id just discards the empty version list.
  const [{ rows }, { rows: versions }, creators] = await Promise.all([
    db().query<Omit<AssetDetail, "versions" | "creators">>(`${ASSET_DETAIL_SELECT} where a.id = $1`, [id]),
    db().query<AssetVersion>(
      `select id, version_number::int as version_number, cloudinary_public_id, cloudinary_url, filename, mime_type,
              file_size_bytes::float8 as file_size_bytes, uploaded_by, created_at::text as created_at
         from asset_library.asset_versions
        where asset_id = $1
        order by version_number desc`,
      [id],
    ),
    listAssetCreators([id]),
  ]);
  if (rows.length === 0) return null;
  return {
    ...rows[0],
    facilities: asFacilities(rows[0].facilities),
    ai_tags: asAiTags(rows[0].ai_tags),
    rejection_reason: rows[0].rejection_reason ?? null,
    keep_rejected: parseKeepRejected(rows[0].keep_rejected),
    purged_at: parsePurgedAt(rows[0].purged_at),
    embedded_metadata: normalizeEmbedded(rows[0].embedded_metadata),
    width: asPixel(rows[0].width),
    height: asPixel(rows[0].height),
    versions,
    creators: creators.get(id) ?? [],
  };
}

/** The name a file shows (`assets.filename`), or null for an unknown id. */
export async function currentFilename(id: string): Promise<string | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<{ filename: string }>(`select filename from asset_library.assets where id = $1`, [id]);
  return rows[0]?.filename ?? null;
}

/** `currentFilename` for many files in one query (unknown ids are left out). */
export async function currentFilenames(ids: readonly string[]): Promise<Map<string, string>> {
  const uuids = [...new Set(ids.filter(isUuid))];
  const out = new Map<string, string>();
  if (uuids.length === 0) return out;
  const { rows } = await db().query<{ id: string; filename: string }>(
    `select id::text as id, filename from asset_library.assets where id = any($1::uuid[])`,
    [uuids],
  );
  for (const row of rows) out.set(row.id, row.filename);
  return out;
}

export type AssetDownloadRow = {
  id: string;
  cloudinary_public_id: string;
  cloudinary_url: string;
  filename: string;
  mime_type: string;
  status: AssetStatus;
  restriction_reason: string | null;
  tags: string[];
  ai_tag_names: string[];
  width: number | null;
  height: number | null;
  has_alpha: boolean | null;
  /** Server only. Object key of the original when the file was over the Cloudinary limit. */
  original_storage_path: string | null;
  /** Server only. Which store holds that key: r2 or supabase. */
  original_storage: string | null;
  original_bytes: string | null;
  /** Set when the stored copies of a rejected file have been deleted. */
  purged_at: string | null;
  /** Set when the file's own expiry date passed (lib/asset-expiry.ts). Decides the watermark too. */
  expired_at: string | null;
};

/** One row for the download redirect. Skips versions, facilities, and metadata. */
export async function getAssetForDownload(id: string): Promise<AssetDownloadRow | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<AssetDownloadRow>(
    `select a.id, a.cloudinary_public_id, a.cloudinary_url, a.filename, a.mime_type,
            a.status::text as status,
            a.restriction_reason,
            ${PIXEL_SQL},
            (to_jsonb(a)->>'has_alpha') as has_alpha,
            (to_jsonb(a)->>'original_storage_path') as original_storage_path,
            (to_jsonb(a)->>'original_storage') as original_storage,
            (to_jsonb(a)->>'original_bytes') as original_bytes,
            (to_jsonb(a)->>'purged_at') as purged_at,
            (to_jsonb(a)->>'expired_at') as expired_at,
            coalesce(
              (select array_agg(t.name order by t.name)
                 from asset_library.asset_descriptive_tags adt
                 join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
                where adt.asset_id = a.id),
              '{}'::text[]
            ) as tags,
            coalesce(
              (select array_agg(t.name order by t.name)
                 from asset_library.asset_ai_tags aat
                 join asset_library.ai_tags t on t.id = aat.ai_tag_id
                where aat.asset_id = a.id),
              '{}'::text[]
            ) as ai_tag_names
       from asset_library.assets a
      where a.id = $1`,
    [id],
  );
  const row = rows[0];
  if (!row) return null;
  return {
    ...row,
    tags: row.tags ?? [],
    ai_tag_names: row.ai_tag_names ?? [],
    width: asPixel(row.width),
    height: asPixel(row.height),
    has_alpha: asBool(row.has_alpha),
    purged_at: parsePurgedAt(row.purged_at),
  };
}

export async function incrementAssetView(id: string): Promise<void> {
  if (!isUuid(id)) return;
  await db().query(`update asset_library.assets set view_count = view_count + 1 where id = $1`, [
    id,
  ]);
}

export class AssetNotFoundError extends Error {
  constructor() {
    super("Asset not found");
    this.name = "AssetNotFoundError";
  }
}

/** Activity fields for a change an AI app made for a person (shown with the AI badge). */
function aiAuditFields(aiConnectionId: string | null | undefined): Pick<AuditEntry, "actorKind" | "aiConnectionId"> {
  return aiConnectionId ? { actorKind: "ai", aiConnectionId } : {};
}

async function attachTags(client: PoolClient, assetId: string, tags: string[]): Promise<void> {
  for (const name of tags) {
    const { rows } = await client.query<{ id: string }>(
      `with ins as (
         insert into asset_library.descriptive_tags (name) values ($1)
         on conflict (lower(name)) do nothing
         returning id
       )
       select id from ins
       union all
       select id from asset_library.descriptive_tags where lower(name) = lower($1)
       limit 1`,
      [name],
    );
    await client.query(
      `insert into asset_library.asset_descriptive_tags (asset_id, descriptive_tag_id)
       values ($1, $2) on conflict do nothing`,
      [assetId, rows[0].id],
    );
  }
}

async function replaceTags(client: PoolClient, assetId: string, tags: string[]): Promise<void> {
  await client.query(`delete from asset_library.asset_descriptive_tags where asset_id = $1`, [
    assetId,
  ]);
  await attachTags(client, assetId, tags);
}

async function attachFacilities(client: PoolClient, assetId: string, facilityIds: string[]): Promise<void> {
  const unique = [...new Set(facilityIds.filter((id) => id && id !== "null"))];
  for (const facilityId of unique) {
    await client.query(
      `insert into asset_library.asset_facilities (asset_id, facility_id)
       values ($1, $2) on conflict do nothing`,
      [assetId, facilityId],
    );
  }
}

async function replaceFacilities(client: PoolClient, assetId: string, facilityIds: string[]): Promise<void> {
  await client.query(`delete from asset_library.asset_facilities where asset_id = $1`, [assetId]);
  await attachFacilities(client, assetId, facilityIds);
}

async function metadataSnapshots(assetIds: readonly string[]): Promise<Map<string, { facilityIds: string[]; tags: string[] }>> {
  const ids = [...new Set(assetIds)];
  const out = new Map<string, { facilityIds: string[]; tags: string[] }>();
  if (ids.length === 0) return out;
  for (const id of ids) out.set(id, { facilityIds: [], tags: [] });
  const [facilities, tags] = await Promise.all([
    db().query<{ asset_id: string; id: string }>(
      `select asset_id::text as asset_id, facility_id::text as id
         from asset_library.asset_facilities where asset_id = any($1::uuid[])`,
      [ids],
    ),
    db().query<{ asset_id: string; name: string }>(
      `select adt.asset_id::text as asset_id, t.name
         from asset_library.asset_descriptive_tags adt
         join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
        where adt.asset_id = any($1::uuid[])`,
      [ids],
    ),
  ]);
  for (const row of facilities.rows) out.get(row.asset_id)?.facilityIds.push(row.id);
  for (const row of tags.rows) out.get(row.asset_id)?.tags.push(row.name);
  for (const snap of out.values()) {
    snap.facilityIds.sort();
    snap.tags.sort();
  }
  return out;
}

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((v, i) => v === b[i]);

/** One file's part of a review save: its own labels and name (the decision is shared). */
export type ReviewApplyItem = {
  id: string;
  facilityIds?: string[];
  tags?: string[];
  /**
   * New file name, already checked with lib/file-rename-rules.ts (the extension is kept). The name
   * each version was uploaded with stays on asset_versions.
   */
  filename?: string;
  /** The review request this decision came through (closes as approved or rejected). */
  reviewRequestId?: string;
};

export type ReviewApplyInput = {
  status?: "approved" | "restricted" | "rejected";
  rejectionReason?: string;
  /** Signed-in staff email recorded on approve and reject. */
  actor?: string;
  actorUserId?: string | null;
  /** Set when an AI app made this change for the actor. */
  aiConnectionId?: string | null;
};

/** Persist facilities and/or descriptive tags, then optionally Approve / Restrict / soft-reject. */
export async function applyReview(id: string, input: ReviewApplyInput & Omit<ReviewApplyItem, "id">): Promise<void> {
  const { status, rejectionReason, actor, actorUserId, aiConnectionId, ...item } = input;
  const result = await applyReviewMany([{ id, ...item }], { status, rejectionReason, actor, actorUserId, aiConnectionId });
  if (result.failed.length > 0) throw result.failed[0].error;
}

/**
 * `applyReview` for many files in one transaction (Review's Approve all, Restrict all, Reject all).
 * Each file's labels and name are saved in their own savepoint: a file whose labels cannot be saved
 * is left exactly as it was and listed in `failed`; the others go on. The decision itself is one
 * update for every file that got that far, and their open review requests close in the same
 * transaction. Activity rows go out in one write and embeddings are scheduled after the response.
 * Labels that are already what the file has are not rewritten.
 */
export async function applyReviewMany(
  items: readonly ReviewApplyItem[],
  input: ReviewApplyInput,
): Promise<{ applied: string[]; failed: { id: string; error: unknown }[] }> {
  if (items.length === 0) return { applied: [], failed: [] };
  const actor = input.actor?.trim() || null;
  const reason = input.rejectionReason?.trim() ?? "";
  if (input.status === "rejected" && !reason) throw new Error("A reason is required.");
  if ((input.status === "rejected" || input.status === "approved") && !actor) {
    throw new Error("A signed-in actor is required.");
  }
  const labelled = items.filter((item) => item.facilityIds !== undefined || item.tags !== undefined);
  const before = await metadataSnapshots(labelled.map((item) => item.id));

  const applied: string[] = [];
  const failed: { id: string; error: unknown }[] = [];
  const renamed = new Set<string>();
  const client = await db().connect();
  try {
    await client.query("begin");
    for (const item of items) {
      const prior = before.get(item.id);
      const facilitiesChange =
        item.facilityIds !== undefined &&
        !(prior && sameList([...new Set(item.facilityIds.filter((f) => f && f !== "null"))].sort(), prior.facilityIds));
      const tagsChange = item.tags !== undefined && !(prior && sameList([...item.tags].sort(), prior.tags));
      if (!facilitiesChange && !tagsChange && item.filename === undefined) {
        applied.push(item.id);
        continue;
      }
      await client.query("savepoint review_item");
      try {
        if (facilitiesChange) await replaceFacilities(client, item.id, item.facilityIds!);
        if (tagsChange) await replaceTags(client, item.id, item.tags!);
        if (item.filename !== undefined) {
          const { rowCount } = await client.query(
            `update asset_library.assets set filename = $2 where id = $1 and filename is distinct from $2`,
            [item.id, item.filename],
          );
          if ((rowCount ?? 0) > 0) renamed.add(item.id);
        }
        await client.query("release savepoint review_item");
        applied.push(item.id);
      } catch (error) {
        await client.query("rollback to savepoint review_item");
        renamed.delete(item.id);
        failed.push({ id: item.id, error });
      }
    }
    if (input.status === "rejected" && applied.length > 0) {
      await client.query(
        `update asset_library.assets
            set status = 'rejected',
                approved_at = null,
                approved_by = null,
                rejection_reason = $1,
                rejected_at = now(),
                rejected_by = $2,
                restriction_reason = null,
                restricted_at = null,
                restricted_by = null
          where id = any($3::uuid[])`,
        [reason, actor, applied],
      );
      await clearRejectedKeep(client, applied);
    } else if (input.status === "approved" && applied.length > 0) {
      await client.query(
        `update asset_library.assets
            set status = 'approved',
                approved_at = now(),
                approved_by = $1,
                rejection_reason = null,
                rejected_at = null,
                rejected_by = null,
                restriction_reason = null,
                restricted_at = null,
                restricted_by = null
          where id = any($2::uuid[])`,
        [actor, applied],
      );
    } else if (input.status === "restricted" && applied.length > 0) {
      await client.query(
        `update asset_library.assets
            set status = 'restricted',
                approved_at = null,
                approved_by = null,
                rejection_reason = null,
                rejected_at = null,
                rejected_by = null,
                restriction_reason = 'manual',
                restricted_at = now(),
                restricted_by = $2
          where id = any($1::uuid[])`,
        [applied, actor],
      );
    }
    if (input.status && applied.length > 0) {
      // A decided file is no longer waiting for review: its open review requests close with it.
      const decidedStatus = input.status;
      const own = items.filter((item) => item.reviewRequestId && applied.includes(item.id));
      if (own.length > 0 && (decidedStatus === "approved" || decidedStatus === "rejected")) {
        for (const item of own) {
          await closeReviewRequestsForDecision(client, item.id, actor || "unknown", {
            requestId: item.reviewRequestId!,
            outcome: decidedStatus,
          });
        }
      }
      await closeReviewRequestsForDecision(client, applied, actor || "unknown");
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }

  const entries: AuditEntry[] = [];
  const itemsById = new Map(items.map((item) => [item.id, item]));
  for (const id of applied) {
    const item = itemsById.get(id)!;
    if (renamed.has(id)) {
      // The names themselves stay out of Activity (file names can carry patient names; lib/audit.ts
      // scrubs them). The uploaded name stays on the version row.
      entries.push({
        actorUserId: input.actorUserId,
        actorEmail: actor,
        ...aiAuditFields(input.aiConnectionId),
        action: "asset.rename",
        entityType: "asset",
        entityId: id,
        assetId: id,
        after: { renamed: true },
        summary: buildAuditSummary({ action: "asset.rename", actorEmail: actor }),
      });
    }
    if (input.status === "approved" || input.status === "restricted" || input.status === "rejected") {
      const action =
        input.status === "approved" ? "asset.approve" : input.status === "restricted" ? "asset.restrict" : "asset.reject";
      entries.push({
        actorUserId: input.actorUserId,
        actorEmail: actor,
        ...aiAuditFields(input.aiConnectionId),
        action,
        entityType: "asset",
        entityId: id,
        assetId: id,
        summary: buildAuditSummary({ action, actorEmail: actor }),
      });
    }
    const prior = before.get(id);
    if (prior && (item.facilityIds !== undefined || item.tags !== undefined)) {
      const changedBefore: Record<string, string[]> = {};
      const changedAfter: Record<string, string[]> = {};
      if (item.facilityIds !== undefined) {
        const next = [...item.facilityIds].sort();
        if (next.join("\0") !== prior.facilityIds.join("\0")) {
          changedBefore.facilityIds = prior.facilityIds;
          changedAfter.facilityIds = next;
        }
      }
      if (item.tags !== undefined) {
        const next = [...item.tags].sort();
        if (next.join("\0") !== prior.tags.join("\0")) {
          changedBefore.tags = prior.tags;
          changedAfter.tags = next;
        }
      }
      if (Object.keys(changedAfter).length > 0) {
        entries.push({
          actorUserId: input.actorUserId,
          actorEmail: actor,
          ...aiAuditFields(input.aiConnectionId),
          action: "asset.metadata_edit",
          entityType: "asset",
          entityId: id,
          assetId: id,
          before: changedBefore,
          after: changedAfter,
          summary: buildAuditSummary({
            action: "asset.metadata_edit",
            actorEmail: actor,
            detail: Object.keys(changedAfter).join(", "),
          }),
        });
      }
    }
  }
  if (entries.length > 0) logAudit(entries);
  const embed = applied.filter((id) => {
    const item = itemsById.get(id)!;
    return input.status === "approved" || item.facilityIds !== undefined || item.tags !== undefined || renamed.has(id);
  });
  if (embed.length > 0) {
    const { scheduleEmbedding } = await import("./embeddings");
    scheduleEmbedding(embed);
  }
  return { applied, failed };
}

const RELEASE_STILL_BLOCKS =
  "A linked photo release has expired or was revoked, so this asset is now Restricted.";

/**
 * Puts a restricted file back to Approved and clears the restriction fields.
 * An expiry restriction also clears the expiry so the nightly job does not put it back.
 * A still-ended photo release blocks this the same way Approve does.
 */
export async function liftAssetRestriction(
  id: string,
  actor: { id: string; email: string },
  options: { blockOnRelease: boolean },
): Promise<{ error: string; status: number } | { ok: true }> {
  if (!isUuid(id)) return { error: "Not found", status: 404 };
  const email = actor.email.trim();
  if (!email) return { error: "A signed-in actor is required.", status: 400 };
  if (options.blockOnRelease) {
    try {
      const { rows } = await db().query<{ revoked_at: string | null; expires_on: string | null }>(
        `select r.revoked_at::text as revoked_at, r.expires_on::text as expires_on
           from asset_library.asset_releases ar
           join asset_library.photo_releases r on r.id = ar.release_id
          where ar.asset_id = $1::uuid and ar.removed_at is null`,
        [id],
      );
      if (assetRestrictionFor(rows, utcToday())) {
        return { error: RELEASE_STILL_BLOCKS, status: 409 };
      }
    } catch (error) {
      if (!isMissingRelation(error)) throw error;
    }
  }
  const { rows } = await db().query<{ id: string }>(
    `update asset_library.assets
        set status = 'approved',
            approved_at = now(),
            approved_by = $1,
            rejection_reason = null,
            rejected_at = null,
            rejected_by = null,
            expired_at = case when restriction_reason = 'asset_expired' then null else expired_at end,
            pre_expiry_status = case when restriction_reason = 'asset_expired' then null else pre_expiry_status end,
            expires_at = case when restriction_reason = 'asset_expired' then null else expires_at end,
            restriction_reason = null,
            restricted_at = null,
            restricted_by = null
      where id = $2::uuid and status = 'restricted'
      returning id::text as id`,
    [email, id],
  );
  if (!rows[0]) return { error: "This file is not restricted.", status: 409 };
  const { scheduleEmbedding } = await import("./embeddings");
  scheduleEmbedding([id]);
  logAudit({
    actorUserId: actor.id,
    actorEmail: email,
    action: "asset.unrestrict",
    entityType: "asset",
    entityId: id,
    assetId: id,
    summary: buildAuditSummary({ action: "asset.unrestrict", actorEmail: email }),
  });
  return { ok: true };
}

export async function bulkEnrichAssets(
  ids: string[],
  input: { facilityIds?: string[]; tags?: string[]; actorEmail?: string | null; actorUserId?: string | null },
): Promise<void> {
  if (ids.length === 0) return;
  const prior = new Map<string, { facilityIds: string[]; tags: string[] }>();
  if (input.facilityIds !== undefined || input.tags !== undefined) {
    for (const id of ids) prior.set(id, { facilityIds: [], tags: [] });
    if (input.facilityIds !== undefined) {
      const facilities = await db().query<{ asset_id: string; facility_id: string }>(
        `select asset_id::text, facility_id::text
           from asset_library.asset_facilities
          where asset_id = any($1::uuid[])`,
        [ids],
      );
      for (const row of facilities.rows) prior.get(row.asset_id)?.facilityIds.push(row.facility_id);
    }
    if (input.tags !== undefined) {
      const tags = await db().query<{ asset_id: string; name: string }>(
        `select adt.asset_id::text, t.name
           from asset_library.asset_descriptive_tags adt
           join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
          where adt.asset_id = any($1::uuid[])`,
        [ids],
      );
      for (const row of tags.rows) prior.get(row.asset_id)?.tags.push(row.name);
    }
  }
  const client = await db().connect();
  try {
    await client.query("begin");
    if (input.facilityIds !== undefined) {
      await client.query(`delete from asset_library.asset_facilities where asset_id = any($1::uuid[])`, [
        ids,
      ]);
      for (const id of ids) {
        await attachFacilities(client, id, input.facilityIds);
      }
    }
    if (input.tags !== undefined) {
      await client.query(
        `delete from asset_library.asset_descriptive_tags where asset_id = any($1::uuid[])`,
        [ids],
      );
      for (const id of ids) {
        await attachTags(client, id, input.tags);
      }
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
  const nextFacilities = input.facilityIds !== undefined ? [...input.facilityIds].sort() : null;
  const nextTags = input.tags !== undefined ? [...input.tags].sort() : null;
  const entries: AuditEntry[] = [];
  for (const assetId of ids) {
    const was = prior.get(assetId) ?? { facilityIds: [], tags: [] };
    const changedBefore: Record<string, string[]> = {};
    const changedAfter: Record<string, string[]> = {};
    if (nextFacilities && [...was.facilityIds].sort().join("\0") !== nextFacilities.join("\0")) {
      changedBefore.facilityIds = [...was.facilityIds].sort();
      changedAfter.facilityIds = nextFacilities;
    }
    if (nextTags && [...was.tags].sort().join("\0") !== nextTags.join("\0")) {
      changedBefore.tags = [...was.tags].sort();
      changedAfter.tags = nextTags;
    }
    if (Object.keys(changedAfter).length === 0) continue;
    entries.push({
      actorUserId: input.actorUserId,
      actorEmail: input.actorEmail,
      action: "asset.metadata_edit",
      entityType: "asset",
      entityId: assetId,
      assetId,
      before: changedBefore,
      after: changedAfter,
      summary: buildAuditSummary({
        action: "asset.metadata_edit",
        actorEmail: input.actorEmail,
        detail: Object.keys(changedAfter).join(", "),
      }),
    });
  }
  if (entries.length > 0) logAudit(entries);
  if (input.facilityIds !== undefined || input.tags !== undefined) {
    const { scheduleEmbedding } = await import("./embeddings");
    scheduleEmbedding(ids);
  }
}

/** Cloudinary folder segment for a facility, e.g. "Nella's" -> "nella-s". */
export function facilitySlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/** First facility name in Corporate-pinned order, for the Cloudinary folder only. */
export async function firstFacilityName(facilityIds: string[]): Promise<string | null> {
  const unique = [...new Set(facilityIds.filter((id) => id && id !== "null"))];
  if (unique.length === 0) return null;
  const { rows } = await db().query<{ name: string }>(
    `select name from asset_library.facilities
      where id = any($1::uuid[])
      order by case when lower(name) = 'corporate' then 0 else 1 end, name
      limit 1`,
    [unique],
  );
  return rows[0]?.name ?? null;
}

type DuplicateMatchRow = Omit<DuplicateMatch, "kind">;

function toDuplicateMatch(row: DuplicateMatchRow, kind: DuplicateMatch["kind"]): DuplicateMatch {
  return {
    id: row.id,
    filename: row.filename,
    cloudinary_url: row.cloudinary_url,
    mime_type: row.mime_type,
    file_size_bytes: row.file_size_bytes,
    status: row.status,
    kind,
  };
}

/** Exact SHA-256. No status filter — pending, approved, restricted, and rejected all match. */
export async function findAssetsByContentSha256(
  hashes: string[],
  opts?: { uploadLinkId?: string },
): Promise<Record<string, DuplicateMatch>> {
  const unique = [...new Set(hashes.filter((h) => isSha256Hex(h)))];
  if (unique.length === 0) return {};
  const uploadLinkId = opts?.uploadLinkId ?? null;
  const { rows } = await db().query<DuplicateMatchRow & { content_sha256: string }>(
    // UNION instead of an OR'd EXISTS so each branch uses its content_sha256 index.
    `with h as (select unnest($1::text[]) as hash),
          m as (
            select h.hash, a.id as asset_id
              from h join asset_library.assets a on a.content_sha256 = h.hash
            union
            select h.hash, v.asset_id
              from h join asset_library.asset_versions v on v.content_sha256 = h.hash
          )
     select distinct on (m.hash)
            m.hash as content_sha256,
            a.id::text as id,
            a.filename,
            a.cloudinary_url,
            a.mime_type,
            a.file_size_bytes::float8 as file_size_bytes,
            a.status
       from m
       join asset_library.assets a on a.id = m.asset_id
      where ($2::uuid is null or a.upload_link_id = $2::uuid)
      order by m.hash, a.created_at desc, a.id desc`,
    [unique, uploadLinkId],
  );
  const out: Record<string, DuplicateMatch> = {};
  for (const row of rows) {
    out[row.content_sha256] = toDuplicateMatch(row, "hash");
  }
  return out;
}

/** Case-insensitive exact filename. Same scope as hash lookup; any status. */
export async function findAssetsByFilename(
  filenames: string[],
  opts?: { uploadLinkId?: string },
): Promise<Record<string, DuplicateMatch>> {
  const unique = [...new Set(filenames.map((n) => n.trim().toLowerCase()).filter(Boolean))];
  if (unique.length === 0) return {};
  const uploadLinkId = opts?.uploadLinkId ?? null;
  const { rows } = await db().query<DuplicateMatchRow & { filename_key: string }>(
    `select distinct on (lower(a.filename))
            lower(a.filename) as filename_key,
            a.id::text as id,
            a.filename,
            a.cloudinary_url,
            a.mime_type,
            a.file_size_bytes::float8 as file_size_bytes,
            a.status
       from asset_library.assets a
      where lower(a.filename) = any($1::text[])
        and ($2::uuid is null or a.upload_link_id = $2::uuid)
      order by lower(a.filename), a.created_at desc, a.id desc`,
    [unique, uploadLinkId],
  );
  const out: Record<string, DuplicateMatch> = {};
  for (const row of rows) {
    out[row.filename_key] = toDuplicateMatch(row, "filename");
  }
  return out;
}

/** Original kept in the private Storage bucket (see lib/large-upload.ts). */
export type StoredOriginal = {
  /** r2 for new uploads; supabase for the older Storage path. */
  storage: "r2" | "supabase";
  path: string;
  bytes: number;
  width: number | null;
  height: number | null;
};

export async function insertAsset(input: {
  id: string;
  cloudinaryPublicId: string;
  cloudinaryUrl: string;
  filename: string;
  mimeType: string;
  fileSizeBytes: number;
  facilityIds: string[];
  /** Regions (upload link's plus the uploader's picks). Skipped before 20261124120000_regions.sql. */
  regionIds?: readonly string[];
  uploadedBy: string | null;
  tags: string[];
  source?: AssetSource;
  status?: AssetStatus;
  uploadLinkId?: string | null;
  collectionIds?: string[];
  contentSha256: string;
  embeddedMetadata?: EmbeddedMetadata | null;
  expiresAt?: string | null;
  expiryAction?: "restrict" | "archive";
  /** When false, the caller sends one review notice for the whole upload. */
  reviewNotice?: boolean;
  width?: number | null;
  height?: number | null;
  hasAlpha?: boolean | null;
  uploadBatchId?: string | null;
  /** Original kept in Storage (file over the Cloudinary limit). */
  original?: StoredOriginal | null;
  /** Who uploaded it, and the AI connection when an AI app did it for them (Activity). */
  actorUserId?: string | null;
  aiConnectionId?: string | null;
  /**
   * "Who made this?", already resolved (lib/creators.ts resolveCreators). Written in the same
   * transaction as the file. Left out, the database records the uploader (migration
   * 20261023120000's default-Creator trigger reads uploaded_by).
   */
  creators?: readonly CreatorDraft[];
}): Promise<void> {
  const source = input.source ?? "manual";
  const status = input.status ?? "pending";
  const uploadLinkId = input.uploadLinkId ?? null;
  const collectionIds = input.collectionIds ?? [];
  const approvedBy = status === "approved" ? (input.uploadedBy ?? "upload_link") : null;
  const client = await db().connect();
  try {
    await client.query("begin");
    // A Storage original goes in the INSERT so the version-1 trigger copies it. A database
    // without those columns fails loudly here: such a file must not be recorded without its path.
    // An R2 original also writes original_storage = 'r2' (no column, no row: it must never be
    // read as a Supabase path). A Supabase original leaves it null; the normalize trigger from
    // 20261012160000 fills in 'supabase'.
    const original = input.original ?? null;
    await client.query(
      `insert into asset_library.assets
         (id, cloudinary_public_id, cloudinary_url, filename, mime_type, file_size_bytes,
          status, source, uploaded_by, upload_link_id, approved_at, approved_by, content_sha256,
          embedded_metadata, expires_at, expiry_action
          ${original ? ", original_storage_path, original_bytes, original_width, original_height" : ""}
          ${original?.storage === "r2" ? ", original_storage" : ""})
       values ($1, $2, $3, $4, $5, $6, $8::asset_library.asset_status,
               $9::asset_library.asset_source, $7, $10::uuid,
               case when $8 = 'approved' then now() else null end, $11, $12, $13::jsonb,
               $14::timestamptz, $15
               ${original ? ", $16, $17, $18, $19" : ""}
               ${original?.storage === "r2" ? ", $20" : ""})`,
      [
        input.id,
        input.cloudinaryPublicId,
        input.cloudinaryUrl,
        input.filename,
        input.mimeType,
        input.fileSizeBytes,
        input.uploadedBy,
        status,
        source,
        uploadLinkId,
        approvedBy,
        input.contentSha256,
        input.embeddedMetadata ? JSON.stringify(input.embeddedMetadata) : null,
        input.expiresAt ?? null,
        input.expiryAction ?? "restrict",
        ...(original ? [original.path, original.bytes, original.width, original.height] : []),
        ...(original?.storage === "r2" ? [original.storage] : []),
      ],
    );
    await attachFacilities(client, input.id, input.facilityIds);
    if (input.regionIds && input.regionIds.length > 0) await attachAssetRegions(client, input.id, input.regionIds);
    await attachTags(client, input.id, input.tags);
    if (input.creators && input.creators.length > 0) {
      await writeAssetCreators(client, input.id, input.creators, { origin: "upload", actorEmail: input.uploadedBy });
    }
    const uniqueCollections = [...new Set(collectionIds.filter((id) => isUuid(id)))];
    for (const collectionId of uniqueCollections) {
      await client.query(
        `insert into asset_library.collection_assets (collection_id, asset_id, position)
         select $1::uuid, $2::uuid, coalesce(max(position), -1) + 1
           from asset_library.collection_assets
          where collection_id = $1::uuid
         on conflict (collection_id, asset_id) do nothing`,
        [collectionId, input.id],
      );
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
  const pixels = parsePixelPair(input.width, input.height);
  if (pixels) {
    await writePixels(`update asset_library.assets set width = $2, height = $3 where id = $1`, [
      input.id,
      pixels.width,
      pixels.height,
    ]);
  }
  if (input.hasAlpha === true || input.hasAlpha === false) {
    await writePixels(`update asset_library.assets set has_alpha = $2 where id = $1`, [input.id, input.hasAlpha]);
  }
  if (input.uploadBatchId && isUuid(input.uploadBatchId)) {
    await writePixels(`update asset_library.assets set upload_batch_id = $2::uuid where id = $1`, [
      input.id,
      input.uploadBatchId,
    ]);
  }
  logAudit({
    actorUserId: input.actorUserId ?? null,
    actorEmail: input.uploadedBy,
    ...aiAuditFields(input.aiConnectionId),
    action: "asset.upload",
    entityType: "asset",
    entityId: input.id,
    assetId: input.id,
    after: { source, status },
    summary: buildAuditSummary({ action: "asset.upload", actorEmail: input.uploadedBy }),
  });
  if (status === "pending" && input.reviewNotice !== false) {
    void pendingAssetNotice(input.id, null, titleFromFilename(input.filename)).catch((error) =>
      console.error("[notifications]", error),
    );
  }
}

/**
 * New file for an existing asset — increments the version stack, does not create a new asset.
 * Approved and restricted assets go back to pending so the new file is not live until someone
 * reviews it (see `versionStatusAfterUpload`).
 */
export async function addAssetVersion(
  assetId: string,
  input: {
    cloudinaryPublicId: string;
    cloudinaryUrl: string;
    filename: string;
    mimeType: string;
    fileSizeBytes: number;
    uploadedBy: string | null;
    contentSha256: string;
    embeddedMetadata?: EmbeddedMetadata | null;
    width?: number | null;
    height?: number | null;
    hasAlpha?: boolean | null;
    actorUserId?: string | null;
    /** Set when an AI app added this version for the actor (Activity). */
    aiConnectionId?: string | null;
    /** Original kept in Storage (file over the Cloudinary limit). */
    original?: StoredOriginal | null;
  },
): Promise<{ versionId: string; status: string; previousStatus: string; needsReview: boolean }> {
  const pixels = parsePixelPair(input.width, input.height);
  const client = await db().connect();
  let versionId: string;
  let previousStatus: string;
  let change: VersionStatusChange;
  try {
    await client.query("begin");
    const { rows: locked } = await client.query<{ status: string; restriction_reason: string | null }>(
      `select status::text as status, restriction_reason
         from asset_library.assets where id = $1 for update`,
      [assetId],
    );
    if (locked.length === 0) throw new AssetNotFoundError();
    previousStatus = locked[0].status;
    change = versionStatusAfterUpload(previousStatus, locked[0].restriction_reason);
    const { rows: numRows } = await client.query<{ n: string }>(
      `select (coalesce(max(version_number), 0) + 1)::text as n
         from asset_library.asset_versions where asset_id = $1`,
      [assetId],
    );
    const versionParams = [
      assetId,
      Number(numRows[0].n),
      input.cloudinaryPublicId,
      input.cloudinaryUrl,
      input.filename,
      input.mimeType,
      input.fileSizeBytes,
      input.uploadedBy,
      input.contentSha256,
    ];
    // width/height go in the INSERT: asset_library_app has no UPDATE on asset_versions.
    // A database without those columns yet falls back to the old insert.
    let versionRows: { id: string }[];
    const original = input.original ?? null;
    const r2 = original?.storage === "r2";
    if (original) {
      // No fallback here: a file kept only in Storage must not be recorded without its path.
      ({ rows: versionRows } = await client.query<{ id: string }>(
        `insert into asset_library.asset_versions
           (asset_id, version_number, cloudinary_public_id, cloudinary_url, filename, mime_type,
            file_size_bytes, uploaded_by, content_sha256, width, height,
            original_storage_path, original_bytes, original_width, original_height
            ${r2 ? ", original_storage" : ""})
         values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15 ${r2 ? ", $16" : ""})
         returning id`,
        [
          ...versionParams,
          pixels?.width ?? null,
          pixels?.height ?? null,
          original.path,
          original.bytes,
          original.width,
          original.height,
          ...(r2 ? [original.storage] : []),
        ],
      ));
      const params = [assetId, original.path, original.bytes, original.width, original.height];
      if (r2) {
        await client.query(
          `update asset_library.assets
              set original_storage_path = $2, original_bytes = $3, original_width = $4, original_height = $5,
                  original_storage = 'r2'
            where id = $1`,
          params,
        );
      } else {
        // The previous version may have been in R2; say where this one lives.
        await queryOriginalStorage(
          client,
          `update asset_library.assets
              set original_storage_path = $2, original_bytes = $3, original_width = $4, original_height = $5,
                  original_storage = 'supabase'
            where id = $1`,
          `update asset_library.assets
              set original_storage_path = $2, original_bytes = $3, original_width = $4, original_height = $5
            where id = $1`,
          params,
        );
      }
    } else {
      await client.query("savepoint version_pixels");
      try {
        ({ rows: versionRows } = await client.query<{ id: string }>(
          `insert into asset_library.asset_versions
             (asset_id, version_number, cloudinary_public_id, cloudinary_url, filename, mime_type,
              file_size_bytes, uploaded_by, content_sha256, width, height)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           returning id`,
          [...versionParams, pixels?.width ?? null, pixels?.height ?? null],
        ));
        await client.query("release savepoint version_pixels");
      } catch (error) {
        if (pgErrorCode(error) !== "42703") throw error;
        await client.query("rollback to savepoint version_pixels");
        ({ rows: versionRows } = await client.query<{ id: string }>(
          `insert into asset_library.asset_versions
             (asset_id, version_number, cloudinary_public_id, cloudinary_url, filename, mime_type,
              file_size_bytes, uploaded_by, content_sha256)
           values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
           returning id`,
          versionParams,
        ));
      }
    }
    versionId = versionRows[0].id;
    const clearApproval = change.needsReview || change.resubmitted;
    await client.query(
      `update asset_library.assets
          set cloudinary_public_id = $1,
              cloudinary_url = $2,
              filename = $3,
              mime_type = $4,
              file_size_bytes = $5,
              content_sha256 = $6,
              current_version_id = $7,
              embedded_metadata = $8::jsonb,
              status = $10::asset_library.asset_status,
              submitted_at = case when $11::boolean then now() else submitted_at end,
              approved_at = case when $12::boolean then null else approved_at end,
              approved_by = case when $12::boolean then null else approved_by end,
              restriction_reason = case when $12::boolean then null else restriction_reason end,
              restricted_at = case when $12::boolean then null else restricted_at end,
              restricted_by = case when $12::boolean then null else restricted_by end
        where id = $9`,
      [
        input.cloudinaryPublicId,
        input.cloudinaryUrl,
        input.filename,
        input.mimeType,
        input.fileSizeBytes,
        input.contentSha256,
        versionId,
        input.embeddedMetadata ? JSON.stringify(input.embeddedMetadata) : null,
        assetId,
        change.status,
        change.resubmitted,
        clearApproval,
      ],
    );
    await clearRejectedRetention(client, assetId);
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
  if (!input.original) {
    // The new version's original is on Cloudinary; a database without the columns yet is fine.
    try {
      await db().query(
        `update asset_library.assets
            set original_storage_path = null, original_storage = null,
                original_bytes = null, original_width = null, original_height = null
          where id = $1 and original_storage_path is not null`,
        [assetId],
      );
    } catch (error) {
      if (pgErrorCode(error) !== "42703") throw error;
      await writePixels(
        `update asset_library.assets
            set original_storage_path = null, original_bytes = null, original_width = null, original_height = null
          where id = $1 and original_storage_path is not null`,
        [assetId],
      );
    }
  }
  if (pixels) {
    await writePixels(`update asset_library.assets set width = $2, height = $3 where id = $1`, [
      assetId,
      pixels.width,
      pixels.height,
    ]);
  }
  if (input.hasAlpha === true || input.hasAlpha === false) {
    await writePixels(`update asset_library.assets set has_alpha = $2 where id = $1`, [assetId, input.hasAlpha]);
  }
  const entries: AuditEntry[] = [
    {
      actorUserId: input.actorUserId,
      actorEmail: input.uploadedBy,
      ...aiAuditFields(input.aiConnectionId),
      action: "asset.version_upload",
      entityType: "asset",
      entityId: assetId,
      assetId,
      after: { version_id: versionId },
      summary: buildAuditSummary({ action: "asset.version_upload", actorEmail: input.uploadedBy }),
    },
  ];
  if (change.needsReview) {
    entries.push({
      actorUserId: input.actorUserId,
      actorEmail: input.uploadedBy,
      ...aiAuditFields(input.aiConnectionId),
      action: "asset.version_added_needs_review",
      entityType: "asset",
      entityId: assetId,
      assetId,
      before: { status: previousStatus },
      after: { status: change.status, version_id: versionId },
      summary: buildAuditSummary({ action: "asset.version_added_needs_review", actorEmail: input.uploadedBy }),
    });
    // Own dedupe key per version: the upload notice for this asset already used the plain one.
    void notify({
      kind: "review_pending",
      recipients: { capability: "review_queue" },
      linkPath: "/review",
      entity: { type: "asset", id: assetId },
      dedupeKey: dedupeKey("review_pending", [assetId, versionId]),
      displayTitle: titleFromFilename(input.filename),
      count: 1,
    }).catch((error) => console.error("[notifications]", error));
  }
  logAudit(entries);
  const { scheduleEmbedding } = await import("./embeddings");
  scheduleEmbedding([assetId]);
  return { versionId, status: change.status, previousStatus, needsReview: change.needsReview };
}

/** Public-link resubmit: asset must belong to the link and currently be soft-rejected. */
export async function getResubmitTarget(
  assetId: string,
  uploadLinkId: string,
): Promise<{ id: string } | null> {
  if (!isUuid(assetId) || !isUuid(uploadLinkId)) return null;
  const { rows } = await db().query<{ id: string }>(
    `select id from asset_library.assets
      where id = $1 and upload_link_id = $2 and status = 'rejected'`,
    [assetId, uploadLinkId],
  );
  return rows[0] ?? null;
}
