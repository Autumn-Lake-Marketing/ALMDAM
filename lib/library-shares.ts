import "server-only";
import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { db } from "./db";
import { isUuid } from "./assets";
import { isAppRole, type AppRole } from "./auth-rules";
import { hashPassword } from "./link-access";
import { isMissingRelation, pgErrorCode } from "./pg-errors";
import type { LibraryShareInput, LibraryShareLink, LibraryShareMode, WatermarkPosition } from "./library-share";
import { isWatermarkStyle } from "./watermark-mark";
import { isShareGate, type ShareAccessLink, type ShareGate } from "./share-access-rules";

const BASE_RETURNING = `id::text as id, token, collection_id::text as collection_id,
            access_mode, watermark_enabled, watermark_text, watermark_position,
            coalesce(watermark_style, 'corner') as watermark_style,
            expires_at::text as expires_at, active, revoked_at::text as revoked_at,
            created_by_email, created_at::text as created_at`;

const GATE_RETURNING = `${BASE_RETURNING},
            viewer_access, password_version, (password_hash is not null) as has_password,
            allowed_emails, allowed_min_role, coalesce(open_count, 0)::int as open_count`;

type ShareRow = LibraryShareLink & {
  viewer_access?: string | null;
  allowed_emails?: string[] | null;
  allowed_min_role?: string | null;
};

function mapLink(row: ShareRow): LibraryShareLink {
  const mode: LibraryShareMode = row.access_mode === "watermarked" ? "watermarked" : "full";
  const raw = row.watermark_position;
  const position: WatermarkPosition | null =
    raw === "ne" || raw === "nw" || raw === "se" || raw === "sw" ? raw : null;
  const gate: ShareGate = isShareGate(String(row.viewer_access ?? "")) ? (row.viewer_access as ShareGate) : "link";
  const emails = Array.isArray(row.allowed_emails) ? row.allowed_emails.map((item) => String(item)) : [];
  const min = typeof row.allowed_min_role === "string" && isAppRole(row.allowed_min_role) ? row.allowed_min_role : null;
  return {
    ...row,
    access_mode: mode,
    watermark_enabled: Boolean(row.watermark_enabled),
    watermark_text: row.watermark_text,
    watermark_position: position,
    watermark_style: isWatermarkStyle(String(row.watermark_style ?? "")) ? row.watermark_style : "corner",
    active: Boolean(row.active),
    viewer_access: gate,
    password_version: Number(row.password_version) || 1,
    has_password: Boolean(row.has_password),
    allowed_emails: emails,
    allowed_min_role: min,
    open_count: Number(row.open_count) || 0,
  };
}

function stripStyleColumn(sql: string): string {
  return sql.replace("coalesce(watermark_style, 'corner') as watermark_style,\n            ", "");
}

async function queryLinks(sql: string, params: unknown[]): Promise<LibraryShareLink[] | null> {
  try {
    const { rows } = await db().query<ShareRow>(sql, params);
    return rows.map(mapLink);
  } catch (error) {
    if (pgErrorCode(error) === "42703" && sql.includes("watermark_style")) {
      try {
        const { rows } = await db().query<ShareRow>(stripStyleColumn(sql), params);
        return rows.map((row) => mapLink({ ...row, watermark_style: "corner" }));
      } catch (again) {
        if (isMissingRelation(again)) return null;
        throw again;
      }
    }
    if (isMissingRelation(error)) return null;
    throw error;
  }
}

export function newLibraryShareToken(): string {
  return randomBytes(18).toString("base64url");
}

export async function listLibraryShareLinks(collectionId: string): Promise<LibraryShareLink[]> {
  if (!isUuid(collectionId)) return [];
  const rich = await queryLinks(
    `select ${GATE_RETURNING} from asset_library.library_share_links
      where collection_id = $1 order by created_at desc, id desc`,
    [collectionId],
  );
  if (rich) return rich;
  const plain = await queryLinks(
    `select ${BASE_RETURNING} from asset_library.library_share_links
      where collection_id = $1 order by created_at desc, id desc`,
    [collectionId],
  );
  return plain ?? [];
}

export type LibraryShareAccessWrite = {
  gate: ShareGate;
  password: string | null;
  allowedEmails: string[];
  allowedMinRole: AppRole | null;
};

export class ShareAccessSchemaError extends Error {
  constructor() {
    super("SHARE_ACCESS_UNAVAILABLE");
    this.name = "ShareAccessSchemaError";
  }
}

