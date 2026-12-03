import "server-only";
import { db } from "./db";
import { isUuid } from "./assets";
import { enforceAssetExpiry } from "./asset-expiry";
import { enforceReleaseRestrictions } from "./photo-releases";
import { isMissingRelation } from "./pg-errors";
import { BRANDING_WORD_MIN, BRANDING_WORDS } from "./search-suggest-rules";
import { pickBrandingCards, pickFullColorCover, type BrandingMatchRow } from "./branding-card-rules";

/**
 * Branding core assets (supabase/migrations/20261023120100_core_assets.sql): one record per logo
 * layout inside a kit (Alice Manor · Stacked), with its versions (colours and formats) linked
 * through core_kit_variants.core_asset_id. Before the migration is applied every read is empty.
 *
 * Visibility matches the brand page: Viewers and Contributors see approved, unexpired versions
 * after the photo-release and expiry checks; Approvers and Admins also see the others.
 */

export type CoreAssetVersion = {
  id: string;
  filename: string;
  mime_type: string;
  cloudinary_url: string;
  cloudinary_public_id: string;
  file_size_bytes: number;
  status: string;
  expired_at: string | null;
  restriction_reason: string | null;
  label: string;
  position: number;
  has_alpha: boolean | null;
  width: number | null;
  height: number | null;
};

export type CoreAssetDetail = {
  id: string;
  kit_id: string;
  kit_name: string;
  layout: string;
  versions: CoreAssetVersion[];
};

type VersionRow = Omit<CoreAssetVersion, "width" | "height"> & { width: number | string | null; height: number | string | null };

function pixel(value: number | string | null): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export async function getCoreAsset(
  id: string,
  opts: { includeUnapproved?: boolean } = {},
): Promise<CoreAssetDetail | null> {
  if (!isUuid(id)) return null;
  let head: { id: string; kit_id: string; kit_name: string; layout: string } | undefined;
  try {
    const { rows } = await db().query<{ id: string; kit_id: string; kit_name: string; layout: string }>(
      `select ca.id::text as id, ca.kit_id::text as kit_id, k.name as kit_name, ca.layout
         from asset_library.core_assets ca
         join asset_library.core_kits k on k.id = ca.kit_id
        where ca.id = $1::uuid`,
      [id],
    );
    head = rows[0];
  } catch (error) {
    if (isMissingRelation(error)) return null;
    throw error;
  }
  if (!head) return null;

  const members = await db().query<{ id: string }>(
    `select asset_id::text as id from asset_library.core_kit_variants where core_asset_id = $1::uuid`,
    [id],
  );
  const memberIds = members.rows.map((row) => row.id);
  if (memberIds.length > 0) {
    await Promise.all([enforceReleaseRestrictions({ assetIds: memberIds }), enforceAssetExpiry({ assetIds: memberIds })]);
  }
  const visible = opts.includeUnapproved ? "" : `and a.status = 'approved' and a.expired_at is null`;
  const { rows } = await db().query<VersionRow>(
    `select a.id::text as id, a.filename, a.mime_type, a.cloudinary_url, a.cloudinary_public_id,
            a.file_size_bytes::float8 as file_size_bytes, a.status::text as status,
            a.expired_at::text as expired_at, a.restriction_reason,
            v.label, v.position::int as position, a.has_alpha, a.width, a.height
       from asset_library.core_kit_variants v
       join asset_library.assets a on a.id = v.asset_id
      where v.core_asset_id = $1::uuid ${visible}
      order by v.position, a.filename, a.id`,
    [id],
  );
  return {
    ...head,
    versions: rows.map((row) => ({ ...row, width: pixel(row.width), height: pixel(row.height) })),
  };
}

/** The core asset a Branding kit file belongs to (null when it is not in a kit, or before the migration). */
export async function coreAssetIdForFile(assetId: string): Promise<string | null> {
  if (!isUuid(assetId)) return null;
  try {
    const { rows } = await db().query<{ id: string | null }>(
      `select core_asset_id::text as id from asset_library.core_kit_variants where asset_id = $1::uuid`,
      [assetId],
    );
    return rows[0]?.id ?? null;
  } catch (error) {
    if (isMissingRelation(error)) return null;
    throw error;
  }
}

