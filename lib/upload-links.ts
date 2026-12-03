import "server-only";
import { randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import { db } from "./db";
import { isUuid, type Facility } from "./assets";
import { isMissingRelation } from "./pg-errors";
import { MAX_UPLOAD_BYTES } from "./large-upload";
import { parseRegionIds, type Region } from "./region-rules";
import { RegionsUnavailableError, regionsForLinks, replaceLinkRegions } from "./regions";
import {
  hashPassword,
  isAccessMode,
  isValidEmail,
  normalizeEmail,
  type AccessMode,
} from "./link-access";

/** Turning "Require who made this" on before 20261027120000_upload_link_require_creator.sql. */
export const REQUIRE_CREATOR_NEEDS_MIGRATION =
  "“Require who made this” is not in the database yet. Apply the latest migration, then try again.";

/** Thrown by create/update when the setting is turned on before its column exists. */
export class RequireCreatorUnavailableError extends Error {
  constructor() {
    super(REQUIRE_CREATOR_NEEDS_MIGRATION);
    this.name = "RequireCreatorUnavailableError";
  }
}

/** A link saved with regions before 20261124120000_regions.sql: refused (409), nothing saved. */
export { RegionsUnavailableError };

/** Either "apply the migration" refusal a link save can give. */
export function isLinkMigrationRefusal(error: unknown): error is Error {
  return error instanceof RequireCreatorUnavailableError || error instanceof RegionsUnavailableError;
}

/**
 * Activity detail for a link save that turned "Require who made this" on or off (null when it did
 * not change). Create passes `before = null` and gets a detail only when the link starts with it on.
 */
export function requireCreatorAudit(
  before: boolean | null,
  after: boolean,
): { detail: string; before: { require_creator: boolean } | null; after: { require_creator: boolean } } | null {
  if (before === after || (before === null && !after)) return null;
  return {
    detail: after ? "Require who made this: on" : "Require who made this: off",
    before: before === null ? null : { require_creator: before },
    after: { require_creator: after },
  };
}

export const LINK_GONE_MESSAGE =
  "This link no longer works. Please reach out to the person who sent it for a new one.";

/** Same as the staff cap (lib/large-upload.ts). A link may set a lower one. */
export const DEFAULT_MAX_FILE_BYTES = MAX_UPLOAD_BYTES;
export const DEFAULT_MAX_FILES = 50;

export const MIME_PREFIXES = ["image", "video", "application", "text"] as const;
export type MimePrefix = (typeof MIME_PREFIXES)[number];

export type UploadLink = {
  id: string;
  token: string;
  name: string;
  active: boolean;
  expires_at: string | null;
  instructions: string | null;
  auto_tags: string[];
  require_name: boolean;
  require_email: boolean;
  /** Visitors must fill in "Who made this?". False on every link until 20261027120000 is applied. */
  require_creator: boolean;
  auto_approve: boolean;
  shared_gallery: boolean;
  allowed_mime_prefixes: string[];
  max_file_size_bytes: number | null;
  max_file_count: number | null;
  preset_tags: string[];
  access_mode: AccessMode;
  has_password: boolean;
  /** Bumped when the password changes; access cookies carry it. 1 before the column exists. */
  password_version: number;
  invite_emails: string[];
  creator_id: string | null;
  created_at: string;
  updated_at: string;
  facilities: Facility[];
  /** Regions every upload through this link gets. Empty before 20261124120000_regions.sql. */
  regions: Region[];
  collections: { id: string; name: string }[];
  core: boolean;
};

export type UploadLinkInput = {
  name: string;
  active: boolean;
  expires_at: string | null;
  instructions: string | null;
  auto_tags: string[];
  require_name: boolean;
  require_email: boolean;
  /** Visitors must fill in "Who made this?". False on every link until 20261027120000 is applied. */
  require_creator: boolean;
  auto_approve: boolean;
  shared_gallery: boolean;
  allowed_mime_prefixes: string[];
  max_file_size_bytes: number | null;
  max_file_count: number | null;
  preset_tags: string[];
  access_mode: AccessMode;
  password: string | null;
  invite_emails: string[];
  facilityIds: string[];
  regionIds: string[];
  collectionIds: string[];
  core: boolean;
};

const FACILITIES_JSON = `coalesce(
  (select json_agg(json_build_object('id', f.id::text, 'name', f.name) order by case when lower(f.name) = 'corporate' then 0 else 1 end, f.name)
     from asset_library.upload_link_facilities ulf
     join asset_library.facilities f on f.id = ulf.facility_id
    where ulf.upload_link_id = ul.id),
  '[]'::json
) as facilities`;

const COLLECTIONS_JSON = `coalesce(
  (select json_agg(json_build_object('id', c.id::text, 'name', c.name) order by lower(c.name), c.id)
     from asset_library.upload_link_collections ulc
     join asset_library.collections c on c.id = ulc.collection_id
    where ulc.upload_link_id = ul.id),
  '[]'::json
) as collections`;

const LINK_SELECT = `select ul.id, ul.token, ul.name, ul.active,
            ul.expires_at::text as expires_at, ul.instructions,
            ul.auto_tags, ul.require_name, ul.require_email, ul.auto_approve,
            coalesce((to_jsonb(ul) ->> 'require_creator')::boolean, false) as require_creator,
            ul.shared_gallery, ul.allowed_mime_prefixes,
            ul.max_file_size_bytes::bigint as max_file_size_bytes,
            ul.max_file_count,
            ul.preset_tags, ul.access_mode, ul.core,
            (ul.password_hash is not null) as has_password,
            coalesce((to_jsonb(ul) ->> 'password_version')::int, 1) as password_version,
            ul.invite_emails, ul.creator_id::text as creator_id,
            ul.created_at::text as created_at, ul.updated_at::text as updated_at,
            ${FACILITIES_JSON},
            ${COLLECTIONS_JSON}
       from asset_library.upload_links ul`;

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

function asStringArray(value: string[] | null | undefined): string[] {
  return Array.isArray(value) ? value.filter((t) => typeof t === "string" && t.trim()) : [];
}

function mapLink(row: UploadLink): UploadLink {
  return {
    ...row,
    auto_tags: asStringArray(row.auto_tags),
    preset_tags: asStringArray(row.preset_tags),
    allowed_mime_prefixes: asStringArray(row.allowed_mime_prefixes),
    max_file_size_bytes:
      row.max_file_size_bytes == null ? null : Number(row.max_file_size_bytes),
    access_mode: isAccessMode(row.access_mode) ? row.access_mode : "open",
    has_password: Boolean(row.has_password),
    require_creator: row.require_creator === true,
    password_version: Number.isInteger(Number(row.password_version)) && Number(row.password_version) >= 1
      ? Number(row.password_version)
      : 1,
    invite_emails: asStringArray(row.invite_emails).map((e) => normalizeEmail(e)),
    facilities: asFacilities(row.facilities),
    regions: [],
    collections: asFacilities(row.collections),
    core: Boolean(row.core),
  };
}

export function newUploadToken(): string {
  return randomBytes(18).toString("base64url");
}

export function isLinkOpen(link: Pick<UploadLink, "active" | "expires_at">): boolean {
  if (!link.active) return false;
  if (!link.expires_at) return true;
  return new Date(link.expires_at).getTime() > Date.now();
}

export function maxFileBytes(link: Pick<UploadLink, "max_file_size_bytes">): number {
  return link.max_file_size_bytes && link.max_file_size_bytes > 0
    ? Math.min(link.max_file_size_bytes, MAX_UPLOAD_BYTES)
    : DEFAULT_MAX_FILE_BYTES;
}

export function maxFiles(link: Pick<UploadLink, "max_file_count">): number {
  return link.max_file_count && link.max_file_count >= 1 ? link.max_file_count : DEFAULT_MAX_FILES;
}

export function mimeAllowed(link: Pick<UploadLink, "allowed_mime_prefixes">, mime: string): boolean {
  const prefixes = link.allowed_mime_prefixes.filter((p) =>
    (MIME_PREFIXES as readonly string[]).includes(p),
  );
  if (prefixes.length === 0) return true;
  const top = (mime.split("/")[0] || "application").toLowerCase();
  return prefixes.includes(top);
}

export function parseTagList(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value.map((t) => String(t))
    : typeof value === "string"
      ? value.split(",")
      : [];
  const out: string[] = [];
  for (const item of raw) {
    const name = item.trim();
    if (name && !out.some((t) => t.toLowerCase() === name.toLowerCase())) out.push(name);
  }
  return out;
}

export function formatSubmitter(name: string | null, email: string | null): string | null {
  const n = name?.trim() || "";
  const e = email?.trim() || "";
  if (n && e) return `${n} <${e}>`;
  return n || e || null;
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

function asPositiveInt(value: unknown): number | null | undefined {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return Math.floor(n);
}

export function parseEmailList(value: unknown): string[] | { error: string } {
  const raw = Array.isArray(value)
    ? value.map((t) => String(t))
    : typeof value === "string"
      ? value.split(/[\s,;]+/)
      : [];
  const out: string[] = [];
  for (const item of raw) {
    const email = normalizeEmail(item);
    if (!email) continue;
    if (!isValidEmail(email)) return { error: `Invite list has an invalid email: ${item.trim()}` };
    if (!out.includes(email)) out.push(email);
  }
  return out;
}

export function accessFieldsError(
  input: Partial<UploadLinkInput>,
  existing?: Pick<UploadLink, "access_mode" | "has_password" | "invite_emails">,
): string | null {
  const mode = input.access_mode ?? existing?.access_mode ?? "open";
  if (mode === "password") {
    const hasNew = Boolean(input.password?.trim());
    if (!hasNew && !existing?.has_password) {
      return "Password is required for password-protected links.";
    }
  }
  if (mode === "invite_only") {
    const emails = input.invite_emails ?? existing?.invite_emails ?? [];
    if (emails.length === 0) return "Add at least one invite email for invite-only links.";
  }
  return null;
}

/** Parse create/update JSON. `partial` allows pause-only PATCH. */
export function parseUploadLinkBody(
  body: unknown,
  partial: boolean,
): { error: string } | { input: Partial<UploadLinkInput> } {
  if (!body || typeof body !== "object") return { error: "Invalid JSON" };
  const b = body as Record<string, unknown>;
  const input: Partial<UploadLinkInput> = {};

  if (b.name !== undefined || !partial) {
    const name = asOptionalString(b.name);
    if (!name) return { error: "Name is required." };
    input.name = name;
  }
  if (b.active !== undefined || !partial) input.active = asBool(b.active, true);
  if (b.expires_at !== undefined || !partial) {
    const raw = asOptionalString(b.expires_at);
    if (!raw) {
      input.expires_at = null;
    } else {
      const d = new Date(raw);
      if (Number.isNaN(d.getTime())) return { error: "Expiry is not a valid date." };
      input.expires_at = d.toISOString();
    }
  }
  if (b.instructions !== undefined || !partial) {
    input.instructions = asOptionalString(b.instructions);
  }
  if (b.auto_tags !== undefined || !partial) input.auto_tags = parseTagList(b.auto_tags);
  if (b.require_name !== undefined || !partial) input.require_name = asBool(b.require_name, false);
  if (b.require_email !== undefined || !partial) input.require_email = asBool(b.require_email, false);
  if (b.require_creator !== undefined || !partial) {
    input.require_creator = asBool(b.require_creator, false);
  }
  if (b.auto_approve !== undefined || !partial) input.auto_approve = asBool(b.auto_approve, false);
  if (b.shared_gallery !== undefined || !partial) input.shared_gallery = asBool(b.shared_gallery, false);
  if (b.allowed_mime_prefixes !== undefined || !partial) {
    const prefixes = parseTagList(b.allowed_mime_prefixes).filter((p) =>
      (MIME_PREFIXES as readonly string[]).includes(p),
    );
    input.allowed_mime_prefixes = prefixes;
  }
  if (b.max_file_size_bytes !== undefined || b.max_file_size_mb !== undefined || !partial) {
    if (b.max_file_size_bytes !== undefined) {
      const n = asPositiveInt(b.max_file_size_bytes);
      if (n === undefined) return { error: "Max file size must be a positive number of bytes." };
      input.max_file_size_bytes = n;
    } else if (b.max_file_size_mb !== undefined) {
      const n = asPositiveInt(b.max_file_size_mb);
      if (n === undefined) return { error: "Max file size must be a positive number of MB." };
      input.max_file_size_bytes = n == null ? null : n * 1024 * 1024;
    } else {
      input.max_file_size_bytes = null;
    }
  }
  if (b.max_file_count !== undefined || !partial) {
    const n = asPositiveInt(b.max_file_count);
    if (n === undefined) return { error: "Max file count must be a positive integer." };
    input.max_file_count = n;
  }
  if (b.preset_tags !== undefined || !partial) input.preset_tags = parseTagList(b.preset_tags);
  if (b.access_mode !== undefined || !partial) {
    const mode = b.access_mode == null || b.access_mode === "" ? "open" : b.access_mode;
    if (!isAccessMode(mode)) {
      return { error: "Access mode must be open, password, or invite-only." };
    }
    input.access_mode = mode;
  }
  if (b.password !== undefined) {
    const password = String(b.password);
    if (password.trim()) input.password = password;
  }
  if (b.invite_emails !== undefined || !partial) {
    const emails = parseEmailList(b.invite_emails);
    if (!Array.isArray(emails)) return { error: emails.error };
    input.invite_emails = emails;
  }
  if (b.facility_ids !== undefined || !partial) {
    const ids = Array.isArray(b.facility_ids)
      ? b.facility_ids.map((id) => String(id).trim()).filter((id) => isUuid(id))
      : [];
    input.facilityIds = ids;
  }
  if (b.region_ids !== undefined || !partial) input.regionIds = parseRegionIds(b.region_ids);
  if (b.collection_ids !== undefined || !partial) {
    const ids = Array.isArray(b.collection_ids)
      ? b.collection_ids.map((id) => String(id).trim()).filter((id) => isUuid(id))
      : [];
    input.collectionIds = ids;
  }
  if (b.core !== undefined || !partial) input.core = asBool(b.core, false);
  return { input };
}

export function completeUploadLinkInput(p: Partial<UploadLinkInput>): UploadLinkInput {
  return {
    name: p.name ?? "",
    active: p.active ?? true,
    expires_at: p.expires_at ?? null,
    instructions: p.instructions ?? null,
    auto_tags: p.auto_tags ?? [],
    require_name: p.require_name ?? false,
    require_email: p.require_email ?? false,
    require_creator: p.require_creator ?? false,
    auto_approve: p.auto_approve ?? false,
    shared_gallery: p.shared_gallery ?? false,
    allowed_mime_prefixes: p.allowed_mime_prefixes ?? [],
    max_file_size_bytes: p.max_file_size_bytes ?? null,
    max_file_count: p.max_file_count ?? null,
    preset_tags: p.preset_tags ?? [],
    access_mode: p.access_mode ?? "open",
    password: p.password ?? null,
    invite_emails: p.invite_emails ?? [],
    facilityIds: p.facilityIds ?? [],
    regionIds: p.regionIds ?? [],
    collectionIds: p.collectionIds ?? [],
    core: p.core ?? false,
  };
}

async function replaceFacilities(
  client: PoolClient,
  linkId: string,
  facilityIds: string[],
): Promise<void> {
  await client.query(`delete from asset_library.upload_link_facilities where upload_link_id = $1`, [
    linkId,
  ]);
  const unique = [...new Set(facilityIds.filter((id) => isUuid(id)))];
  for (const facilityId of unique) {
    await client.query(
      `insert into asset_library.upload_link_facilities (upload_link_id, facility_id)
       values ($1, $2) on conflict do nothing`,
      [linkId, facilityId],
    );
  }
}

async function replaceCollections(
  client: PoolClient,
  linkId: string,
  collectionIds: string[],
): Promise<void> {
  await client.query(`delete from asset_library.upload_link_collections where upload_link_id = $1`, [
    linkId,
  ]);
  const unique = [...new Set(collectionIds.filter((id) => isUuid(id)))];
  for (const collectionId of unique) {
    await client.query(
      `insert into asset_library.upload_link_collections (upload_link_id, collection_id)
       values ($1, $2) on conflict do nothing`,
      [linkId, collectionId],
    );
  }
}

/**
 * Writes `require_creator` inside the caller's transaction. Before 20261027120000 adds the column
 * the link still saves with the setting off; turning it on is refused instead of silently dropped.
 */
async function writeRequireCreator(client: PoolClient, linkId: string, value: boolean): Promise<void> {
  await client.query("savepoint require_creator");
  try {
    await client.query(`update asset_library.upload_links set require_creator = $2 where id = $1`, [
      linkId,
      value,
    ]);
    await client.query("release savepoint require_creator");
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    await client.query("rollback to savepoint require_creator");
    if (value) throw new RequireCreatorUnavailableError();
  }
}

/** Maps rows and adds their regions (one query; none before the regions migration). */
async function mapLinks(rows: UploadLink[]): Promise<UploadLink[]> {
  const links = rows.map(mapLink);
  const regions = await regionsForLinks(links.map((link) => link.id));
  return links.map((link) => ({ ...link, regions: regions.get(link.id) ?? [] }));
}

export async function listUploadLinks(): Promise<UploadLink[]> {
  const { rows } = await db().query<UploadLink>(`${LINK_SELECT} order by ul.created_at desc, ul.id desc`);
  return mapLinks(rows);
}

export async function getUploadLink(id: string): Promise<UploadLink | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<UploadLink>(`${LINK_SELECT} where ul.id = $1`, [id]);
  return rows[0] ? (await mapLinks([rows[0]]))[0] : null;
}

export async function getUploadLinkByToken(token: string): Promise<UploadLink | null> {
  const t = token.trim();
  if (!t) return null;
  const { rows } = await db().query<UploadLink>(`${LINK_SELECT} where ul.token = $1`, [t]);
  return rows[0] ? (await mapLinks([rows[0]]))[0] : null;
}

export async function getOpenUploadLinkByToken(token: string): Promise<UploadLink | null> {
  const link = await getUploadLinkByToken(token);
  return link && isLinkOpen(link) ? link : null;
}

export async function getUploadLinkPasswordHash(id: string): Promise<string | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<{ password_hash: string | null }>(
    `select password_hash from asset_library.upload_links where id = $1`,
    [id],
  );
  const hash = rows[0]?.password_hash;
  return hash && hash.trim() ? hash : null;
}