export async function createLibraryShareLink(
  collectionId: string,
  input: LibraryShareInput,
  createdByEmail: string,
  access: LibraryShareAccessWrite,
  /** Run inside the caller's transaction. A savepoint keeps the old-schema fallback working. */
  client?: PoolClient,
): Promise<LibraryShareLink> {
  const token = newLibraryShareToken();
  const passwordHash = access.gate === "password" && access.password ? hashPassword(access.password) : null;
  const q = client ?? db();
  if (client) await client.query("savepoint library_share_insert");
  try {
    const { rows } = await q.query<ShareRow>(
      `insert into asset_library.library_share_links
         (token, collection_id, access_mode, watermark_enabled, watermark_text,
          watermark_position, watermark_style, expires_at, active, created_by_email,
          viewer_access, password_hash, allowed_emails, allowed_min_role)
       values ($1, $2::uuid, $3, $4, $5, $6, $7, $8, true, $9, $10, $11, $12::text[], $13)
       returning ${GATE_RETURNING}`,
      [
        token,
        collectionId,
        input.access_mode,
        input.watermark_enabled,
        input.watermark_text,
        input.watermark_position,
        input.watermark_style,
        input.expires_at,
        createdByEmail,
        access.gate,
        passwordHash,
        access.allowedEmails,
        access.allowedMinRole,
      ],
    );
    if (client) await client.query("release savepoint library_share_insert");
    return mapLink(rows[0]);
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    if (client) await client.query("rollback to savepoint library_share_insert");
    if (access.gate !== "link") throw new ShareAccessSchemaError();
    const { rows } = await q.query<ShareRow>(
      `insert into asset_library.library_share_links
         (token, collection_id, access_mode, watermark_enabled, watermark_text,
          watermark_position, expires_at, active, created_by_email)
       values ($1, $2::uuid, $3, $4, $5, $6, $7, true, $8)
       returning ${stripStyleColumn(BASE_RETURNING)}`,
      [
        token,
        collectionId,
        input.access_mode,
        input.watermark_enabled,
        input.watermark_text,
        input.watermark_position,
        input.expires_at,
        createdByEmail,
      ],
    );
    return mapLink(rows[0]);
  }
}

export async function revokeLibraryShareLink(
  collectionId: string,
  linkId: string,
): Promise<LibraryShareLink | null> {
  if (!isUuid(collectionId) || !isUuid(linkId)) return null;
  const rich = await queryLinks(
    `update asset_library.library_share_links
        set active = false,
            revoked_at = coalesce(revoked_at, now())
      where id = $1::uuid and collection_id = $2::uuid
      returning ${GATE_RETURNING}`,
    [linkId, collectionId],
  );
  if (rich) return rich[0] ?? null;
  const plain = await queryLinks(
    `update asset_library.library_share_links
        set active = false,
            revoked_at = coalesce(revoked_at, now())
      where id = $1::uuid and collection_id = $2::uuid
      returning ${BASE_RETURNING}`,
    [linkId, collectionId],
  );
  return plain?.[0] ?? null;
}

export async function getLibraryShareLink(collectionId: string, linkId: string): Promise<LibraryShareLink | null> {
  if (!isUuid(collectionId) || !isUuid(linkId)) return null;
  const rich = await queryLinks(
    `select ${GATE_RETURNING} from asset_library.library_share_links where id = $1::uuid and collection_id = $2::uuid`,
    [linkId, collectionId],
  );
  if (rich) return rich[0] ?? null;
  const plain = await queryLinks(
    `select ${BASE_RETURNING} from asset_library.library_share_links where id = $1::uuid and collection_id = $2::uuid`,
    [linkId, collectionId],
  );
  return plain?.[0] ?? null;
}

export async function updateLibraryShareAccess(
  collectionId: string,
  linkId: string,
  update: {
    gate: ShareGate;
    passwordHash: string | null;
    bumpPassword: boolean;
    allowedEmails: string[];
    allowedMinRole: AppRole | null;
  },
): Promise<LibraryShareLink | null> {
  if (!isUuid(collectionId) || !isUuid(linkId)) return null;
  const { rows } = await db().query<ShareRow>(
    `update asset_library.library_share_links
        set viewer_access = $3,
            password_hash = coalesce($4, password_hash),
            password_version = case when $5::boolean then password_version + 1 else password_version end,
            password_updated_at = case when $5::boolean then now() else password_updated_at end,
            allowed_emails = $6::text[],
            allowed_min_role = $7
      where id = $1::uuid and collection_id = $2::uuid
      returning ${GATE_RETURNING}`,
    [
      linkId,
      collectionId,
      update.gate,
      update.passwordHash,
      update.bumpPassword,
      update.allowedEmails,
      update.allowedMinRole,
    ],
  );
  return rows[0] ? mapLink(rows[0]) : null;
}

export async function getLibrarySharePasswordHash(id: string): Promise<string | null> {
  if (!isUuid(id)) return null;
  try {
    const { rows } = await db().query<{ password_hash: string | null }>(
      `select password_hash from asset_library.library_share_links where id = $1::uuid`,
      [id],
    );
    const hash = rows[0]?.password_hash;
    return hash && hash.trim() ? hash : null;
  } catch (error) {
    if (isMissingRelation(error)) return null;
    throw error;
  }
}