export type CoreAssetCover = {
  id: string;
  cloudinary_url: string;
  cloudinary_public_id: string;
  filename: string;
  mime_type: string;
  status: string;
  expired_at: string | null;
  restriction_reason: string | null;
  has_alpha: boolean | null;
  label: string;
};

/** One Branding card in Library search (S9): a core asset with at least one approved, unexpired version. */
export type CoreAssetMatch = {
  id: string;
  kit_id: string;
  kit_name: string;
  layout: string;
  /** Approved, unexpired versions (what Viewers see on its page). */
  versions: number;
  cover: CoreAssetCover | null;
};

function asCoreCover(value: unknown): CoreAssetCover | null {
  const parsed = typeof value === "string" ? (JSON.parse(value) as unknown) : value;
  if (!parsed || typeof parsed !== "object" || !("cloudinary_url" in parsed)) return null;
  const row = parsed as Omit<CoreAssetCover, "has_alpha"> & { has_alpha: unknown };
  return { ...row, has_alpha: row.has_alpha === true || row.has_alpha === "true" };
}

const VISIBLE_VERSION = `a.status = 'approved' and a.expired_at is null`;

/**
 * SQL (aliases `ca` core_assets, `k` core_kits) for: this core asset has an approved, unexpired
 * version, and every search word matches its kit name or description, its logo layout, or a
 * visible version's label, file name, or tag ("logo", "branding", and "brand" match every logo).
 * Pushes one parameter per word onto `params`.
 */
export function coreAssetMatchSql(
  tokens: readonly string[],
  params: unknown[],
  options: { facilities?: boolean } = {},
): string {
  const visible = VISIBLE_VERSION;
  const tokenConditions = tokens.map((token) => {
    params.push(token);
    const t = `$${params.length}`;
    const brandingWord =
      token.length >= BRANDING_WORD_MIN ? ` or position(${t} in '${BRANDING_WORDS.join(" ")}') > 0` : "";
    // The facility a kit is linked to in facility details (Admin → Facility details), by name.
    const facility = options.facilities
      ? `
      or exists (
        select 1 from asset_library.facility_details fd
          join asset_library.facilities f on f.id = fd.facility_id
         where fd.core_kit_id = k.id and position(${t} in lower(f.name)) > 0
      )`
      : "";
    return `(
      position(${t} in lower(k.name)) > 0${facility}
      or position(${t} in lower(coalesce(k.description, ''))) > 0
      or position(${t} in lower(ca.layout)) > 0${brandingWord}
      or exists (
        select 1 from asset_library.core_kit_variants v
          join asset_library.assets a on a.id = v.asset_id
         where v.core_asset_id = ca.id and ${visible}
           and (
             position(${t} in lower(v.label)) > 0
             or position(${t} in lower(a.filename)) > 0
             or exists (
               select 1 from asset_library.asset_descriptive_tags adt
                 join asset_library.descriptive_tags dt on dt.id = adt.descriptive_tag_id
                where adt.asset_id = a.id and position(${t} in lower(dt.name)) > 0)
           )
      )
    )`;
  });
  return [
    `exists (
      select 1 from asset_library.core_kit_variants v
        join asset_library.assets a on a.id = v.asset_id
       where v.core_asset_id = ca.id and ${visible})`,
    ...tokenConditions,
  ].join("\n      and ");
}

/**
 * Branding core assets that match every search word (see coreAssetMatchSql), best first: the
 * whole words in the kit name, then in the layout, then most downloaded lately. Only core assets
 * with an approved, unexpired version count, and the cover is the first such version, so nothing
 * here is more than a Viewer may open. Callers check the role (Branding is Viewer and up) and the
 * Branding switch. Empty before the core assets migration.
 */
