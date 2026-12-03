import "server-only";

import type { PoolClient } from "pg";
import { buildAuditSummary, logAudit } from "./audit";
import { db } from "./db";
import { isMissingRelation, pgErrorCode } from "./pg-errors";
import {
  REGION_NAME_TAKEN,
  REGIONS_UNAVAILABLE_MESSAGE,
  normalizeRegionName,
  parseRegionIds,
  regionNameError,
  sortRegions,
  type Region,
} from "./region-rules";

/**
 * Regions: the admin-kept list (Settings → Library → Regions) and the regions on upload links and
 * files. Every read answers "none" and every write refuses with "apply the migration" until
 * 20261124120000_regions.sql adds the tables, so the app works before it. Only admins change the
 * list (the Settings actions call requireRole("admin") before these functions).
 */

export class RegionsUnavailableError extends Error {
  constructor() {
    super(REGIONS_UNAVAILABLE_MESSAGE);
    this.name = "RegionsUnavailableError";
  }
}

export type RegionActor = { id: string; email: string };
export type RegionResult = { ok: true; message: string; region?: Region } | { ok: false; error: string };

/** The list, A to Z. `ready` is false before the migration. */
export async function listRegionsState(): Promise<{ ready: boolean; regions: Region[] }> {
  try {
    const { rows } = await db().query<Region>(`select id::text as id, name from asset_library.regions`);
    return { ready: true, regions: sortRegions(rows) };
  } catch (error) {
    if (isMissingRelation(error)) return { ready: false, regions: [] };
    throw error;
  }
}

export async function listRegions(): Promise<Region[]> {
  return (await listRegionsState()).regions;
}

function audit(actor: RegionActor, action: string, id: string, detail: string, before?: unknown, after?: unknown) {
  logAudit({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action,
    entityType: "setting",
    entityId: id,
    summary: buildAuditSummary({ action, actorEmail: actor.email, detail }),
    ...(before !== undefined ? { before } : {}),
    ...(after !== undefined ? { after } : {}),
  });
}

function failure(error: unknown): RegionResult {
  if (isMissingRelation(error)) return { ok: false, error: REGIONS_UNAVAILABLE_MESSAGE };
  if (pgErrorCode(error) === "23505") return { ok: false, error: REGION_NAME_TAKEN };
  throw error;
}

export async function createRegion(input: { name: unknown; actor: RegionActor }): Promise<RegionResult> {
  const invalid = regionNameError(input.name);
  if (invalid) return { ok: false, error: invalid };
  const name = normalizeRegionName(input.name)!;
  try {
    const { rows } = await db().query<Region>(
      `insert into asset_library.regions (name, created_by_email) values ($1, $2)
       on conflict ((lower(name))) do nothing
       returning id::text as id, name`,
      [name, input.actor.email],
    );
    if (!rows[0]) return { ok: false, error: REGION_NAME_TAKEN };
    audit(input.actor, "region.add", rows[0].id, name, undefined, { name });
    return { ok: true, message: "Region added", region: rows[0] };
  } catch (error) {
    return failure(error);
  }
}

export async function renameRegion(input: { id: unknown; name: unknown; actor: RegionActor }): Promise<RegionResult> {
  const [id] = parseRegionIds([input.id]);
  if (!id) return { ok: false, error: "That region was not found." };
  const invalid = regionNameError(input.name);
  if (invalid) return { ok: false, error: invalid };
  const name = normalizeRegionName(input.name)!;
  try {
    const { rows } = await db().query<{ id: string; name: string; before: string }>(
      `update asset_library.regions r set name = $2
         from (select id, name as before from asset_library.regions where id = $1) old
        where r.id = old.id
        returning r.id::text as id, r.name, old.before`,
      [id, name],
    );
    const row = rows[0];
    if (!row) return { ok: false, error: "That region was not found." };
    if (row.before !== name) audit(input.actor, "region.rename", id, `${row.before} → ${name}`, { name: row.before }, { name });
    return { ok: true, message: "Region renamed", region: { id: row.id, name: row.name } };
  } catch (error) {
    return failure(error);
  }
}

