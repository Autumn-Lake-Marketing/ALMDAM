import "server-only";
import { randomBytes } from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import { db } from "./db";
import { isUuid, type Asset, type Facility } from "./assets";
import { enforceAssetExpiry } from "./asset-expiry";
import { enforceReleaseRestrictions } from "./photo-releases";
import { isAppRole, type AppRole } from "./auth-rules";
import { hashPassword } from "./link-access";
import { isMissingRelation, pgErrorCode } from "./pg-errors";
import {
  galleryGate,
  parseShareAccessBody,
  storedGalleryMode,
  type ShareAccessLink,
  type ShareGate,
} from "./share-access-rules";
import { lazyRemoteBody, textEntryBody, zipStoreStream } from "./zip";
import { originalReadUrl, originalRefsFor } from "./originals";
import { formatBytesShort, ZIP_ORIGINAL_MAX_BYTES } from "./originals-config";
import { splitZipBySize, zipReadmeText } from "./r2-plan";
import { isGalleryShareAssetEligible } from "./share-gallery";
import { openableFileScope } from "./screen-batches-rules";
import type { Access } from "./access-grant-rules";
import { COLLECTION_VISIBILITY_SQL, collectionScopeSql } from "./collection-access";
import {
  collectionRights,
  storedVisibility,
  type CollectionAccessor,
  type CollectionRights,
  type CollectionVisibility,
} from "./collection-access-rules";

export const COLLECTION_GONE_MESSAGE =
  "This link no longer works. Please reach out to the person who sent it for a new one.";

export type CollectionCover = {
  id?: string;
  cloudinary_url: string;
  mime_type: string;
  filename: string;
  status?: string;
  expired_at?: string | null;
  restriction_reason?: string | null;
};

export type Collection = {
  id: string;
  name: string;
  description: string | null;
  cover_asset_id: string | null;
  featured: boolean;
  view_count: number;
  created_at: string;
  updated_at: string;
  asset_count: number;
  cover: CollectionCover | null;
  /** Set when this row exists only to deliver an asset request. */
  request_id: string | null;
  /** Set when the collection only holds one file for its Share dialog link (batch 10-28, item 5). */
  file_link_asset_id?: string | null;
  /** When an admin archived it (20261016120000_ai_admin_tools.sql). Null when live. */
  archived_at?: string | null;
  /** Who made it (20261015120100_collection_owner.sql). */
  created_by_email?: string | null;
  /** Who can see it (20261028120000_collection_access.sql): everyone with View Collections, or only people added. */
  visibility: CollectionVisibility;
};

export type GalleryAccessMode = "open" | "password" | "login";

export type CollectionShareLink = {
  id: string;
  token: string;
  collection_id: string;
  access_mode: GalleryAccessMode;
  has_password: boolean;
  expires_at: string | null;
  allow_download: boolean;
  active: boolean;
  created_at: string;
  password_version: number;
  allowed_emails: string[];
  allowed_min_role: AppRole | null;
  open_count: number;
  created_by_email: string | null;
};

export type CollectionAsset = Asset & { position: number };

export type CollectionDetail = Collection & {
  assets: CollectionAsset[];
  share_links: CollectionShareLink[];
};

export type CollectionInput = {
  name: string;
  description: string | null;
  cover_asset_id: string | null;
  featured: boolean;
};

export type CollectionShareInput = {
  access_mode: GalleryAccessMode;
  password: string | null;
  expires_at: string | null;
  allow_download: boolean;
  allowed_emails: string[];
  allowed_min_role: AppRole | null;
};

/**
 * Covers come only from approved files that have not expired, so the Library home and the
 * Collections list never show a pending, rejected, restricted, or archived file as a cover.
 * A chosen cover that is no longer approved falls back to the first approved member.
 */
const COVER_ELIGIBLE = (alias: string) => `${alias}.status = 'approved' and ${alias}.expired_at is null`;

const COVER_JSON = `coalesce(
  (select json_build_object(
      'id', cov.id::text,
      'cloudinary_url', cov.cloudinary_url,
      'mime_type', cov.mime_type,
      'filename', cov.filename,
      'status', cov.status::text,
      'expired_at', cov.expired_at,
      'restriction_reason', cov.restriction_reason
    )
     from asset_library.assets cov
    where cov.id = c.cover_asset_id
      and ${COVER_ELIGIBLE("cov")}),
  (select json_build_object(
      'id', fa.id::text,
      'cloudinary_url', fa.cloudinary_url,
      'mime_type', fa.mime_type,
      'filename', fa.filename,
      'status', fa.status::text,
      'expired_at', fa.expired_at,
      'restriction_reason', fa.restriction_reason
    )
     from asset_library.collection_assets fca
     join asset_library.assets fa on fa.id = fca.asset_id
    where fca.collection_id = c.id
      and ${COVER_ELIGIBLE("fa")}
    order by fca.position, fca.asset_id
    limit 1)
) as cover`;

const COLLECTION_SELECT = `select c.id, c.name, c.description,
            ${COLLECTION_VISIBILITY_SQL("c")} as visibility,
            c.cover_asset_id::text as cover_asset_id,
            c.featured, c.view_count::int as view_count,
            c.created_at::text as created_at, c.updated_at::text as updated_at,
            (select count(*)::int from asset_library.collection_assets ca where ca.collection_id = c.id) as asset_count,
            ${COVER_JSON}
       from asset_library.collections c`;

const SHARE_BASE = `select id, token, collection_id::text as collection_id,
            access_mode, (password_hash is not null) as has_password,
            expires_at::text as expires_at, allow_download, active,
            created_at::text as created_at
       from asset_library.collection_share_links`;

const SHARE_RICH = `select id, token, collection_id::text as collection_id,
            access_mode, (password_hash is not null) as has_password,
            expires_at::text as expires_at, allow_download, active,
            created_at::text as created_at,
            password_version, allowed_emails, allowed_min_role,
            coalesce(open_count, 0)::int as open_count, created_by_email
       from asset_library.collection_share_links`;