export async function createUploadLink(input: UploadLinkInput): Promise<UploadLink> {
  const token = newUploadToken();
  const client = await db().connect();
  try {
    await client.query("begin");
    const { rows } = await client.query<{ id: string }>(
      `insert into asset_library.upload_links
         (token, name, active, expires_at, instructions, auto_tags, require_name, require_email,
          auto_approve, shared_gallery, allowed_mime_prefixes, max_file_size_bytes, max_file_count,
          preset_tags, access_mode, password_hash, invite_emails, creator_id, core)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, null, $18)
       returning id`,
      [
        token,
        input.name,
        input.active,
        input.expires_at,
        input.instructions,
        input.auto_tags,
        input.require_name,
        input.require_email,
        input.auto_approve,
        input.shared_gallery,
        input.allowed_mime_prefixes,
        input.max_file_size_bytes,
        input.max_file_count,
        input.preset_tags,
        input.access_mode,
        input.access_mode === "password" && input.password?.trim()
          ? hashPassword(input.password.trim())
          : null,
        input.invite_emails,
        input.core,
      ],
    );
    if (input.require_creator) await writeRequireCreator(client, rows[0].id, true);
    await replaceFacilities(client, rows[0].id, input.facilityIds);
    if (input.regionIds.length > 0) await replaceLinkRegions(client, rows[0].id, input.regionIds);
    await replaceCollections(client, rows[0].id, input.collectionIds);
    await client.query("commit");
    const created = await getUploadLink(rows[0].id);
    if (!created) throw new Error("Failed to load created link.");
    return created;
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

export async function updateUploadLink(
  id: string,
  patch: Partial<UploadLinkInput> & { active?: boolean },
): Promise<UploadLink | null> {
  if (!isUuid(id)) return null;
  const existing = await getUploadLink(id);
  if (!existing) return null;

  const name = patch.name ?? existing.name;
  const active = patch.active ?? existing.active;
  const expires_at = patch.expires_at !== undefined ? patch.expires_at : existing.expires_at;
  const instructions = patch.instructions !== undefined ? patch.instructions : existing.instructions;
  const auto_tags = patch.auto_tags ?? existing.auto_tags;
  const require_name = patch.require_name ?? existing.require_name;
  const require_email = patch.require_email ?? existing.require_email;
  const require_creator = patch.require_creator ?? existing.require_creator;
  const auto_approve = patch.auto_approve ?? existing.auto_approve;
  const shared_gallery = patch.shared_gallery ?? existing.shared_gallery;
  const allowed_mime_prefixes = patch.allowed_mime_prefixes ?? existing.allowed_mime_prefixes;
  const max_file_size_bytes =
    patch.max_file_size_bytes !== undefined ? patch.max_file_size_bytes : existing.max_file_size_bytes;
  const max_file_count = patch.max_file_count !== undefined ? patch.max_file_count : existing.max_file_count;
  const preset_tags = patch.preset_tags ?? existing.preset_tags;
  const access_mode = patch.access_mode ?? existing.access_mode;
  const invite_emails = patch.invite_emails ?? existing.invite_emails;
  const facilityIds = patch.facilityIds ?? existing.facilities.map((f) => f.id);
  const collectionIds = patch.collectionIds ?? existing.collections.map((c) => c.id);
  const core = patch.core ?? existing.core;

  let password_hash: string | null = null;
  const passwordChanged = access_mode === "password" && Boolean(patch.password?.trim());
  if (access_mode === "password") {
    password_hash = patch.password?.trim()
      ? hashPassword(patch.password.trim())
      : await getUploadLinkPasswordHash(id);
  }

  const client = await db().connect();
  try {
    await client.query("begin");
    await client.query(
      `update asset_library.upload_links
          set name = $2, active = $3, expires_at = $4, instructions = $5, auto_tags = $6,
              require_name = $7, require_email = $8, auto_approve = $9, shared_gallery = $10,
              allowed_mime_prefixes = $11, max_file_size_bytes = $12, max_file_count = $13,
              preset_tags = $14, access_mode = $15, password_hash = $16, invite_emails = $17,
              core = $18
        where id = $1`,
      [
        id,
        name,
        active,
        expires_at,
        instructions,
        auto_tags,
        require_name,
        require_email,
        auto_approve,
        shared_gallery,
        allowed_mime_prefixes,
        max_file_size_bytes,
        max_file_count,
        preset_tags,
        access_mode,
        password_hash,
        invite_emails,
        core,
      ],
    );
    if (require_creator !== existing.require_creator) {
      await writeRequireCreator(client, id, require_creator);
    }
    if (passwordChanged) {
      // A new password cuts off visitors who unlocked the old one. Skipped (not
      // fatal) until 20261011150000_link_password_attempts.sql adds the column.
      await client.query("savepoint password_version");
      try {
        await client.query(
          `update asset_library.upload_links set password_version = password_version + 1 where id = $1`,
          [id],
        );
        await client.query("release savepoint password_version");
      } catch (error) {
        if (!isMissingRelation(error)) throw error;
        await client.query("rollback to savepoint password_version");
      }
    }
    if (patch.facilityIds) {
      await replaceFacilities(client, id, facilityIds);
    }
    if (patch.regionIds) {
      await replaceLinkRegions(client, id, patch.regionIds);
    }
    if (patch.collectionIds) {
      await replaceCollections(client, id, collectionIds);
    }
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
  return getUploadLink(id);
}
