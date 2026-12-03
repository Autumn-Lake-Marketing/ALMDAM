import "server-only";
import { db } from "./db";
import { pgErrorCode } from "./pg-errors";
import type { DownloadFormat, DownloadPresetRow, PresetWrite } from "./download-presets";

type PresetQueryRow = {
  id: string;
  name: string;
  slug: string;
  format: DownloadFormat;
  max_width: number | string | null;
  max_height: number | string | null;
  quality: number | string | null;
  crop_aspect: string | null;
  sort_order: number | string;
  active: boolean;
  built_in: string | null;
  use_line: string | null;
  menu_group: string | null;
  transform: string | null;
};

function asInt(value: number | string | null): number | null {
  if (value == null) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function mapRow(row: PresetQueryRow): DownloadPresetRow {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    format: row.format,
    max_width: asInt(row.max_width),
    max_height: asInt(row.max_height),
    quality: asInt(row.quality),
    crop_aspect: row.crop_aspect,
    sort_order: asInt(row.sort_order) ?? 0,
    active: row.active,
    built_in: row.built_in === "true",
    use_line: row.use_line,
    menu_group: row.menu_group,
    transform: row.transform,
  };
}

/**
 * Extra columns are read through `to_jsonb` so a database that has not applied
 * the download-sizes migration still returns the shared list (those fields are null).
 */
const PRESET_COLUMNS = `p.id::text as id, p.name, p.slug, p.format, p.max_width, p.max_height, p.quality,
  p.crop_aspect, p.sort_order, p.active,
  to_jsonb(p)->>'built_in' as built_in,
  to_jsonb(p)->>'use_line' as use_line,
  to_jsonb(p)->>'menu_group' as menu_group,
  to_jsonb(p)->>'transform' as transform`;

export async function listDownloadPresets(): Promise<DownloadPresetRow[]> {
  const { rows } = await db().query<PresetQueryRow>(
    `select ${PRESET_COLUMNS}
       from asset_library.download_presets p
      order by p.sort_order, p.name`,
  );
  return rows.map(mapRow);
}

export async function listActiveDownloadPresets(): Promise<DownloadPresetRow[]> {
  const { rows } = await db().query<PresetQueryRow>(
    `select ${PRESET_COLUMNS}
       from asset_library.download_presets p
      where p.active
      order by p.sort_order, p.name`,
  );
  return rows.map(mapRow);
}

export async function getActivePresetBySlug(slug: string): Promise<DownloadPresetRow | null> {
  const { rows } = await db().query<PresetQueryRow>(
    `select ${PRESET_COLUMNS}
       from asset_library.download_presets p
      where p.slug = $1 and p.active`,
    [slug],
  );
  return rows[0] ? mapRow(rows[0]) : null;
}

export async function insertDownloadPreset(input: PresetWrite): Promise<void> {
  await db().query(
    `insert into asset_library.download_presets
       (name, slug, format, max_width, max_height, quality, crop_aspect, sort_order, active)
     values ($1, $2, $3, $4, $5, $6, $7,
             coalesce((select max(sort_order) + 1 from asset_library.download_presets), 0),
             $8)`,
    [
      input.name,
      input.slug,
      input.format,
      input.max_width,
      input.max_height,
      input.quality,
      input.crop_aspect,
      input.active,
    ],
  );
}

export async function updateDownloadPreset(id: string, input: PresetWrite): Promise<boolean> {
  const values = [
    id,
    input.name,
    input.slug,
    input.format,
    input.max_width,
    input.max_height,
    input.quality,
    input.crop_aspect,
    input.active,
  ];
  try {
    const { rowCount } = await db().query(
      `update asset_library.download_presets
          set name = $2,
              slug = $3,
              format = $4,
              max_width = $5,
              max_height = $6,
              quality = $7,
              crop_aspect = $8,
              active = $9,
              transform = null
        where id = $1`,
      values,
    );
    return (rowCount ?? 0) > 0;
  } catch (error) {
    if (pgErrorCode(error) !== "42703") throw error;
    const { rowCount } = await db().query(
      `update asset_library.download_presets
          set name = $2,
              slug = $3,
              format = $4,
              max_width = $5,
              max_height = $6,
              quality = $7,
              crop_aspect = $8,
              active = $9
        where id = $1`,
      values,
    );
    return (rowCount ?? 0) > 0;
  }
}

export async function setDownloadPresetActive(id: string, active: boolean): Promise<boolean> {
  const { rowCount } = await db().query(
    `update asset_library.download_presets set active = $2 where id = $1`,
    [id, active],
  );
  return (rowCount ?? 0) > 0;
}

/** Move a preset one step in sort_order and renumber so the order is unique. */
export async function moveDownloadPreset(id: string, direction: "up" | "down"): Promise<boolean> {
  const client = await db().connect();
  try {
    await client.query("begin");
    const { rows } = await client.query<{ id: string }>(
      `select id::text as id
         from asset_library.download_presets
        order by sort_order, name
         for update`,
    );
    const index = rows.findIndex((row) => row.id === id);
    const nextIndex = direction === "up" ? index - 1 : index + 1;
    if (index < 0 || nextIndex < 0 || nextIndex >= rows.length) {
      await client.query("rollback");
      return false;
    }
    const order = rows.map((row) => row.id);
    const [moved] = order.splice(index, 1);
    order.splice(nextIndex, 0, moved);
    for (let sort = 0; sort < order.length; sort += 1) {
      await client.query(`update asset_library.download_presets set sort_order = $1 where id = $2`, [
        sort,
        order[sort],
      ]);
    }
    await client.query("commit");
    return true;
  } catch (err) {
    await client.query("rollback").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** Insert a download log row. Callers catch errors so a missing table never blocks the file. */
export async function logDownloadEvent(input: {
  assetId: string;
  presetId: string | null;
  userEmail: string;
  note?: string | null;
}): Promise<void> {
  const note = input.note?.trim() || null;
  if (note) {
    try {
      await db().query(
        `insert into asset_library.download_events (asset_id, preset_id, user_email, note)
         values ($1, $2, $3, $4)`,
        [input.assetId, input.presetId, input.userEmail, note.slice(0, 80)],
      );
      return;
    } catch (error) {
      const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
      if (code !== "42703") throw error;
    }
  }
  await db().query(
    `insert into asset_library.download_events (asset_id, preset_id, user_email)
     values ($1, $2, $3)`,
    [input.assetId, input.presetId, input.userEmail],
  );
}