const FACILITIES_JSON = `coalesce(
  (select json_agg(json_build_object('id', f.id::text, 'name', f.name) order by case when lower(f.name) = 'corporate' then 0 else 1 end, f.name)
     from asset_library.asset_facilities af
     join asset_library.facilities f on f.id = af.facility_id
    where af.asset_id = a.id),
  '[]'::json
) as facilities`;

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

function asCover(value: CollectionCover | string | null | undefined): CollectionCover | null {
  if (value == null) return null;
  if (typeof value === "object" && "cloudinary_url" in value) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === "object" && "cloudinary_url" in parsed) {
        return parsed as CollectionCover;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function mapCollection(row: Collection): Collection {
  return {
    ...row,
    featured: Boolean(row.featured),
    view_count: Number(row.view_count) || 0,
    asset_count: Number(row.asset_count) || 0,
    cover: asCover(row.cover),
    request_id: row.request_id ?? null,
    file_link_asset_id: row.file_link_asset_id ?? null,
    archived_at: row.archived_at ?? null,
    created_by_email: row.created_by_email ?? null,
    visibility: storedVisibility(row.visibility),
  };
}

/** False after the first query that finds collections.request_id is not applied yet. */
let requestDeliveryColumn = true;
/** False after the first query that finds collections.archived_at is not applied yet. */
let archiveColumn = true;

/**
 * A collection that only holds one file for the link made in that file's Share dialog (batch 10-28,
 * item 5; collections.file_link_asset_id) is never listed, offered, searched, or counted, like a
 * request delivery. Read through to_jsonb, so it works before 20261101120100_file_share_links.sql.
 */
export const NOT_FILE_LINK = " and (to_jsonb(c)->>'file_link_asset_id') is null";

/** Browse lists leave out archived collections (and file-link ones). Always written after the request filter. */
const NOT_ARCHIVED = ` and c.archived_at is null${NOT_FILE_LINK}`;

function withoutDeliveryFilter(sql: string): string {
  return sql.replaceAll(" and c.request_id is null", "").replaceAll(" where c.request_id is null", "");
}

function withoutArchiveFilter(sql: string): string {
  return sql.replaceAll(NOT_ARCHIVED, "");
}

function browseText(sql: string): string {
  let text = sql;
  // Strip the newer filter first: without request_id there is no archived_at either.
  if (!archiveColumn) text = withoutArchiveFilter(text);
  if (!requestDeliveryColumn) text = withoutDeliveryFilter(text);
  return text;
}

async function queryBrowse<T extends QueryResultRow>(sql: string, params: unknown[] = []): Promise<T[]> {
  try {
    const { rows } = await db().query<T>(browseText(sql), params);
    return rows;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    if (archiveColumn && sql.includes(NOT_ARCHIVED)) {
      archiveColumn = false;
      return queryBrowse<T>(sql, params);
    }
    if (!requestDeliveryColumn) throw error;
    requestDeliveryColumn = false;
    archiveColumn = false;
    const { rows } = await db().query<T>(browseText(sql), params);
    return rows;
  }
}

function mapShare(row: CollectionShareLink): CollectionShareLink {
  const mode: GalleryAccessMode =
    row.access_mode === "password" || row.access_mode === "login" ? row.access_mode : "open";
  const emails = Array.isArray(row.allowed_emails) ? row.allowed_emails.map((item) => String(item)) : [];
  const min =
    typeof row.allowed_min_role === "string" && isAppRole(row.allowed_min_role) ? row.allowed_min_role : null;
  return {
    ...row,
    access_mode: mode,
    has_password: Boolean(row.has_password),
    allow_download: Boolean(row.allow_download),
    active: Boolean(row.active),
    password_version: Number(row.password_version) || 1,
    allowed_emails: emails,
    allowed_min_role: min,
    open_count: Number(row.open_count) || 0,
    created_by_email: row.created_by_email ?? null,
  };
}

async function queryShares(sql: string, params: unknown[]): Promise<CollectionShareLink[] | "missing"> {
  try {
    const { rows } = await db().query<CollectionShareLink>(sql, params);
    return rows.map(mapShare);
  } catch (error) {
    if (isMissingRelation(error)) return "missing";
    throw error;
  }
}

export function newShareToken(): string {
  return randomBytes(18).toString("base64url");
}

export function isShareOpen(link: Pick<CollectionShareLink, "active" | "expires_at">): boolean {
  if (!link.active) return false;
  if (!link.expires_at) return true;
  return new Date(link.expires_at).getTime() > Date.now();
}

function asOptionalString(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value).trim();
  return s ? s : null;
}

function asBool(value: unknown, fallback: boolean): boolean {
  if (value === true || value === "true" || value === "1" || value === "on") return true;
  if (value === false || value === "false" || value === "0") return false;
  return fallback;
}

export function parseCollectionBody(
  body: unknown,
  partial: boolean,
): { error: string } | { input: Partial<CollectionInput> } {
  if (!body || typeof body !== "object") return { error: "Invalid JSON" };
  const b = body as Record<string, unknown>;
  const input: Partial<CollectionInput> = {};
  if (b.name !== undefined || !partial) {
    const name = asOptionalString(b.name);
    if (!name) return { error: "Name is required." };
    input.name = name;
  }
  if (b.description !== undefined || !partial) {
    input.description = asOptionalString(b.description);
  }
  if (b.cover_asset_id !== undefined || !partial) {
    const raw = asOptionalString(b.cover_asset_id);
    if (!raw) input.cover_asset_id = null;
    else if (!isUuid(raw)) return { error: "Cover asset is invalid." };
    else input.cover_asset_id = raw;
  }
  if (b.featured !== undefined || !partial) input.featured = asBool(b.featured, false);
  return { input };
}

export function completeCollectionInput(p: Partial<CollectionInput>): CollectionInput {
  return {
    name: p.name ?? "",
    description: p.description ?? null,
    cover_asset_id: p.cover_asset_id ?? null,
    featured: p.featured ?? false,
  };
}