/**
 * The restricted file on an access-request delivery, and only for the share this fulfil created.
 * Any other link, including another share of the same collection, gets null and stays approved-only.
 * A file whose photo release has ended (restricted for that reason, or still linked to an expired or
 * revoked release) gets null too, so a later revocation stops the grant.
 */
export async function accessGrantAssetId(collectionId: string, token: string): Promise<string | null> {
  const shareToken = token.trim();
  if (!isUuid(collectionId) || !shareToken || shareToken.length > 128) return null;
  try {
    const { rows } = await db().query<{ id: string }>(
      `select r.target_asset_id::text as id
         from asset_library.collections c
         join asset_library.asset_requests r on r.id = c.request_id
         join asset_library.library_share_links s on s.id = r.fulfilled_share_link_id
        where c.id = $1::uuid
          and s.token = $2
          and s.collection_id = c.id
          and r.request_type = 'access'
          and r.status = 'fulfilled'
          and r.target_asset_id is not null
          and not exists (
            select 1 from asset_library.assets a
             where a.id = r.target_asset_id
               and a.restriction_reason in ('release_revoked', 'release_expired')
          )
          and not exists (
            select 1
              from asset_library.asset_releases ar
              join asset_library.photo_releases pr on pr.id = ar.release_id
             where ar.asset_id = r.target_asset_id
               and ar.removed_at is null
               and (pr.revoked_at is not null
                    or (pr.expires_on is not null and pr.expires_on <= (now() at time zone 'utc')::date))
          )`,
      [collectionId, shareToken],
    );
    return rows[0]?.id ?? null;
  } catch (error) {
    if (isMissingRelation(error)) return null;
    throw error;
  }
}

export async function getLibraryShareByToken(token: string): Promise<LibraryShareLink | null> {
  const t = token.trim();
  if (!t || t.length > 128) return null;
  const rich = await queryLinks(
    `select ${GATE_RETURNING} from asset_library.library_share_links where token = $1`,
    [t],
  );
  if (rich) return rich[0] ?? null;
  const plain = await queryLinks(
    `select ${BASE_RETURNING} from asset_library.library_share_links where token = $1`,
    [t],
  );
  return plain?.[0] ?? null;
}

const ASSET_SELECT = `select a.id::text as id, a.filename, a.mime_type, a.status::text as status,
            a.restriction_reason, a.expired_at::text as expired_at,
            a.cloudinary_public_id, a.cloudinary_url
       from asset_library.collection_assets ca
       join asset_library.assets a on a.id = ca.asset_id`;

export type LibraryShareAsset = {
  id: string;
  filename: string;
  mime_type: string;
  status: string;
  restriction_reason: string | null;
  expired_at: string | null;
  cloudinary_public_id: string;
  cloudinary_url: string;
};

export async function listLibraryShareAssets(
  collectionId: string,
  eligibleOnly = false,
): Promise<LibraryShareAsset[]> {
  if (!isUuid(collectionId)) return [];
  const { rows } = await db().query<LibraryShareAsset>(
    `${ASSET_SELECT}
      where ca.collection_id = $1::uuid
        ${eligibleOnly ? "and a.status = 'approved'" : ""}
      order by ca.position, ca.asset_id`,
    [collectionId],
  );
  return rows;
}

type StoredOriginalColumns = {
  original_storage_path: string | null;
  original_storage: string | null;
  original_bytes: string | null;
};

/** One member for the download route. The original key and store are server only; never render them. */
export async function getLibraryShareAsset(
  collectionId: string,
  assetId: string,
): Promise<(LibraryShareAsset & StoredOriginalColumns) | null> {
  if (!isUuid(collectionId) || !isUuid(assetId)) return null;
  const { rows } = await db().query<LibraryShareAsset & StoredOriginalColumns>(
    `${ASSET_SELECT.replace(
      "a.cloudinary_public_id, a.cloudinary_url",
      `a.cloudinary_public_id, a.cloudinary_url,
       (to_jsonb(a)->>'original_storage_path') as original_storage_path,
       (to_jsonb(a)->>'original_storage') as original_storage,
       (to_jsonb(a)->>'original_bytes') as original_bytes`,
    )} where ca.collection_id = $1::uuid and a.id = $2::uuid`,
    [collectionId, assetId],
  );
  return rows[0] ?? null;
}

export function libraryAccessLink(link: LibraryShareLink): ShareAccessLink {
  return {
    id: link.id,
    token: link.token,
    gate: link.viewer_access,
    passwordVersion: link.password_version,
    allowedEmails: link.allowed_emails,
    allowedMinRole: link.allowed_min_role,
  };
}