/** Removes the region. Links and files lose it (ON DELETE CASCADE); the files stay. */
export async function removeRegion(input: { id: unknown; actor: RegionActor }): Promise<RegionResult> {
  const [id] = parseRegionIds([input.id]);
  if (!id) return { ok: false, error: "That region was not found." };
  try {
    const { rows } = await db().query<Region>(
      `delete from asset_library.regions where id = $1 returning id::text as id, name`,
      [id],
    );
    if (rows[0]) audit(input.actor, "region.remove", id, rows[0].name, { name: rows[0].name });
    return { ok: true, message: "Removed" };
  } catch (error) {
    return failure(error);
  }
}

/** Regions on each upload link, A to Z. Empty for every link before the migration. */
export async function regionsForLinks(linkIds: readonly string[]): Promise<Map<string, Region[]>> {
  const out = new Map<string, Region[]>();
  const ids = [...new Set(linkIds)];
  if (ids.length === 0) return out;
  try {
    const { rows } = await db().query<Region & { link_id: string }>(
      `select ulr.upload_link_id::text as link_id, r.id::text as id, r.name
         from asset_library.upload_link_regions ulr
         join asset_library.regions r on r.id = ulr.region_id
        where ulr.upload_link_id = any($1::uuid[])`,
      [ids],
    );
    for (const row of rows) {
      const list = out.get(row.link_id) ?? [];
      list.push({ id: row.id, name: row.name });
      out.set(row.link_id, list);
    }
    for (const [key, list] of out) out.set(key, sortRegions(list));
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  return out;
}

/**
 * Sets a link's regions inside the caller's transaction (only regions that exist are kept).
 * Before the migration an empty list is a no-op and a non-empty one refuses
 * (RegionsUnavailableError), so nothing is silently dropped.
 */
export async function replaceLinkRegions(client: PoolClient, linkId: string, regionIds: readonly string[]): Promise<void> {
  const ids = parseRegionIds(regionIds);
  await client.query("savepoint link_regions");
  try {
    await client.query(`delete from asset_library.upload_link_regions where upload_link_id = $1`, [linkId]);
    if (ids.length > 0) {
      await client.query(
        `insert into asset_library.upload_link_regions (upload_link_id, region_id)
         select $1::uuid, r.id from asset_library.regions r where r.id = any($2::uuid[])
         on conflict do nothing`,
        [linkId, ids],
      );
    }
    await client.query("release savepoint link_regions");
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    await client.query("rollback to savepoint link_regions");
    if (ids.length > 0) throw new RegionsUnavailableError();
  }
}

/**
 * Gives a new file its regions inside the upload's transaction (unknown ids are ignored). Before
 * the migration there are no regions to give, so this is skipped and the upload still saves.
 */
export async function attachAssetRegions(client: PoolClient, assetId: string, regionIds: readonly string[]): Promise<void> {
  const ids = parseRegionIds(regionIds);
  if (ids.length === 0) return;
  await client.query("savepoint asset_regions");
  try {
    await client.query(
      `insert into asset_library.asset_regions (asset_id, region_id)
       select $1::uuid, r.id from asset_library.regions r where r.id = any($2::uuid[])
       on conflict do nothing`,
      [assetId, ids],
    );
    await client.query("release savepoint asset_regions");
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    await client.query("rollback to savepoint asset_regions");
  }
}

/** A file's regions, A to Z. Empty before the migration. */
export async function regionsForAsset(assetId: string): Promise<Region[]> {
  const [id] = parseRegionIds([assetId]);
  if (!id) return [];
  try {
    const { rows } = await db().query<Region>(
      `select r.id::text as id, r.name
         from asset_library.asset_regions ar
         join asset_library.regions r on r.id = ar.region_id
        where ar.asset_id = $1`,
      [id],
    );
    return sortRegions(rows);
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}