export function parseShareBody(
  body: unknown,
  flags: { passwordEnabled: boolean; loginEnabled: boolean } = { passwordEnabled: true, loginEnabled: true },
): { error: string } | { input: CollectionShareInput } {
  if (!body || typeof body !== "object") return { error: "Invalid JSON" };
  const b = body as Record<string, unknown>;
  const access = parseShareAccessBody(body, {
    passwordEnabled: flags.passwordEnabled,
    loginEnabled: flags.loginEnabled,
    requirePassword: true,
    defaultGate: "link",
  });
  if ("error" in access) return access;
  let expires_at: string | null = null;
  const rawExpiry = asOptionalString(b.expires_at);
  if (rawExpiry) {
    const d = new Date(rawExpiry);
    if (Number.isNaN(d.getTime())) return { error: "Expiry is not a valid date." };
    expires_at = d.toISOString();
  }
  return {
    input: {
      access_mode: storedGalleryMode(access.input.gate),
      password: access.input.password,
      expires_at,
      allow_download: asBool(b.allow_download, false),
      allowed_emails: access.input.allowedEmails,
      allowed_min_role: access.input.allowedMinRole,
    },
  };
}

const COLLECTION_SELECT_WITH_REQUEST = COLLECTION_SELECT.replace(
  "select c.id,",
  "select c.id, c.request_id::text as request_id,",
);

/** Plus archive state and owner, after 20261016120000_ai_admin_tools.sql. */
const COLLECTION_SELECT_WITH_STATE = COLLECTION_SELECT.replace(
  "select c.id,",
  "select c.id, c.request_id::text as request_id, c.archived_at::text as archived_at, c.created_by_email, (to_jsonb(c)->>'file_link_asset_id') as file_link_asset_id,",
);

/**
 * Collections this person may see (lib/collection-access-rules.ts): every one for admins with View
 * Collections; otherwise the ones open to everyone with View Collections (when they have it) plus
 * the ones they were added to. Request deliveries and archived collections are never listed.
 */
export async function listCollections(viewer: CollectionAccessor): Promise<Collection[]> {
  const params: unknown[] = [];
  const scope = collectionScopeSql(viewer, params);
  const rows = await queryBrowse<Collection>(
    `${COLLECTION_SELECT} where ${scope} and c.request_id is null${NOT_ARCHIVED} order by c.featured desc, lower(c.name), c.id`,
    params,
  );
  return rows.map(mapCollection);
}

/**
 * Up to `per` more files to fan behind each collection's cover (Shelves card stacks, redesign mix,
 * Nov 9, 2026). The same files a cover may come from (approved, unexpired; COVER_ELIGIBLE), in the
 * collection's order, never the cover itself. Callers pass only collections the person may see and
 * present each file for that person (presentForPerson), exactly like the cover.
 */
export async function listCollectionFanFiles(
  collections: readonly { id: string; cover?: { id?: string | null } | null }[],
  per = 2,
): Promise<Record<string, CollectionCover[]>> {
  if (collections.length === 0 || per <= 0) return {};
  try {
    const { rows } = await db().query<{ collection_id: string; files: CollectionCover[] | string | null }>(
      `select cv.id::text as collection_id,
              (select json_agg(json_build_object(
                         'id', f.id, 'cloudinary_url', f.cloudinary_url, 'mime_type', f.mime_type, 'filename', f.filename,
                         'status', f.status, 'expired_at', f.expired_at, 'restriction_reason', f.restriction_reason
                       ) order by f.position, f.asset_id)
                 from (select fa.id::text as id, fa.cloudinary_url, fa.mime_type, fa.filename, fa.status::text as status,
                              fa.expired_at, fa.restriction_reason, fca.position, fca.asset_id
                         from asset_library.collection_assets fca
                         join asset_library.assets fa on fa.id = fca.asset_id
                        where fca.collection_id = cv.id
                          and ${COVER_ELIGIBLE("fa")}
                          and fa.id::text is distinct from cv.cover
                        order by fca.position, fca.asset_id
                        limit $3) f) as files
         from unnest($1::uuid[], $2::text[]) as cv(id, cover)`,
      [collections.map((c) => c.id), collections.map((c) => c.cover?.id ?? null), Math.min(4, Math.floor(per))],
    );
    const out: Record<string, CollectionCover[]> = {};
    for (const row of rows) {
      const files = typeof row.files === "string" ? (JSON.parse(row.files) as CollectionCover[]) : row.files;
      out[row.collection_id] = Array.isArray(files) ? files : [];
    }
    return out;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    return {};
  }
}

export type CollectionOption = { id: string; name: string };

/**
 * Collection names for a picker, limited to what this person may do there: `add` (Add to
 * collection, upload links), `share` (deliver a request), or `see`. Request deliveries and
 * archived collections are never offered.
 */
export async function listCollectionOptions(
  viewer: CollectionAccessor,
  purpose: "see" | "add" | "share" = "see",
): Promise<CollectionOption[]> {
  const params: unknown[] = [];
  const scope = collectionScopeSql(viewer, params);
  const rows = await queryBrowse<{ id: string; name: string; visibility: string; request_id?: string | null }>(
    `select c.id::text as id, c.name, ${COLLECTION_VISIBILITY_SQL("c")} as visibility
       from asset_library.collections c
      where ${scope} and c.request_id is null${NOT_ARCHIVED}
      order by lower(c.name), c.id`,
    params,
  );
  const wanted = (rights: CollectionRights): boolean =>
    purpose === "add" ? rights.addFiles : purpose === "share" ? rights.share : rights.see;
  return rows
    .filter((row) => wanted(collectionRights(viewer, { id: row.id, visibility: row.visibility })))
    .map((row) => ({ id: row.id, name: row.name }));
}

/**
 * Collections whose name or description contains every search word (S10), best first: the whole
 * words in the name, then featured, then most viewed. Request deliveries and archived collections
 * never match, and only collections this person may see are searched.
 */
export async function searchCollections(
  tokens: readonly string[],
  limit: number,
  viewer: CollectionAccessor,
): Promise<Collection[]> {
  if (tokens.length === 0) return [];
  const params: unknown[] = [];
  const scope = collectionScopeSql(viewer, params);
  const conditions = tokens.map((token) => {
    params.push(token);
    return `(position($${params.length} in lower(c.name)) > 0 or position($${params.length} in lower(coalesce(c.description, ''))) > 0)`;
  });
  params.push(tokens.join(" "));
  const whole = params.length;
  params.push(Math.max(1, Math.min(24, Math.floor(limit))));
  const rows = await queryBrowse<Collection>(
    `${COLLECTION_SELECT} where ${scope} and ${conditions.join(" and ")} and c.request_id is null${NOT_ARCHIVED}
      order by (position($${whole} in lower(c.name)) > 0) desc, c.featured desc, c.view_count desc, lower(c.name), c.id
      limit $${params.length}`,
    params,
  );
  return rows.map(mapCollection);
}

