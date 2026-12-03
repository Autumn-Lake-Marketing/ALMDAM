import "server-only";

import { db } from "./db";
import { isDownloadFormat, type DownloadFormat } from "./download-presets";
import type { PersonalSizeOption } from "./download-sizes";
import { pgErrorCode } from "./pg-errors";

export const PERSONAL_SIZE_CAP = 20;

type SizeRow = {
  id: string;
  name: string;
  format: string;
  max_width: number | string | null;
  max_height: number | string | null;
  crop_aspect: string | null;
  transform: string;
  fit?: string | null;
};

function asInt(value: number | string | null): number | null {
  if (value == null) return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function mapRow(row: SizeRow): PersonalSizeOption & { transform: string } {
  const format: DownloadFormat = isDownloadFormat(row.format) ? row.format : "jpg";
  const fit = row.fit === "fill" ? "fill" : "limit";
  return {
    id: row.id,
    name: row.name,
    format,
    max_width: asInt(row.max_width),
    max_height: asInt(row.max_height),
    crop_aspect: row.crop_aspect,
    transform: row.transform,
    fit,
  };
}

const SIZE_COLUMNS = "id::text as id, name, format, max_width, max_height, crop_aspect, transform";

function missingTable(error: unknown): boolean {
  return pgErrorCode(error) === "42P01";
}

function missingColumn(error: unknown): boolean {
  return pgErrorCode(error) === "42703";
}

export async function listPersonalDownloadSizes(email: string): Promise<PersonalSizeOption[]> {
  try {
    const { rows } = await db().query<SizeRow>(
      `select ${SIZE_COLUMNS}, fit
         from asset_library.user_download_sizes
        where lower(user_email) = lower($1)
        order by created_at, name`,
      [email],
    );
    return rows.map(mapRow);
  } catch (error) {
    if (missingColumn(error)) {
      const { rows } = await db().query<SizeRow>(
        `select ${SIZE_COLUMNS}
           from asset_library.user_download_sizes
          where lower(user_email) = lower($1)
          order by created_at, name`,
        [email],
      );
      return rows.map(mapRow);
    }
    if (missingTable(error)) return [];
    throw error;
  }
}

export async function getPersonalDownloadSize(
  id: string,
  email: string,
): Promise<(PersonalSizeOption & { transform: string }) | null> {
  try {
    const { rows } = await db().query<SizeRow>(
      `select ${SIZE_COLUMNS}, fit
         from asset_library.user_download_sizes
        where id = $1::uuid and lower(user_email) = lower($2)`,
      [id, email],
    );
    return rows[0] ? mapRow(rows[0]) : null;
  } catch (error) {
    if (missingColumn(error)) {
      const { rows } = await db().query<SizeRow>(
        `select ${SIZE_COLUMNS}
           from asset_library.user_download_sizes
          where id = $1::uuid and lower(user_email) = lower($2)`,
        [id, email],
      );
      return rows[0] ? mapRow(rows[0]) : null;
    }
    if (missingTable(error)) return null;
    throw error;
  }
}

export async function insertPersonalDownloadSize(input: {
  email: string;
  name: string;
  format: DownloadFormat;
  maxWidth: number | null;
  maxHeight: number | null;
  cropAspect: string | null;
  transform: string;
  fit?: "fill" | "limit";
}): Promise<{ ok: true; size: PersonalSizeOption } | { ok: false; error: string; status: number }> {
  try {
    const { rows: counts } = await db().query<{ n: string }>(
      `select count(*)::text as n from asset_library.user_download_sizes where lower(user_email) = lower($1)`,
      [input.email],
    );
    if (Number(counts[0]?.n ?? 0) >= PERSONAL_SIZE_CAP) {
      return { ok: false, status: 400, error: `You can save up to ${PERSONAL_SIZE_CAP} sizes. Remove one first.` };
    }
    const fit = input.fit === "fill" ? "fill" : "limit";
    let rows: SizeRow[];
    try {
      const inserted = await db().query<SizeRow>(
        `insert into asset_library.user_download_sizes
           (user_email, name, format, max_width, max_height, crop_aspect, transform, fit)
         values (lower($1), $2, $3, $4, $5, $6, $7, $8)
         returning ${SIZE_COLUMNS}, fit`,
        [input.email, input.name, input.format, input.maxWidth, input.maxHeight, input.cropAspect, input.transform, fit],
      );
      rows = inserted.rows;
    } catch (error) {
      if (!missingColumn(error)) throw error;
      const inserted = await db().query<SizeRow>(
        `insert into asset_library.user_download_sizes
           (user_email, name, format, max_width, max_height, crop_aspect, transform)
         values (lower($1), $2, $3, $4, $5, $6, $7)
         returning ${SIZE_COLUMNS}`,
        [input.email, input.name, input.format, input.maxWidth, input.maxHeight, input.cropAspect, input.transform],
      );
      rows = inserted.rows;
    }
    const size = mapRow(rows[0]);
    return { ok: true, size };
  } catch (error) {
    if (missingTable(error)) {
      return { ok: false, status: 503, error: "Custom sizes are not available yet." };
    }
    throw error;
  }
}

export async function deletePersonalDownloadSize(id: string, email: string): Promise<boolean> {
  try {
    const { rowCount } = await db().query(
      `delete from asset_library.user_download_sizes where id = $1::uuid and lower(user_email) = lower($2)`,
      [id, email],
    );
    return (rowCount ?? 0) > 0;
  } catch (error) {
    if (missingTable(error)) return false;
    throw error;
  }
}
