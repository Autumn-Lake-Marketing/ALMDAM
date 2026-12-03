import "server-only";
import type { PoolClient } from "pg";
import { db } from "./db";
import { isUuid, type Asset, type Facility } from "./assets";
import {
  isForbiddenCover,
  pickCoverAssetId,
  type CoverCandidate,
} from "./core-cover";
import { guessVariantLabel, isSvgMime } from "./core-download";
import { parseCoreLayout, withLayoutPrefix } from "./core-layout";
import { isMissingRelation } from "./pg-errors";
import type { AppRole } from "./auth-rules";
import { hasRole } from "./auth-rules";
import { presentForClient, presentWithCover } from "./media-server";
import { mediaDelivery, mediaIdsOf } from "./media-delivery";
import type { WithMedia, WithMediaCover } from "./media";
import { enforceAssetExpiry } from "./asset-expiry";
import { enforceReleaseRestrictions } from "./photo-releases";
import {
  CORE_VARIANT_NOT_APPROVED,
  isCoreVariantEligible,
  isCoreVariantVisible,
} from "./core-variant-rules";

export type CoreCover = {
  id?: string;
  cloudinary_url: string;
  mime_type: string;
  filename: string;
  status?: string;
  expired_at?: string | null;
  restriction_reason?: string | null;
};

export type CoreKit = {
  id: string;
  name: string;
  description: string | null;
  cover_asset_id: string | null;
  tintable: boolean;
  master_svg_asset_id: string | null;
  created_at: string;
  updated_at: string;
  variant_count: number;
  cover: CoreCover | null;
};

export type CoreVariant = Asset & {
  label: string;
  position: number;
  layout?: string | null;
  has_alpha?: boolean | null;
};

export type CoreKitDetail = CoreKit & {
  variants: CoreVariant[];
};

/** What a browser receives: signed display URLs on the cover and every variant. */
export type CoreKitForClient = WithMediaCover<CoreKit>;
export type CoreKitDetailForClient = WithMediaCover<CoreKit> & { variants: WithMedia<CoreVariant>[] };

export type CoreMembership = {
  kit_id: string;
  kit_name: string;
  label: string;
};

export type CoreKitInput = {
  name: string;
  description: string | null;
  cover_asset_id: string | null;
  tintable: boolean;
  master_svg_asset_id: string | null;
  variants: { asset_id: string; label: string }[];
};

export class CoreKitError extends Error {
  constructor(
    message: string,
    readonly status = 400,
  ) {
    super(message);
    this.name = "CoreKitError";
  }
}