/** Archived collections, newest first, for admins. Empty before the archive migration. */
export async function listArchivedCollections(): Promise<Collection[]> {
  if (!archiveColumn) return [];
  try {
    const { rows } = await db().query<Collection>(
      `${COLLECTION_SELECT_WITH_STATE} where c.request_id is null and c.archived_at is not null${NOT_FILE_LINK}
        order by c.archived_at desc, c.id`,
    );
    return rows.map(mapCollection);
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    archiveColumn = false;
    return [];
  }
}

export type OwnCollection = {
  id: string;
  name: string;
  description: string | null;
  asset_count: number;
  updated_at: string;
  visibility: CollectionVisibility;
};

const OWN_SELECT = `select c.id::text as id, c.name, c.description, c.updated_at::text as updated_at,
            ${COLLECTION_VISIBILITY_SQL("c")} as visibility,
            (select count(*)::int from asset_library.collection_assets ca where ca.collection_id = c.id) as asset_count
       from asset_library.collections c
      where c.request_id is null`;

/**
 * Collections this person made (request deliveries never count). Uses created_by_* from
 * 20261015120100_collection_owner.sql; before that migration, the Activity log's
 * collection.create rows say who made each one.
 */
export async function listOwnCollections(
  person: { id: string; email: string },
  onlyId?: string,
): Promise<OwnCollection[]> {
  if (onlyId !== undefined && !isUuid(onlyId)) return [];
  const idFilter = onlyId !== undefined ? " and c.id = $3::uuid" : "";
  const params: unknown[] = [isUuid(person.id) ? person.id : null, person.email.trim().toLowerCase()];
  if (onlyId !== undefined) params.push(onlyId);
  const order = " order by lower(c.name), c.id";
  const notArchived = archiveColumn ? NOT_ARCHIVED : "";
  try {
    const { rows } = await db().query<OwnCollection>(
      `${OWN_SELECT}${notArchived}
        and (c.created_by_user_id = $1::uuid
             or (c.created_by_user_id is null and lower(c.created_by_email) = $2))${idFilter}${order}`,
      params,
    );
    return rows.map((row) => ({ ...row, asset_count: Number(row.asset_count) || 0, visibility: storedVisibility(row.visibility) }));
  } catch (error) {
    if (pgErrorCode(error) !== "42703") throw error;
    if (archiveColumn) {
      // Older database: no archive column yet. Ask again without it.
      archiveColumn = false;
      return listOwnCollections(person, onlyId);
    }
    const { rows } = await db().query<OwnCollection>(
      `${OWN_SELECT}
        and exists (
          select 1 from asset_library.audit_log l
           where l.action = 'collection.create'
             and l.entity_type = 'collection'
             and l.entity_id = c.id::text
             and (l.actor_user_id = $1::uuid or lower(l.actor_email) = $2)
        )${idFilter}${order}`,
      params,
    );
    return rows.map((row) => ({ ...row, asset_count: Number(row.asset_count) || 0, visibility: storedVisibility(row.visibility) }));
  }
}

/**
 * Gallery links (/c) and share links (/s) on a collection that open right now. Adding a file to
 * such a collection shows it to whoever has those links.
 */
export async function countOpenCollectionLinks(collectionId: string): Promise<number> {
  if (!isUuid(collectionId)) return 0;
  const count = async (sql: string): Promise<number> => {
    try {
      const { rows } = await db().query<{ n: number }>(sql, [collectionId]);
      return rows[0]?.n ?? 0;
    } catch (error) {
      if (isMissingRelation(error)) return 0;
      throw error;
    }
  };
  const [gallery, share] = await Promise.all([
    count(
      `select count(*)::int as n from asset_library.collection_share_links
        where collection_id = $1::uuid and active and (expires_at is null or expires_at > now())`,
    ),
    count(
      `select count(*)::int as n from asset_library.library_share_links
        where collection_id = $1::uuid and active and revoked_at is null and (expires_at is null or expires_at > now())`,
    ),
  ]);
  return gallery + share;
}

export async function getCollection(id: string): Promise<Collection | null> {
  if (!isUuid(id)) return null;
  const sql = archiveColumn
    ? `${COLLECTION_SELECT_WITH_STATE} where c.id = $1`
    : requestDeliveryColumn
      ? `${COLLECTION_SELECT_WITH_REQUEST} where c.id = $1`
      : `${COLLECTION_SELECT} where c.id = $1`;
  try {
    const { rows } = await db().query<Collection>(sql, [id]);
    return rows[0] ? mapCollection(rows[0]) : null;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    if (archiveColumn) {
      archiveColumn = false;
      return getCollection(id);
    }
    if (!requestDeliveryColumn) throw error;
    requestDeliveryColumn = false;
    const { rows } = await db().query<Collection>(`${COLLECTION_SELECT} where c.id = $1`, [id]);
    return rows[0] ? mapCollection(rows[0]) : null;
  }
}

/** Marks a collection as the delivery for a request so Collections lists skip it. */
export async function markRequestDelivery(collectionId: string, requestId: string): Promise<boolean> {
  if (!isUuid(collectionId) || !isUuid(requestId) || !requestDeliveryColumn) return false;
  try {
    const { rowCount } = await db().query(
      `update asset_library.collections
          set request_id = $2::uuid
        where id = $1::uuid
          and request_id is null`,
      [collectionId, requestId],
    );
    return (rowCount ?? 0) > 0;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    requestDeliveryColumn = false;
    return false;
  }
}

/** Which of a collection's files one read returns (cut in SQL, so a batch is a batch). */
export type CollectionFileScope =
  /** Every member (ZIPs, the edit page, AI tools). */
  | { kind: "all" }
  /** What the public gallery and its ZIP carry: approved, not expired (`isGalleryShareAssetEligible`). */
  | { kind: "gallery" }
  /** Files this person could open on the file page (`openableFileScope`, the `canOpenFile` rule). */
  | { kind: "person"; access: Access };