export async function searchCoreAssets(
  tokens: readonly string[],
  limit: number,
): Promise<{ matches: CoreAssetMatch[]; total: number }> {
  if (tokens.length === 0) return { matches: [], total: 0 };
  const visible = VISIBLE_VERSION;
  const params: unknown[] = [];
  const match = coreAssetMatchSql(tokens, params);
  params.push(tokens.join(" "));
  const whole = `$${params.length}`;
  params.push(Math.max(1, Math.min(50, Math.floor(limit))));
  const limitParam = `$${params.length}`;
  try {
    const { rows } = await db().query<CoreAssetMatch & { total: number; cover: unknown }>(
      `select ca.id::text as id, ca.kit_id::text as kit_id, k.name as kit_name, ca.layout,
              (select count(*)::int from asset_library.core_kit_variants v
                 join asset_library.assets a on a.id = v.asset_id
                where v.core_asset_id = ca.id and ${visible}) as versions,
              (select json_build_object(
                  'id', a.id::text, 'cloudinary_url', a.cloudinary_url,
                  'cloudinary_public_id', a.cloudinary_public_id, 'filename', a.filename,
                  'mime_type', a.mime_type, 'status', a.status::text, 'expired_at', a.expired_at,
                  'restriction_reason', a.restriction_reason, 'has_alpha', to_jsonb(a)->>'has_alpha',
                  'label', v.label)
                 from asset_library.core_kit_variants v
                 join asset_library.assets a on a.id = v.asset_id
                where v.core_asset_id = ca.id and ${visible}
                order by v.position, a.filename, a.id
                limit 1) as cover,
              count(*) over ()::int as total
         from asset_library.core_assets ca
         join asset_library.core_kits k on k.id = ca.kit_id
        where ${match}
        order by (position(${whole} in lower(k.name)) > 0) desc,
                 (position(${whole} in lower(ca.layout)) > 0) desc,
                 (select count(*) from asset_library.download_events de
                    join asset_library.core_kit_variants v on v.asset_id = de.asset_id
                   where v.core_asset_id = ca.id and de.created_at > now() - interval '90 days') desc,
                 lower(k.name), ca.layout, ca.id
        limit ${limitParam}`,
      params,
    );
    return {
      matches: rows.map((row) => ({
        id: row.id,
        kit_id: row.kit_id,
        kit_name: row.kit_name,
        layout: row.layout,
        versions: Number(row.versions) || 0,
        cover: asCoreCover(row.cover),
      })),
      total: Number(rows[0]?.total) || 0,
    };
  } catch (error) {
    if (isMissingRelation(error)) return { matches: [], total: 0 };
    throw error;
  }
}

/**
 * Branding cards for Library search (decisions of Oct 25, 2026, item 4): the words must match a
 * facility (its name, or a Branding kit linked to it in facility details) or Branding (see
 * coreAssetMatchSql). Returns one facility's main layouts (lib/branding-card-rules.ts: Stacked,
 * Horizontal, Secondary Stacked, Secondary Horizontal, Digital; at most five, in that order), each
 * with a full-color picture, and `total`: every core asset that matches (any layout, any kit), for
 * the "See all" tile. Only approved, unexpired versions count, as for Viewers on the brand page.
 *
 * `facilityId` is the facility on the searcher's profile (Oct 27, 2026, item 2): its kit (linked in
 * facility details, or named "Facility · <its name>") comes first unless the words name another
 * facility; with none, the corporate logos do (pickBrandingCards).
 */