/** Covers come only from approved files that have not expired. A chosen cover that is not falls back. */
const CORE_COVER_ELIGIBLE = (alias: string) => `${alias}.status = 'approved' and ${alias}.expired_at is null`;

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
    where cov.id = k.cover_asset_id
      and ${CORE_COVER_ELIGIBLE("cov")}),
  (select json_build_object(
      'id', fa.id::text,
      'cloudinary_url', fa.cloudinary_url,
      'mime_type', fa.mime_type,
      'filename', fa.filename,
      'status', fa.status::text,
      'expired_at', fa.expired_at,
      'restriction_reason', fa.restriction_reason
    )
     from asset_library.core_kit_variants fv
     join asset_library.assets fa on fa.id = fv.asset_id
    where fv.kit_id = k.id
      and ${CORE_COVER_ELIGIBLE("fa")}
    order by fv.position, fv.asset_id
    limit 1)
) as cover`;

const KIT_SELECT = `select k.id, k.name, k.description,
            k.cover_asset_id::text as cover_asset_id,
            k.tintable, k.master_svg_asset_id::text as master_svg_asset_id,
            k.created_at::text as created_at, k.updated_at::text as updated_at,
            (select count(*)::int from asset_library.core_kit_variants v where v.kit_id = k.id) as variant_count,
            ${COVER_JSON}
       from asset_library.core_kits k`;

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

function asCover(value: CoreCover | string | null | undefined): CoreCover | null {
  if (value == null) return null;
  if (typeof value === "object" && "cloudinary_url" in value) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown;
      if (parsed && typeof parsed === "object" && "cloudinary_url" in parsed) {
        return parsed as CoreCover;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function mapKit(row: CoreKit): CoreKit {
  return {
    ...row,
    tintable: Boolean(row.tintable),
    variant_count: Number(row.variant_count) || 0,
    cover: asCover(row.cover),
  };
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

export function sanitizeLabel(value: unknown): string | null {
  if (value == null) return null;
  const s = String(value).trim();
  if (!s) return null;
  return s.slice(0, 64);
}

/**
 * Every kit with its file count, cover, and (for `approvedOnly`) whether it has a usable file,
 * worked out for all kits in one pass over their files (grouped by kit), not one look per kit.
 * Same rows as KIT_SELECT per kit: the count is every variant, the cover is the kit's own cover
 * when it is approved and unexpired, else its first such file by position.
 */
export async function listCoreKits(filter?: {
  q?: string;
  approvedOnly?: boolean;
}): Promise<CoreKit[]> {
  const conditions: string[] = [];
  const params: string[] = [];
  const q = filter?.q?.trim();
  if (q) {
    params.push(q);
    conditions.push(`(
      position(lower($${params.length}) in lower(k.name)) > 0
      or position(lower($${params.length}) in lower(coalesce(k.description, ''))) > 0
    )`);
  }
  if (filter?.approvedOnly) conditions.push(`coalesce(stats.has_usable, false)`);
  const where = conditions.length > 0 ? `where ${conditions.join(" and ")}` : "";
  const coverJson = (alias: string) => `json_build_object(
      'id', ${alias}.id::text,
      'cloudinary_url', ${alias}.cloudinary_url,
      'mime_type', ${alias}.mime_type,
      'filename', ${alias}.filename,
      'status', ${alias}.status::text,
      'expired_at', ${alias}.expired_at,
      'restriction_reason', ${alias}.restriction_reason
    )`;
  const { rows } = await db().query<CoreKit>(
    `with stats as (
       select v.kit_id,
              count(*)::int as variant_count,
              bool_or(coalesce(${CORE_COVER_ELIGIBLE("a")}, false)) as has_usable
         from asset_library.core_kit_variants v
         left join asset_library.assets a on a.id = v.asset_id
        group by v.kit_id
     ),
     first_usable as (
       select distinct on (fv.kit_id) fv.kit_id, ${coverJson("fa")} as cover
         from asset_library.core_kit_variants fv
         join asset_library.assets fa on fa.id = fv.asset_id
        where ${CORE_COVER_ELIGIBLE("fa")}
        order by fv.kit_id, fv.position, fv.asset_id
     )
     select k.id, k.name, k.description,
            k.cover_asset_id::text as cover_asset_id,
            k.tintable, k.master_svg_asset_id::text as master_svg_asset_id,
            k.created_at::text as created_at, k.updated_at::text as updated_at,
            coalesce(stats.variant_count, 0) as variant_count,
            coalesce(case when cov.id is not null then ${coverJson("cov")} end, first_usable.cover) as cover
       from asset_library.core_kits k
       left join stats on stats.kit_id = k.id
       left join first_usable on first_usable.kit_id = k.id
       left join asset_library.assets cov on cov.id = k.cover_asset_id and ${CORE_COVER_ELIGIBLE("cov")}
       ${where}
      order by k.updated_at desc, k.id desc`,
    params,
  );
  return rows.map(mapKit);
}

export async function listCoreKitOptions(): Promise<{ id: string; name: string }[]> {
  const { rows } = await db().query<{ id: string; name: string }>(
    `select id, name from asset_library.core_kits order by lower(name), id`,
  );
  return rows;
}

export async function getCoreKit(id: string): Promise<CoreKit | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<CoreKit>(`${KIT_SELECT} where k.id = $1`, [id]);
  return rows[0] ? mapKit(rows[0]) : null;
}

/** Case-insensitive name match for idempotent folder import. First created wins. */
export async function getCoreKitByName(name: string): Promise<CoreKit | null> {
  const n = name.trim();
  if (!n) return null;
  const { rows } = await db().query<CoreKit>(
    `${KIT_SELECT} where lower(k.name) = lower($1) order by k.created_at, k.id limit 1`,
    [n],
  );
  return rows[0] ? mapKit(rows[0]) : null;
}

function variantSelect(extra: boolean): string {
  return `select a.id, a.cloudinary_public_id, a.cloudinary_url, a.filename, a.mime_type,
            a.file_size_bytes::float8 as file_size_bytes, a.status, a.source,
            a.upload_link_id::text as upload_link_id,
            (select ul.name from asset_library.upload_links ul where ul.id = a.upload_link_id) as upload_link_name,
            a.created_at::text as created_at,
            a.expired_at::text as expired_at,
            v.label, v.position::int as position,
            ${extra ? "v.layout, a.has_alpha" : "null::text as layout, null::boolean as has_alpha"},
            ${FACILITIES_JSON},
            coalesce(
              (select array_agg(t.name order by t.name)
                 from asset_library.asset_descriptive_tags adt
                 join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
                where adt.asset_id = a.id),
              '{}'::text[]
            ) as tags
       from asset_library.core_kit_variants v
       join asset_library.assets a on a.id = v.asset_id`;
}

async function listVariants(kitId: string): Promise<CoreVariant[]> {
  let rows: CoreVariant[];
  try {
    const result = await db().query<CoreVariant>(
      `${variantSelect(true)} where v.kit_id = $1 order by v.position, v.asset_id`,
      [kitId],
    );
    rows = result.rows;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    const result = await db().query<CoreVariant>(
      `${variantSelect(false)} where v.kit_id = $1 order by v.position, v.asset_id`,
      [kitId],
    );
    rows = result.rows;
  }
  return rows.map((row) => ({ ...row, facilities: asFacilities(row.facilities), ai_tags: [] }));
}

async function insertVariant(
  client: PoolClient,
  row: { kitId: string; assetId: string; label: string; position: number | null; filename: string; kitName: string },
): Promise<void> {
  const layout = parseCoreLayout(row.filename, row.kitName, row.label);
  const label = withLayoutPrefix(layout, row.label);
  const positionSql =
    row.position == null
      ? `coalesce((select max(position) from asset_library.core_kit_variants where kit_id = $1::uuid), -1) + 1`
      : `$4::int`;
  const params =
    row.position == null
      ? [row.kitId, row.assetId, label, layout]
      : [row.kitId, row.assetId, label, row.position, layout];
  const layoutSlot = row.position == null ? "$4" : "$5";
  await client.query("savepoint variant_layout");
  try {
    await client.query(
      `insert into asset_library.core_kit_variants (kit_id, asset_id, label, position, layout)
       values ($1::uuid, $2::uuid, $3, ${positionSql}, ${layoutSlot})`,
      params,
    );
    await client.query("release savepoint variant_layout");
  } catch (error) {
    await client.query("rollback to savepoint variant_layout");
    if (!isMissingRelation(error)) throw error;
    const fallbackParams = row.position == null ? [row.kitId, row.assetId, label] : [row.kitId, row.assetId, label, row.position];
    const fallbackPosition = row.position == null ? positionSql : "$4::int";
    await client.query(
      `insert into asset_library.core_kit_variants (kit_id, asset_id, label, position)
       values ($1::uuid, $2::uuid, $3, ${fallbackPosition})`,
      fallbackParams,
    );
    await client.query("release savepoint variant_layout");
  }
}

export async function getCoreKitDetail(id: string): Promise<CoreKitDetail | null> {
  const kit = await getCoreKit(id);
  if (!kit) return null;
  const variants = await listVariants(id);
  return { ...kit, variants };
}

/** Asset ids in these kits. */
async function coreKitAssetIds(kitIds: string[]): Promise<string[]> {
  const ids = [...new Set(kitIds.filter((id) => isUuid(id)))];
  if (ids.length === 0) return [];
  const { rows } = await db().query<{ id: string }>(
    `select asset_id::text as id from asset_library.core_kit_variants where kit_id = any($1::uuid[])`,
    [ids],
  );
  return rows.map((row) => row.id);
}

/** Runs the photo-release and asset-expiry checks for every file in these kits before anything is shown or downloaded. */
export async function enforceCoreKitRestrictions(kitIds: string[]): Promise<void> {
  const assetIds = await coreKitAssetIds(kitIds);
  if (assetIds.length === 0) return;
  await Promise.all([enforceReleaseRestrictions({ assetIds }), enforceAssetExpiry({ assetIds })]);
}

/**
 * Kit detail for a signed-in role. Non-approvers get approved variants only. Variants and the
 * cover go through `presentForClient` (role mask + signed URLs). Restriction checks run first.
 */
export async function getCoreKitDetailForRole(id: string, role: AppRole): Promise<CoreKitDetailForClient | null> {
  if (!isUuid(id)) return null;
  await enforceCoreKitRestrictions([id]);
  const kit = await getCoreKitDetail(id);
  if (!kit) return null;
  const visible = kit.variants.filter((variant) => isCoreVariantVisible(role, variant));
  const media = await mediaDelivery({ assetIds: mediaIdsOf([{ cover: kit.cover }, ...visible]) });
  const variants = visible.map((variant) => presentForClient(role, variant, media));
  const masterShown = kit.master_svg_asset_id && variants.some((v) => v.id === kit.master_svg_asset_id);
  return {
    ...presentWithCover(role, kit, media),
    master_svg_asset_id: masterShown ? kit.master_svg_asset_id : null,
    variants,
  };
}

/** Kit list for a signed-in role. Non-approvers only see kits with at least one approved file. */
export async function listCoreKitsForRole(
  role: AppRole,
  filter?: { q?: string; approvedOnly?: boolean },
): Promise<CoreKitForClient[]> {
  const approvedOnly = Boolean(filter?.approvedOnly) || !hasRole(role, "approver");
  const kits = await listCoreKits({ q: filter?.q, approvedOnly });
  const media = await mediaDelivery({ assetIds: mediaIdsOf(kits.map((kit) => ({ cover: kit.cover }))) });
  return kits.map((kit) => presentWithCover(role, kit, media));
}

export async function coreMembershipsForAssets(
  assetIds: string[],
): Promise<Record<string, CoreMembership>> {
  const ids = [...new Set(assetIds.filter((id) => isUuid(id)))];
  if (ids.length === 0) return {};
  const { rows } = await db().query<CoreMembership & { asset_id: string }>(
    `select v.asset_id::text as asset_id, v.kit_id::text as kit_id, k.name as kit_name, v.label
       from asset_library.core_kit_variants v
       join asset_library.core_kits k on k.id = v.kit_id
      where v.asset_id = any($1::uuid[])`,
    [ids],
  );
  const out: Record<string, CoreMembership> = {};
  for (const row of rows) {
    out[row.asset_id] = { kit_id: row.kit_id, kit_name: row.kit_name, label: row.label };
  }
  return out;
}

export async function getAssetCoreMembership(assetId: string): Promise<CoreMembership | null> {
  const map = await coreMembershipsForAssets([assetId]);
  return map[assetId] ?? null;
}

type KitFile = { mime_type: string; filename: string };

/**
 * Loads the files for a kit. Every id must exist. Files in `check` must also pass
 * `isCoreVariantEligible` (approved, not expired, no ended photo release); ids in `fresh`
 * were uploaded in this same request and may still be pending review.
 */
async function assertAssetsExist(
  client: PoolClient,
  assetIds: string[],
  opts: { check?: Set<string>; fresh?: Set<string> } = {},
): Promise<Map<string, KitFile>> {
  const unique = [...new Set(assetIds.filter((id) => isUuid(id)))];
  if (unique.length === 0) throw new CoreKitError("Add at least one variant.");
  type Row = KitFile & {
    id: string;
    status: string;
    expired_at: string | null;
    uploaded_by: string | null;
    blocked_release: boolean;
  };
  const base = (releases: boolean) => `select a.id::text as id, a.mime_type, a.filename,
            a.status::text as status, a.expired_at::text as expired_at, a.uploaded_by,
            ${
              releases
                ? `exists (
                     select 1
                       from asset_library.asset_releases ar
                       join asset_library.photo_releases r on r.id = ar.release_id
                      where ar.asset_id = a.id
                        and ar.removed_at is null
                        and (r.revoked_at is not null or (r.expires_on is not null and r.expires_on <= $2::date))
                   )`
                : "false"
            } as blocked_release
       from asset_library.assets a
      where a.id = any($1::uuid[])`;
  const today = new Date().toISOString().slice(0, 10);
  let rows: Row[];
  await client.query("savepoint core_assets_check");
  try {
    rows = (await client.query<Row>(base(true), [unique, today])).rows;
    await client.query("release savepoint core_assets_check");
  } catch (error) {
    await client.query("rollback to savepoint core_assets_check");
    if (!isMissingRelation(error)) throw error;
    rows = (await client.query<Row>(base(false), [unique])).rows;
    await client.query("release savepoint core_assets_check");
  }
  if (rows.length !== unique.length) throw new CoreKitError("One or more assets were not found.");
  const check = opts.check ?? new Set(unique);
  for (const row of rows) {
    if (!check.has(row.id)) continue;
    if (!isCoreVariantEligible(row, { freshUpload: opts.fresh?.has(row.id) ?? false })) {
      throw new CoreKitError(CORE_VARIANT_NOT_APPROVED);
    }
  }
  return new Map(rows.map((r) => [r.id, { mime_type: r.mime_type, filename: r.filename }]));
}

async function assertNotInOtherKit(
  client: PoolClient,
  assetIds: string[],
  exceptKitId?: string,
): Promise<void> {
  const { rows } = await client.query<{ asset_id: string; kit_id: string }>(
    `select asset_id::text as asset_id, kit_id::text as kit_id
       from asset_library.core_kit_variants
      where asset_id = any($1::uuid[])
        and ($2::uuid is null or kit_id <> $2::uuid)`,
    [assetIds, exceptKitId ?? null],
  );
  if (rows.length > 0) {
    throw new CoreKitError("That file is already in a Branding kit.");
  }
}

function resolveMaster(
  variants: { asset_id: string; label: string }[],
  assets: Map<string, { mime_type: string; filename: string }>,
  masterId: string | null,
  tintable: boolean,
): { master_svg_asset_id: string | null; tintable: boolean } {
  let master = masterId && variants.some((v) => v.asset_id === masterId) ? masterId : null;
  if (master) {
    const a = assets.get(master);
    if (!a || !isSvgMime(a.mime_type, a.filename)) {
      throw new CoreKitError("Master SVG must be an SVG variant in this kit.");
    }
  } else {
    const svg = variants.find((v) => {
      const a = assets.get(v.asset_id);
      return a && isSvgMime(a.mime_type, a.filename);
    });
    if (svg && (tintable || variants.some((v) => v.label === "master_svg"))) {
      master = svg.asset_id;
    }
  }
  const canTint = Boolean(master);
  return { master_svg_asset_id: master, tintable: tintable && canTint };
}

function asCoverCandidates(
  variants: { asset_id: string; label: string }[],
  assets: Map<string, { mime_type: string; filename: string }>,
): CoverCandidate[] {
  return variants.map((v) => {
    const a = assets.get(v.asset_id);
    return {
      id: v.asset_id,
      filename: a?.filename ?? "",
      mime_type: a?.mime_type ?? "",
      label: v.label,
    };
  });
}

function resolveCoverId(
  variants: { asset_id: string; label: string }[],
  assets: Map<string, { mime_type: string; filename: string }>,
  requested: string | null,
): string {
  const candidates = asCoverCandidates(variants, assets);
  const req = requested ? candidates.find((c) => c.id === requested) : undefined;
  if (req && !isForbiddenCover(req)) return req.id;
  return pickCoverAssetId(candidates) ?? variants[0].asset_id;
}

/**
 * `freshAssetIds` are files uploaded in the same request that builds the kit (Upload's Core
 * flow and Core upload links). They may still be pending review. Any other file must be approved.
 */
export async function createCoreKit(
  input: CoreKitInput,
  opts: { freshAssetIds?: string[] } = {},
): Promise<CoreKit> {
  const variants = input.variants
    .map((v) => ({ asset_id: v.asset_id, label: sanitizeLabel(v.label) }))
    .filter((v): v is { asset_id: string; label: string } => Boolean(v.label) && isUuid(v.asset_id));
  if (variants.length === 0) throw new CoreKitError("Add at least one variant.");
  const seen = new Set<string>();
  for (const v of variants) {
    if (seen.has(v.asset_id)) throw new CoreKitError("Each file can only be one variant.");
    seen.add(v.asset_id);
  }

  const client = await db().connect();
  try {
    await client.query("begin");
    const assets = await assertAssetsExist(client, variants.map((v) => v.asset_id), {
      fresh: new Set(opts.freshAssetIds ?? []),
    });
    await assertNotInOtherKit(client, variants.map((v) => v.asset_id));
    const { master_svg_asset_id, tintable } = resolveMaster(
      variants,
      assets,
      input.master_svg_asset_id,
      input.tintable,
    );
    const cover = resolveCoverId(variants, assets, input.cover_asset_id);
    const { rows } = await client.query<{ id: string }>(
      `insert into asset_library.core_kits (name, description, cover_asset_id, tintable, master_svg_asset_id)
       values ($1, $2, $3::uuid, $4, $5::uuid)
       returning id`,
      [input.name, input.description, cover, tintable, master_svg_asset_id],
    );
    for (let i = 0; i < variants.length; i++) {
      const file = assets.get(variants[i].asset_id);
      await insertVariant(client, {
        kitId: rows[0].id,
        assetId: variants[i].asset_id,
        label: variants[i].label,
        position: i,
        filename: file?.filename ?? "",
        kitName: input.name,
      });
    }
    await client.query("commit");
    const created = await getCoreKit(rows[0].id);
    if (!created) throw new Error("Failed to load created kit.");
    return created;
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
}

export async function updateCoreKit(
  id: string,
  patch: Partial<Omit<CoreKitInput, "variants">> & {
    variants?: { asset_id: string; label: string }[];
  },
): Promise<CoreKit | null> {
  const existing = await getCoreKitDetail(id);
  if (!existing) return null;

  const name = patch.name?.trim() || existing.name;
  const description = patch.description !== undefined ? patch.description : existing.description;
  let variants = existing.variants.map((v) => ({ asset_id: v.id, label: v.label }));
  if (patch.variants) {
    variants = patch.variants
      .map((v) => ({ asset_id: v.asset_id, label: sanitizeLabel(v.label) }))
      .filter((v): v is { asset_id: string; label: string } => Boolean(v.label) && isUuid(v.asset_id));
    if (variants.length === 0) throw new CoreKitError("A kit needs at least one variant.");
  }

  const client = await db().connect();
  try {
    await client.query("begin");
    // Files already in the kit stay as they are; only files being added must be approved.
    const already = new Set(existing.variants.map((v) => v.id));
    const assets = await assertAssetsExist(client, variants.map((v) => v.asset_id), {
      check: new Set(variants.map((v) => v.asset_id).filter((assetId) => !already.has(assetId))),
    });
    if (patch.variants) {
      await assertNotInOtherKit(
        client,
        variants.map((v) => v.asset_id),
        id,
      );
      await client.query(`delete from asset_library.core_kit_variants where kit_id = $1`, [id]);
      for (let i = 0; i < variants.length; i++) {
        const file = assets.get(variants[i].asset_id);
        await insertVariant(client, {
          kitId: id,
          assetId: variants[i].asset_id,
          label: variants[i].label,
          position: i,
          filename: file?.filename ?? "",
          kitName: name,
        });
      }
    }
    const masterIn = patch.master_svg_asset_id !== undefined ? patch.master_svg_asset_id : existing.master_svg_asset_id;
    const tintIn = patch.tintable !== undefined ? patch.tintable : existing.tintable;
    const { master_svg_asset_id, tintable } = resolveMaster(variants, assets, masterIn, tintIn);
    const coverIn = patch.cover_asset_id !== undefined ? patch.cover_asset_id : existing.cover_asset_id;
    const cover = resolveCoverId(variants, assets, coverIn);
    await client.query(
      `update asset_library.core_kits
          set name = $2, description = $3, cover_asset_id = $4::uuid, tintable = $5, master_svg_asset_id = $6::uuid
        where id = $1`,
      [id, name, description, cover, tintable, master_svg_asset_id],
    );
    await client.query("commit");
  } catch (e) {
    await client.query("rollback");
    throw e;
  } finally {
    client.release();
  }
  return getCoreKit(id);
}

export async function attachVariant(
  kitId: string,
  assetId: string,
  label: string,
): Promise<void> {
  const kit = await getCoreKit(kitId);
  if (!kit) throw new CoreKitError("Unknown Branding kit.", 404);
  const clean = sanitizeLabel(label);
  if (!clean) throw new CoreKitError("Variant label is required.");
  if (!isUuid(assetId)) throw new CoreKitError("Asset is invalid.");

  const client = await db().connect();
  try {
    await client.query("begin");
    const assets = await assertAssetsExist(client, [assetId]);
    await assertNotInOtherKit(client, [assetId]);
    const a = assets.get(assetId);
    await insertVariant(client, {
      kitId,
      assetId,
      label: clean,
      position: null,
      filename: a?.filename ?? "",
      kitName: kit.name,
    });
    if (
      a &&
      isSvgMime(a.mime_type, a.filename) &&
      !kit.master_svg_asset_id &&
      (kit.tintable || clean === "master_svg")
    ) {
      await client.query(
        `update asset_library.core_kits
            set master_svg_asset_id = $2::uuid, tintable = true
          where id = $1`,
        [kitId, assetId],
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

export async function removeVariant(kitId: string, assetId: string): Promise<void> {
  if (!isUuid(kitId) || !isUuid(assetId)) return;
  const kit = await getCoreKitDetail(kitId);
  if (!kit) return;
  if (kit.variants.length <= 1) throw new CoreKitError("A kit needs at least one variant.");
  const client = await db().connect();
  try {
    await client.query("begin");
    await client.query(
      `delete from asset_library.core_kit_variants where kit_id = $1 and asset_id = $2`,
      [kitId, assetId],
    );
    const remaining = kit.variants.filter((v) => v.id !== assetId);
    const nextCover =
      pickCoverAssetId(
        remaining.map((v) => ({
          id: v.id,
          filename: v.filename,
          mime_type: v.mime_type,
          label: v.label,
        })),
      ) ?? remaining[0]?.id ?? null;
    if (kit.master_svg_asset_id === assetId) {
      const nextSvg = remaining.find((v) => isSvgMime(v.mime_type, v.filename));
      await client.query(
        `update asset_library.core_kits
            set master_svg_asset_id = $2::uuid, tintable = $3,
                cover_asset_id = case when cover_asset_id = $4::uuid then $5::uuid else cover_asset_id end
          where id = $1`,
        [kitId, nextSvg?.id ?? null, Boolean(nextSvg) && kit.tintable, assetId, nextCover],
      );
    } else if (kit.cover_asset_id === assetId) {
      await client.query(
        `update asset_library.core_kits set cover_asset_id = $2::uuid where id = $1`,
        [kitId, nextCover],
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

/**
 * Deletes a kit (admins only). Its variant rows go with it (ON DELETE CASCADE); the files stay in
 * the library as they are. Needs DELETE on core_kits (20261016120000_ai_admin_tools.sql).
 */
export async function deleteCoreKit(id: string): Promise<{ id: string; name: string; files: number } | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<{ id: string; name: string; files: number }>(
    `with gone as (
       delete from asset_library.core_kits where id = $1::uuid returning id, name
     )
     select gone.id::text as id, gone.name,
            (select count(*)::int from asset_library.core_kit_variants v where v.kit_id = gone.id) as files
       from gone`,
    [id],
  );
  return rows[0] ?? null;
}

export function parseCoreKitBody(
  body: unknown,
  partial: boolean,
): { error: string } | { input: Partial<CoreKitInput> } {
  if (!body || typeof body !== "object") return { error: "Invalid JSON" };
  const b = body as Record<string, unknown>;
  const input: Partial<CoreKitInput> = {};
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
  if (b.tintable !== undefined || !partial) input.tintable = asBool(b.tintable, false);
  if (b.master_svg_asset_id !== undefined || !partial) {
    const raw = asOptionalString(b.master_svg_asset_id);
    if (!raw) input.master_svg_asset_id = null;
    else if (!isUuid(raw)) return { error: "Master SVG is invalid." };
    else input.master_svg_asset_id = raw;
  }
  if (b.variants !== undefined || !partial) {
    if (!Array.isArray(b.variants)) return { error: "Variants must be an array." };
    const variants: { asset_id: string; label: string }[] = [];
    for (const raw of b.variants) {
      if (!raw || typeof raw !== "object") continue;
      const row = raw as Record<string, unknown>;
      const asset_id = asOptionalString(row.asset_id) ?? asOptionalString(row.id);
      const label = sanitizeLabel(row.label);
      if (!asset_id || !isUuid(asset_id) || !label) continue;
      variants.push({ asset_id, label });
    }
    if (!partial && variants.length === 0) return { error: "Add at least one variant." };
    input.variants = variants;
  }
  return { input };
}

export function completeCoreKitInput(p: Partial<CoreKitInput>): CoreKitInput {
  return {
    name: p.name ?? "",
    description: p.description ?? null,
    cover_asset_id: p.cover_asset_id ?? null,
    tintable: p.tintable ?? false,
    master_svg_asset_id: p.master_svg_asset_id ?? null,
    variants: p.variants ?? [],
  };
}

export function kitFromUploadBatch(input: {
  name: string;
  description?: string | null;
  assets: { id: string; filename: string; mime_type: string; label?: string }[];
  master_svg_asset_id?: string | null;
  tintable?: boolean;
}): CoreKitInput {
  const variants = input.assets.map((a) => ({
    asset_id: a.id,
    label: sanitizeLabel(a.label) ?? guessVariantLabel(a.filename),
  }));
  const svgIds = input.assets
    .filter((a) => isSvgMime(a.mime_type, a.filename))
    .map((a) => a.id);
  let master = input.master_svg_asset_id && svgIds.includes(input.master_svg_asset_id)
    ? input.master_svg_asset_id
    : null;
  if (!master) {
    master =
      variants.find((v) => v.label === "master_svg" && svgIds.includes(v.asset_id))?.asset_id ??
      svgIds[0] ??
      null;
  }
  const tintable = input.tintable ?? Boolean(master);
  const cover_asset_id = pickCoverAssetId(
    input.assets.map((a) => ({
      id: a.id,
      filename: a.filename,
      mime_type: a.mime_type,
      label: sanitizeLabel(a.label) ?? guessVariantLabel(a.filename),
    })),
  );
  return {
    name: input.name,
    description: input.description ?? null,
    cover_asset_id,
    tintable: tintable && Boolean(master),
    master_svg_asset_id: master,
    variants,
  };
}

export type CoreBrandKit = {
  id: string;
  name: string;
  description: string | null;
  tintable: boolean;
  master_svg_asset_id: string | null;
  variants: {
    id: string;
    filename: string;
    mime_type: string;
    cloudinary_url: string;
    status: string;
    expired_at: string | null;
    restriction_reason: string | null;
    label: string;
    position: number;
    layout: string | null;
    has_alpha: boolean | null;
    width: number | null;
    height: number | null;
  }[];
};

type BrandFileRow = {
  kit_id: string;
  kit_name: string;
  description: string | null;
  tintable: boolean;
  master_svg_asset_id: string | null;
  asset_id: string;
  filename: string;
  mime_type: string;
  cloudinary_url: string;
  status: string;
  expired_at: string | null;
  restriction_reason: string | null;
  label: string;
  position: number;
  layout: string | null;
  has_alpha: boolean | null;
  width: number | string | null;
  height: number | string | null;
};

function asPixel(value: number | string | null | undefined): number | null {
  if (value == null || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function brandFileSql(extra: boolean): string {
  return `select k.id::text as kit_id, k.name as kit_name, k.description,
            k.tintable, k.master_svg_asset_id::text as master_svg_asset_id,
            a.id::text as asset_id, a.filename, a.mime_type, a.cloudinary_url,
            a.status::text as status, a.expired_at::text as expired_at, a.restriction_reason,
            v.label, v.position::int as position,
            ${
              extra
                ? "v.layout, a.has_alpha, a.width::int as width, a.height::int as height"
                : "null::text as layout, null::boolean as has_alpha, null::int as width, null::int as height"
            }
       from asset_library.core_kits k
       join asset_library.core_kit_variants v on v.kit_id = k.id
       join asset_library.assets a on a.id = v.asset_id`;
}

function kitsFromBrandRows(rows: BrandFileRow[]): CoreBrandKit[] {
  const kits = new Map<string, CoreBrandKit>();
  for (const row of rows) {
    let kit = kits.get(row.kit_id);
    if (!kit) {
      kit = {
        id: row.kit_id,
        name: row.kit_name,
        description: row.description,
        tintable: Boolean(row.tintable),
        master_svg_asset_id: row.master_svg_asset_id,
        variants: [],
      };
      kits.set(row.kit_id, kit);
    }
    kit.variants.push({
      id: row.asset_id,
      filename: row.filename,
      mime_type: row.mime_type,
      cloudinary_url: row.cloudinary_url,
      status: row.status,
      expired_at: row.expired_at,
      restriction_reason: row.restriction_reason,
      label: row.label,
      position: row.position,
      layout: row.layout,
      has_alpha: row.has_alpha,
      width: asPixel(row.width),
      height: asPixel(row.height),
    });
  }
  return [...kits.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

/**
 * Corporate is every Corporate kit. Any other slug is one kit id. Without `includeUnapproved`
 * (approvers only) the brand page lists approved, unexpired files only.
 */
export async function getCoreBrand(
  slug: string,
  opts: { includeUnapproved?: boolean } = {},
): Promise<CoreBrandKit[] | null> {
  const corporate = slug === "corporate";
  if (!corporate && !isUuid(slug)) return null;
  const kitWhere = corporate ? `btrim(k.name) ~* '^corporate[[:space:]]*·'` : `k.id = $1::uuid`;
  const where = opts.includeUnapproved
    ? `where ${kitWhere}`
    : `where ${kitWhere} and a.status = 'approved' and a.expired_at is null`;
  const params = corporate ? [] : [slug];
  const members = await db().query<{ id: string }>(
    `select v.asset_id::text as id
       from asset_library.core_kits k
       join asset_library.core_kit_variants v on v.kit_id = k.id
      where ${kitWhere}`,
    params,
  );
  const memberIds = members.rows.map((row) => row.id);
  if (memberIds.length > 0) {
    await Promise.all([
      enforceReleaseRestrictions({ assetIds: memberIds }),
      enforceAssetExpiry({ assetIds: memberIds }),
    ]);
  }
  let rows: BrandFileRow[];
  try {
    const result = await db().query<BrandFileRow>(
      `${brandFileSql(true)} ${where} order by k.name, v.position, v.asset_id`,
      params,
    );
    rows = result.rows;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    const result = await db().query<BrandFileRow>(
      `${brandFileSql(false)} ${where} order by k.name, v.position, v.asset_id`,
      params,
    );
    rows = result.rows;
  }
  if (!corporate && rows.length === 0) {
    const kit = await getCoreKit(slug);
    if (!kit) return null;
    return [
      {
        id: kit.id,
        name: kit.name,
        description: kit.description,
        tintable: kit.tintable,
        master_svg_asset_id: kit.master_svg_asset_id,
        variants: [],
      },
    ];
  }
  if (rows.length === 0) return corporate ? [] : null;
  return kitsFromBrandRows(rows);
}