function collectionFileScopeSql(scope: CollectionFileScope, params: unknown[]): string {
  if (scope.kind === "gallery") return `and ${COVER_ELIGIBLE("a")}`;
  if (scope.kind === "all") return "";
  const { statuses, reviewIds } = openableFileScope(scope.access);
  params.push(statuses);
  const byStatus = `a.status::text = any($${params.length}::text[])`;
  if (reviewIds.length === 0) return `and ${byStatus}`;
  params.push(reviewIds.filter((id) => isUuid(id)));
  return `and (${byStatus} or (a.status in ('pending', 'rejected') and a.id = any($${params.length}::uuid[])))`;
}

/** Descriptive tags for these files in one query (not one lookup per file). */
async function tagsForAssets(ids: readonly string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (ids.length === 0) return out;
  const { rows } = await db().query<{ asset_id: string; tags: string[] }>(
    `select adt.asset_id::text as asset_id, array_agg(t.name order by t.name) as tags
       from asset_library.asset_descriptive_tags adt
       join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
      where adt.asset_id = any($1::uuid[])
      group by adt.asset_id`,
    [ids],
  );
  for (const row of rows) out.set(row.asset_id, row.tags ?? []);
  return out;
}

async function listCollectionAssets(
  collectionId: string,
  options: { scope?: CollectionFileScope; offset?: number; limit?: number; coverFirst?: string | null } = {},
): Promise<CollectionAsset[]> {
  const params: unknown[] = [collectionId];
  const scoped = collectionFileScopeSql(options.scope ?? { kind: "all" }, params);
  let order = "ca.position, ca.asset_id";
  if (options.coverFirst && isUuid(options.coverFirst)) {
    params.push(options.coverFirst);
    order = `(a.id = $${params.length}::uuid) desc, ${order}`;
  }
  const limit = typeof options.limit === "number" && options.limit > 0 ? ` limit ${Math.floor(options.limit)}` : "";
  const offset = limit && typeof options.offset === "number" && options.offset > 0 ? ` offset ${Math.floor(options.offset)}` : "";
  const { rows } = await db().query<CollectionAsset>(
    `select a.id, a.cloudinary_public_id, a.cloudinary_url, a.filename, a.mime_type,
            a.file_size_bytes::float8 as file_size_bytes, a.status, a.source,
            a.upload_link_id::text as upload_link_id,
            (select ul.name from asset_library.upload_links ul where ul.id = a.upload_link_id) as upload_link_name,
            a.created_at::text as created_at,
            a.expired_at::text as expired_at,
            ca.position::int as position,
            ${FACILITIES_JSON}
       from asset_library.collection_assets ca
       join asset_library.assets a on a.id = ca.asset_id
      where ca.collection_id = $1
        ${scoped}
      order by ${order}${limit}${offset}`,
    params,
  );
  const tags = await tagsForAssets(rows.map((row) => row.id));
  return rows.map((row) => ({ ...row, facilities: asFacilities(row.facilities), tags: tags.get(row.id) ?? [], ai_tags: [] }));
}

async function countCollectionAssets(collectionId: string, scope: CollectionFileScope): Promise<number> {
  const params: unknown[] = [collectionId];
  const scoped = collectionFileScopeSql(scope, params);
  const { rows } = await db().query<{ n: number }>(
    `select count(*)::int as n
       from asset_library.collection_assets ca
       join asset_library.assets a on a.id = ca.asset_id
      where ca.collection_id = $1
        ${scoped}`,
    params,
  );
  return rows[0]?.n ?? 0;
}

/**
 * One batch of a collection's files (a screen at a time, lib/screen-batches-rules.ts), with how
 * many there are in all for that scope. Call `prepareCollection` (or `getCollectionWithChecks`)
 * first: the read-time expiry and release checks run before anything is listed.
 */
export async function listCollectionFiles(
  collectionId: string,
  scope: CollectionFileScope,
  window: { offset: number; limit: number },
): Promise<{ assets: CollectionAsset[]; total: number; offset: number; hasMore: boolean }> {
  if (!isUuid(collectionId)) return { assets: [], total: 0, offset: 0, hasMore: false };
  const [assets, total] = await Promise.all([
    listCollectionAssets(collectionId, { scope, offset: window.offset, limit: window.limit }),
    countCollectionAssets(collectionId, scope),
  ]);
  return { assets, total, offset: window.offset, hasMore: window.offset + assets.length < total };
}

/**
 * The Shelves head's prints: the cover (when it is a member) and the next cover-eligible files
 * (approved, not expired), up to `count`.
 */
export async function listCollectionHeadFiles(collectionId: string, coverId: string | null | undefined, count = 3): Promise<CollectionAsset[]> {
  if (!isUuid(collectionId)) return [];
  return listCollectionAssets(collectionId, { scope: { kind: "gallery" }, limit: count, coverFirst: coverId ?? null });
}

/** The collection row with the read-time expiry and release checks run on its files first. */
export async function getCollectionWithChecks(id: string): Promise<Collection | null> {
  if (!isUuid(id)) return null;
  const [collection] = await Promise.all([
    getCollection(id),
    enforceAssetExpiry({ collectionId: id }),
    enforceReleaseRestrictions({ collectionId: id }),
  ]);
  return collection;
}

async function listShareLinks(collectionId: string): Promise<CollectionShareLink[]> {
  const rich = await queryShares(
    `${SHARE_RICH} where collection_id = $1 order by created_at desc, id desc`,
    [collectionId],
  );
  if (rich !== "missing") return rich;
  const plain = await queryShares(
    `${SHARE_BASE} where collection_id = $1 order by created_at desc, id desc`,
    [collectionId],
  );
  return plain === "missing" ? [] : plain;
}

/**
 * Restricts members whose linked release expired or was revoked before anything is shown or shared.
 * The row and the checks run together (both are no-ops for an unknown id); the files are read after.
 * `shareLinks: false` skips the link list for pages that do not show it (the collection grid).
 */