export async function searchBrandingCards(
  tokens: readonly string[],
  options: { facilityId?: string | null } = {},
): Promise<{ matches: CoreAssetMatch[]; total: number }> {
  if (tokens.length === 0) return { matches: [], total: 0 };
  const facilityId = options.facilityId && /^[0-9a-f-]{36}$/i.test(options.facilityId) ? options.facilityId : null;
  const run = async (withFacilities: boolean) => {
    const params: unknown[] = [];
    const match = coreAssetMatchSql(tokens, params, { facilities: withFacilities });
    params.push(tokens.join(" "));
    const whole = `$${params.length}`;
    params.push(facilityId);
    const own = `$${params.length}::uuid`;
    const facilityPhrase = withFacilities
      ? ` or exists (
            select 1 from asset_library.facility_details fd
              join asset_library.facilities f on f.id = fd.facility_id
             where fd.core_kit_id = k.id and position(${whole} in lower(f.name)) > 0)`
      : "";
    const ownByDetails = withFacilities
      ? ` or exists (select 1 from asset_library.facility_details fd where fd.facility_id = ${own} and fd.core_kit_id = k.id)`
      : "";
    return db().query<BrandingMatchRow & { kit_downloads: number | string }>(
      `with m as (
         select ca.id, ca.kit_id, k.name as kit_name, ca.layout,
                (position(${whole} in lower(k.name)) > 0${facilityPhrase}) as kit_phrase,
                (${own} is not null and (
                   exists (select 1 from asset_library.facilities f
                            where f.id = ${own}
                              and lower(btrim(f.name)) = lower(btrim(regexp_replace(k.name, '^\\s*facility\\s*·\\s*', '', 'i'))))${ownByDetails}
                 )) as own_facility
           from asset_library.core_assets ca
           join asset_library.core_kits k on k.id = ca.kit_id
          where ${match}
       ),
       kd as (
         select v.kit_id, count(*)::int as n
           from asset_library.download_events de
           join asset_library.core_kit_variants v on v.asset_id = de.asset_id
          where v.kit_id in (select distinct kit_id from m)
            and de.created_at > now() - interval '90 days'
          group by v.kit_id
       )
       select m.id::text as id, m.kit_id::text as kit_id, m.kit_name, m.layout, m.kit_phrase, m.own_facility,
              coalesce(kd.n, 0) as kit_downloads
         from m left join kd on kd.kit_id = m.kit_id`,
      params,
    );
  };
  let found: BrandingMatchRow[];
  try {
    let result;
    try {
      result = await run(true);
    } catch (error) {
      // Before the facility details migration: kit names, layouts, and files only.
      if (!isMissingRelation(error)) throw error;
      result = await run(false);
    }
    found = result.rows.map((row) => ({
      ...row,
      kit_downloads: Number(row.kit_downloads) || 0,
      kit_phrase: row.kit_phrase === true,
      own_facility: row.own_facility === true,
    }));
  } catch (error) {
    if (isMissingRelation(error)) return { matches: [], total: 0 };
    throw error;
  }
  const picked = pickBrandingCards(found);
  if (picked.length === 0) return { matches: [], total: found.length };

  const { rows: versions } = await db().query<CoreAssetCover & { core_asset_id: string }>(
    `select v.core_asset_id::text as core_asset_id, a.id::text as id, a.cloudinary_url, a.cloudinary_public_id,
            a.filename, a.mime_type, a.status::text as status, a.expired_at::text as expired_at,
            a.restriction_reason, (to_jsonb(a)->>'has_alpha') = 'true' as has_alpha, v.label
       from asset_library.core_kit_variants v
       join asset_library.assets a on a.id = v.asset_id
      where v.core_asset_id = any($1::uuid[]) and ${VISIBLE_VERSION}
      order by v.position, a.filename, a.id`,
    [picked.map((row) => row.id)],
  );
  const matches = picked.map((row): CoreAssetMatch => {
    const own = versions.filter((version) => version.core_asset_id === row.id);
    const cover = pickFullColorCover(own);
    return {
      id: row.id,
      kit_id: row.kit_id,
      kit_name: row.kit_name,
      layout: row.layout,
      versions: own.length,
      cover: cover
        ? {
            id: cover.id,
            cloudinary_url: cover.cloudinary_url,
            cloudinary_public_id: cover.cloudinary_public_id,
            filename: cover.filename,
            mime_type: cover.mime_type,
            status: cover.status,
            expired_at: cover.expired_at,
            restriction_reason: cover.restriction_reason,
            has_alpha: cover.has_alpha,
            label: cover.label,
          }
        : null,
    };
  });
  return { matches, total: found.length };
}

/** Kits holding at least one core asset that matches every search word. Null before the core assets migration. */
export async function coreKitIdsMatching(tokens: readonly string[]): Promise<Set<string> | null> {
  if (tokens.length === 0) return new Set();
  const params: unknown[] = [];
  const match = coreAssetMatchSql(tokens, params);
  try {
    const { rows } = await db().query<{ id: string }>(
      `select distinct ca.kit_id::text as id
         from asset_library.core_assets ca
         join asset_library.core_kits k on k.id = ca.kit_id
        where ${match}`,
      params,
    );
    return new Set(rows.map((row) => row.id));
  } catch (error) {
    if (isMissingRelation(error)) return null;
    throw error;
  }
}
