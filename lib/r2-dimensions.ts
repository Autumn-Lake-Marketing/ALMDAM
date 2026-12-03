import "server-only";
import { db } from "./db";
import { DERIVED_SOURCE_MAX_BYTES, engineMime } from "./image-ops";
import { probeOriginal } from "./original-intake";
import { pgErrorCode } from "./pg-errors";
import { getObjectStream, r2Configured, readObjectBytes } from "./r2";
import { isR2Key, originalStorageOf } from "./r2-plan";

/**
 * Pixel size of files whose original is in R2, read with Sharp (PDFs: PDFium) instead of
 * Cloudinary's Admin API. Used for files kept only in R2 and whenever the image engine is on.
 * The first megabyte is enough for the size of most photos; smaller files are read whole so
 * transparency can be checked too.
 */

export type R2ImageSize = { width: number; height: number; hasAlpha: boolean | null };

const HEAD_BYTES = 1024 * 1024;
const WHOLE_MAX_BYTES = 32 * 1024 * 1024;

type Row = { id: string; mime_type: string; original_storage: string | null; original_storage_path: string | null; original_bytes: string | null };

async function sizeOf(row: Row): Promise<R2ImageSize | null> {
  const key = row.original_storage_path;
  if (originalStorageOf(row.original_storage, key) !== "r2" || !isR2Key(key)) return null;
  if (!engineMime(row.mime_type) || row.mime_type.toLowerCase().startsWith("video/")) return null;
  const bytes = row.original_bytes == null ? null : Number(row.original_bytes);
  if (bytes != null && bytes > DERIVED_SOURCE_MAX_BYTES) return null;
  if (bytes != null && bytes <= WHOLE_MAX_BYTES) {
    return probeOriginal(await readObjectBytes(key, WHOLE_MAX_BYTES), row.mime_type);
  }
  const { body } = await getObjectStream(key, [0, HEAD_BYTES - 1]);
  const head = Buffer.from(await new Response(body).arrayBuffer());
  return probeOriginal(head, row.mime_type, { complete: false });
}

/** Sizes for the given asset ids that have an R2 original. Missing ids could not be read. */
export async function lookupR2ImageSizes(ids: readonly string[]): Promise<Map<string, R2ImageSize>> {
  const out = new Map<string, R2ImageSize>();
  if (ids.length === 0 || !r2Configured()) return out;
  let rows: Row[];
  try {
    ({ rows } = await db().query<Row>(
      `select a.id::text as id, a.mime_type,
              (to_jsonb(a)->>'original_storage') as original_storage,
              (to_jsonb(a)->>'original_storage_path') as original_storage_path,
              (to_jsonb(a)->>'original_bytes') as original_bytes
         from asset_library.assets a
        where a.id = any($1::uuid[])`,
      [[...ids]],
    ));
  } catch (error) {
    if (pgErrorCode(error) === "42703" || pgErrorCode(error) === "22P02") return out;
    throw error;
  }
  for (const row of rows) {
    try {
      const size = await sizeOf(row);
      if (size) out.set(row.id, size);
    } catch {
      console.error("[asset-dimensions]", row.id, "could not read the R2 original");
    }
  }
  return out;
}