export async function getCollectionDetail(
  id: string,
  options: { shareLinks?: boolean } = {},
): Promise<CollectionDetail | null> {
  const collection = await getCollectionWithChecks(id);
  if (!collection) return null;
  const [assets, share_links] = await Promise.all([
    listCollectionAssets(id),
    options.shareLinks === false ? Promise.resolve([]) : listShareLinks(id),
  ]);
  return { ...collection, assets, share_links };
}

/**
 * New collection. `creator` is recorded (created_by_user_id, created_by_email) so the person's
 * own collections can be found later; a database without those columns still saves the row.
 */
export async function createCollection(
  input: CollectionInput,
  creator?: { id: string; email: string } | null,
): Promise<Collection> {
  const params = [input.name, input.description, input.cover_asset_id, input.featured];
  let id: string;
  try {
    const { rows } = await db().query<{ id: string }>(
      creator
        ? `insert into asset_library.collections (name, description, cover_asset_id, featured, created_by_user_id, created_by_email)
           values ($1, $2, $3::uuid, $4, $5::uuid, lower($6))
           returning id`
        : `insert into asset_library.collections (name, description, cover_asset_id, featured)
           values ($1, $2, $3::uuid, $4)
           returning id`,
      creator ? [...params, isUuid(creator.id) ? creator.id : null, creator.email] : params,
    );
    id = rows[0].id;
  } catch (error) {
    if (!creator || pgErrorCode(error) !== "42703") throw error;
    const { rows } = await db().query<{ id: string }>(
      `insert into asset_library.collections (name, description, cover_asset_id, featured)
       values ($1, $2, $3::uuid, $4)
       returning id`,
      params,
    );
    id = rows[0].id;
  }
  const created = await getCollection(id);
  if (!created) throw new Error("Failed to load the new collection.");
  return created;
}

export async function updateCollection(
  id: string,
  patch: Partial<CollectionInput>,
): Promise<Collection | null> {
  const existing = await getCollection(id);
  if (!existing) return null;
  await db().query(
    `update asset_library.collections
        set name = $2, description = $3, cover_asset_id = $4::uuid, featured = $5
      where id = $1`,
    [
      id,
      patch.name ?? existing.name,
      patch.description !== undefined ? patch.description : existing.description,
      patch.cover_asset_id !== undefined ? patch.cover_asset_id : existing.cover_asset_id,
      patch.featured ?? existing.featured,
    ],
  );
  return getCollection(id);
}

export async function listCollectionAssetIds(collectionId: string): Promise<string[]> {
  if (!isUuid(collectionId)) return [];
  const { rows } = await db().query<{ id: string }>(
    `select asset_id::text as id from asset_library.collection_assets where collection_id = $1::uuid`,
    [collectionId],
  );
  return rows.map((row) => row.id);
}

/** Returns asset ids that were newly inserted. Already-attached ids are omitted. */
export async function attachAssetsToCollection(
  collectionId: string,
  assetIds: string[],
  client?: PoolClient,
): Promise<string[]> {
  const unique = [...new Set(assetIds.filter((id) => isUuid(id)))];
  if (unique.length === 0) return [];
  const inserted: string[] = [];
  const run = async (c: PoolClient) => {
    for (const assetId of unique) {
      const { rows } = await c.query<{ id: string }>(
        `insert into asset_library.collection_assets (collection_id, asset_id, position)
         select $1::uuid, $2::uuid, coalesce(max(position), -1) + 1
           from asset_library.collection_assets
          where collection_id = $1::uuid
         on conflict (collection_id, asset_id) do nothing
         returning asset_id::text as id`,
        [collectionId, assetId],
      );
      if (rows[0]) inserted.push(rows[0].id);
    }
  };
  if (client) {
    await run(client);
    return inserted;
  }
  const c = await db().connect();
  try {
    await c.query("begin");
    await run(c);
    await c.query("commit");
  } catch (e) {
    await c.query("rollback");
    throw e;
  } finally {
    c.release();
  }
  return inserted;
}

export async function removeAssetFromCollection(
  collectionId: string,
  assetId: string,
): Promise<void> {
  if (!isUuid(collectionId) || !isUuid(assetId)) return;
  await db().query(
    `delete from asset_library.collection_assets where collection_id = $1 and asset_id = $2`,
    [collectionId, assetId],
  );
}

export async function reorderCollectionAssets(
  collectionId: string,
  assetIds: string[],
): Promise<void> {
  if (!isUuid(collectionId)) return;
  const unique = [...new Set(assetIds.filter((id) => isUuid(id)))];
  const client = await db().connect();
  try {
    await client.query("begin");
    const { rows: existing } = await client.query<{ asset_id: string }>(
      `select asset_id::text as asset_id
         from asset_library.collection_assets
        where collection_id = $1
        order by position, asset_id`,
      [collectionId],
    );
    const have = new Set(existing.map((r) => r.asset_id));
    const ordered = unique.filter((id) => have.has(id));
    for (const row of existing) {
      if (!ordered.includes(row.asset_id)) ordered.push(row.asset_id);
    }
    await client.query(`delete from asset_library.collection_assets where collection_id = $1`, [
      collectionId,
    ]);
    for (let i = 0; i < ordered.length; i++) {
      await client.query(
        `insert into asset_library.collection_assets (collection_id, asset_id, position)
         values ($1, $2, $3)`,
        [collectionId, ordered[i], i],
      );
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

// ---------------------------------------------------------------------------
// Admin: archive, delete, owner (Collections → Edit and the AI connector's Admin tools)
// ---------------------------------------------------------------------------

export const COLLECTION_ADMIN_NOT_READY =
  "Archiving and deleting collections needs the 20261016120000_ai_admin_tools.sql migration. Ask the Director to apply it.";

/** Live link ids, and upload links that attach their files here, for previews and archiving. */
export async function collectionLinkState(collectionId: string): Promise<{
  galleryIds: string[];
  shareIds: string[];
  uploadLinks: number;
}> {
  if (!isUuid(collectionId)) return { galleryIds: [], shareIds: [], uploadLinks: 0 };
  const ids = async (sql: string): Promise<string[]> => {
    try {
      const { rows } = await db().query<{ id: string }>(sql, [collectionId]);
      return rows.map((row) => row.id);
    } catch (error) {
      if (isMissingRelation(error)) return [];
      throw error;
    }
  };
  const [galleryIds, shareIds, uploads] = await Promise.all([
    ids(
      `select id::text as id from asset_library.collection_share_links
        where collection_id = $1::uuid and active and (expires_at is null or expires_at > now())`,
    ),
    ids(
      `select id::text as id from asset_library.library_share_links
        where collection_id = $1::uuid and active and revoked_at is null and (expires_at is null or expires_at > now())`,
    ),
    ids(`select upload_link_id::text as id from asset_library.upload_link_collections where collection_id = $1::uuid`),
  ]);
  return { galleryIds, shareIds, uploadLinks: uploads.length };
}

/**
 * Archive (or bring back) a collection. Archiving also takes it off the featured row. Returns
 * null when the collection does not exist or is a request delivery. Throws a missing-column
 * error before the migration.
 */
export async function setCollectionArchived(
  id: string,
  archived: boolean,
  byEmail: string,
): Promise<Collection | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<{ id: string }>(
    archived
      ? `update asset_library.collections
            set archived_at = coalesce(archived_at, now()), archived_by_email = lower($2), featured = false
          where id = $1::uuid and request_id is null
          returning id::text as id`
      : `update asset_library.collections
            set archived_at = null, archived_by_email = null
          where id = $1::uuid and request_id is null
          returning id::text as id`,
    archived ? [id, byEmail] : [id],
  );
  return rows[0] ? getCollection(id) : null;
}

/** Deletes a collection row (never a request delivery). Links and the file list go with it. */
export async function deleteCollection(id: string): Promise<{ id: string; name: string } | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<{ id: string; name: string }>(
    `delete from asset_library.collections
      where id = $1::uuid and request_id is null
      returning id::text as id, name`,
    [id],
  );
  return rows[0] ?? null;
}

/** Records who owns a collection. Returns the previous owner email, or undefined when not found. */
export async function setCollectionOwner(
  id: string,
  owner: { id: string; email: string },
): Promise<string | null | undefined> {
  if (!isUuid(id) || !isUuid(owner.id)) return undefined;
  const { rows } = await db().query<{ previous: string | null }>(
    `with prior as (
       select id, created_by_email from asset_library.collections where id = $1::uuid and request_id is null
     )
     update asset_library.collections c
        set created_by_user_id = $2::uuid, created_by_email = lower($3)
       from prior
      where c.id = prior.id
      returning prior.created_by_email as previous`,
    [id, owner.id, owner.email],
  );
  return rows[0] ? rows[0].previous : undefined;
}

const SHARE_RICH_RETURNING = `id, token, collection_id::text as collection_id, access_mode,
            (password_hash is not null) as has_password,
            expires_at::text as expires_at, allow_download, active,
            created_at::text as created_at,
            password_version, allowed_emails, allowed_min_role,
            coalesce(open_count, 0)::int as open_count, created_by_email`;

export async function createShareLink(
  collectionId: string,
  input: CollectionShareInput,
  createdByEmail?: string | null,
): Promise<CollectionShareLink> {
  const token = newShareToken();
  const password_hash =
    input.access_mode === "password" && input.password ? hashPassword(input.password) : null;
  try {
    const { rows } = await db().query<CollectionShareLink>(
      `insert into asset_library.collection_share_links
         (token, collection_id, access_mode, password_hash, expires_at, allow_download, active,
          created_by_email, allowed_emails, allowed_min_role)
       values ($1, $2, $3, $4, $5, $6, true, $7, $8::text[], $9)
       returning ${SHARE_RICH_RETURNING}`,
      [
        token,
        collectionId,
        input.access_mode,
        password_hash,
        input.expires_at,
        input.allow_download,
        createdByEmail ?? null,
        input.allowed_emails,
        input.allowed_min_role,
      ],
    );
    return mapShare(rows[0]);
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    if (input.access_mode === "login" || input.allowed_emails.length > 0 || input.allowed_min_role) {
      throw new Error("SHARE_ACCESS_UNAVAILABLE");
    }
    const { rows } = await db().query<CollectionShareLink>(
      `insert into asset_library.collection_share_links
         (token, collection_id, access_mode, password_hash, expires_at, allow_download, active, created_by_email)
       values ($1, $2, $3, $4, $5, $6, true, $7)
       returning id, token, collection_id::text as collection_id, access_mode,
                 (password_hash is not null) as has_password,
                 expires_at::text as expires_at, allow_download, active,
                 created_at::text as created_at`,
      [token, collectionId, input.access_mode, password_hash, input.expires_at, input.allow_download, createdByEmail ?? null],
    );
    return mapShare(rows[0]);
  }
}

export async function setShareLinkActive(
  collectionId: string,
  linkId: string,
  active: boolean,
): Promise<CollectionShareLink | null> {
  if (!isUuid(collectionId) || !isUuid(linkId)) return null;
  const rich = await queryShares(
    `update asset_library.collection_share_links
        set active = $3
      where id = $1 and collection_id = $2
      returning ${SHARE_RICH_RETURNING}`,
    [linkId, collectionId, active],
  );
  if (rich !== "missing") return rich[0] ?? null;
  const plain = await queryShares(
    `update asset_library.collection_share_links
        set active = $3
      where id = $1 and collection_id = $2
      returning id, token, collection_id::text as collection_id, access_mode,
                (password_hash is not null) as has_password,
                expires_at::text as expires_at, allow_download, active,
                created_at::text as created_at`,
    [linkId, collectionId, active],
  );
  return plain === "missing" ? null : (plain[0] ?? null);
}

export async function getShareLinkForCollection(
  collectionId: string,
  linkId: string,
): Promise<CollectionShareLink | null> {
  if (!isUuid(collectionId) || !isUuid(linkId)) return null;
  const rich = await queryShares(
    `${SHARE_RICH} where id = $1 and collection_id = $2`,
    [linkId, collectionId],
  );
  if (rich !== "missing") return rich[0] ?? null;
  const plain = await queryShares(`${SHARE_BASE} where id = $1 and collection_id = $2`, [linkId, collectionId]);
  return plain === "missing" ? null : (plain[0] ?? null);
}

export async function updateGalleryShareAccess(
  collectionId: string,
  linkId: string,
  update: {
    gate: ShareGate;
    passwordHash: string | null;
    bumpPassword: boolean;
    allowedEmails: string[];
    allowedMinRole: AppRole | null;
  },
): Promise<CollectionShareLink | null> {
  if (!isUuid(collectionId) || !isUuid(linkId)) return null;
  const { rows } = await db().query<CollectionShareLink>(
    `update asset_library.collection_share_links
        set access_mode = $3,
            password_hash = coalesce($4, password_hash),
            password_version = case when $5::boolean then password_version + 1 else password_version end,
            password_updated_at = case when $5::boolean then now() else password_updated_at end,
            allowed_emails = $6::text[],
            allowed_min_role = $7
      where id = $1 and collection_id = $2
      returning ${SHARE_RICH_RETURNING}`,
    [
      linkId,
      collectionId,
      storedGalleryMode(update.gate),
      update.passwordHash,
      update.bumpPassword,
      update.allowedEmails,
      update.allowedMinRole,
    ],
  );
  return rows[0] ? mapShare(rows[0]) : null;
}

export async function getShareLinkByToken(token: string): Promise<CollectionShareLink | null> {
  const t = token.trim();
  if (!t || t.length > 128) return null;
  const rich = await queryShares(`${SHARE_RICH} where token = $1`, [t]);
  if (rich !== "missing") return rich[0] ?? null;
  const plain = await queryShares(`${SHARE_BASE} where token = $1`, [t]);
  return plain === "missing" ? null : (plain[0] ?? null);
}

export async function getOpenShareByToken(token: string): Promise<CollectionShareLink | null> {
  const link = await getShareLinkByToken(token);
  return link && isShareOpen(link) ? link : null;
}

export async function getSharePasswordHash(id: string): Promise<string | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<{ password_hash: string | null }>(
    `select password_hash from asset_library.collection_share_links where id = $1`,
    [id],
  );
  const hash = rows[0]?.password_hash;
  return hash && hash.trim() ? hash : null;
}

export function galleryAccessLink(link: CollectionShareLink): ShareAccessLink {
  return {
    id: link.id,
    token: link.token,
    gate: galleryGate(link.access_mode),
    passwordVersion: link.password_version,
    allowedEmails: link.allowed_emails,
    allowedMinRole: link.allowed_min_role,
  };
}

/** Approved, unexpired files only. See `isGalleryShareAssetEligible`. */
export function shareableCollectionAssets<T extends Pick<Asset, "status"> & { expired_at?: string | null }>(
  assets: T[],
): T[] {
  return assets.filter(isGalleryShareAssetEligible);
}

/**
 * Streamed STORE zip of a collection's shareable files. Originals come from storage (R2, or
 * Supabase for older rows) through short-lived links. Originals over
 * ZIP_ORIGINAL_MAX_BYTES are never streamed through the function: they are left out and
 * README.txt lists them (with a staff download link for `audience: "staff"`).
 */
export async function zipCollection(
  collectionId: string,
  options: { audience: "staff" | "public"; origin?: string } = { audience: "public" },
): Promise<{
  filename: string;
  stream: ReadableStream<Uint8Array>;
  separate: { id: string; filename: string; url: string | null }[];
} | null> {
  const detail = await getCollectionDetail(collectionId);
  if (!detail) return null;
  const shareable = shareableCollectionAssets(detail.assets);
  const stored = await originalRefsFor(shareable.map((a) => a.id));
  const { zip: inZip, separate: tooBig } = splitZipBySize(
    shareable.map((a, i) => {
      const ref = stored.get(a.id);
      return { id: a.id, index: i, asset: a, ref, bytes: ref ? (ref.bytes ?? a.file_size_bytes) : a.file_size_bytes, fromStorage: Boolean(ref) };
    }),
    ZIP_ORIGINAL_MAX_BYTES,
  );
  const entries: { id: string; filename: string; body: ReadableStream<Uint8Array> }[] = [];
  const unreadable: typeof inZip = [];
  for (const item of inZip) {
    // Originals come only from storage (R2, or Supabase for older rows); Cloudinary is retired.
    // A file whose original cannot be read is listed in README.txt like a big one, never dropped.
    let url: string | null = null;
    if (item.ref) {
      try {
        url = await originalReadUrl(item.ref);
      } catch {
        url = null;
      }
    }
    if (!url) {
      unreadable.push(item);
      continue;
    }
    entries.push({
      id: item.id,
      filename: `${String(item.index + 1).padStart(3, "0")}-${item.asset.filename}`,
      body: lazyRemoteBody(url),
    });
  }
  const origin = options.origin?.replace(/\/+$/, "") ?? "";
  const separate = [
    ...tooBig.map((item) => ({
      id: item.id,
      filename: item.asset.filename,
      url: options.audience === "staff" ? `/api/assets/${item.id}/download?preset=original` : null,
    })),
    // No readable original (none in storage): named in README.txt, with no link that would fail.
    ...unreadable.map((item) => ({ id: item.id, filename: item.asset.filename, url: null })),
  ];
  if (separate.length > 0) {
    const big =
      tooBig.length === 0
        ? ""
        : options.audience === "staff"
          ? zipReadmeText(
              tooBig.map((item, i) => ({ filename: item.asset.filename, bytes: item.bytes, url: `${origin}${separate[i].url}` })),
              formatBytesShort(ZIP_ORIGINAL_MAX_BYTES),
            )
          : zipReadmeText(
              tooBig.map((item) => ({ filename: item.asset.filename, bytes: item.bytes })),
              formatBytesShort(ZIP_ORIGINAL_MAX_BYTES),
            ).replace("Download them one at a time instead:", "Ask the person who shared this link for these files:");
    const missing =
      unreadable.length === 0
        ? ""
        : ["These files could not be read from storage, so they are not in this ZIP:", ...unreadable.map((item) => `- ${item.asset.filename}`), ""].join("\r\n");
    const readme = [big, missing].filter(Boolean).join("\r\n");
    entries.push({ id: "readme", filename: "README.txt", body: textEntryBody(readme) });
  }
  const slug = detail.name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "collection";
  return { filename: `${slug}.zip`, stream: zipStoreStream(entries), separate };
}
