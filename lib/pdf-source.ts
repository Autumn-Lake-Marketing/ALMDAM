import "server-only";
import { db } from "./db";
import { isMissingRelation, pgErrorCode } from "./pg-errors";
import { PDF_READ_MAX_BYTES, PDF_TEXT_MAX_CHARS, PDF_TEXT_MAX_PAGES, pdfTextForReading } from "./pdf-pages-rules";
import { readObjectBytes } from "./r2";
import { isR2Key, originalStorageOf } from "./r2-plan";

/**
 * A PDF's current original, read on the server to count its pages and read its text (Oct 27, 2026,
 * item 10). The R2 original when there is one, else Cloudinary's stored copy (a signed fetch).
 * Older originals kept only in Supabase Storage are not read: those PDFs show page 1 only and keep
 * the picture-only reading. Bytes, keys, and URLs never leave this module.
 */

type PdfRow = {
  version_id: string | null;
  cloudinary_url: string | null;
  cloudinary_public_id: string | null;
  content_sha256: string | null;
  v: Record<string, unknown> | null;
};

async function loadPdfRow(assetId: string): Promise<PdfRow | null> {
  try {
    const { rows } = await db().query<PdfRow>(
      `select v.id::text as version_id,
              coalesce(v.cloudinary_url, a.cloudinary_url) as cloudinary_url,
              coalesce(v.cloudinary_public_id, a.cloudinary_public_id) as cloudinary_public_id,
              coalesce(v.content_sha256, a.content_sha256) as content_sha256,
              to_jsonb(v) as v
         from asset_library.assets a
         left join asset_library.asset_versions v on v.id = a.current_version_id
        where a.id = $1::uuid and a.purged_at is null`,
      [assetId],
    );
    return rows[0] ?? null;
  } catch (error) {
    if (pgErrorCode(error) === "22P02" || isMissingRelation(error)) return null;
    throw error;
  }
}

/** The current original's bytes and a key for caching what is read from them, or null. */
export async function readPdfOriginal(
  assetId: string,
  options: { strict?: boolean } = {},
): Promise<{ bytes: Buffer; cacheKey: string } | null> {
  const row = await loadPdfRow(assetId);
  if (!row) return null;
  const v = row.v ?? {};
  const path = typeof v.original_storage_path === "string" ? v.original_storage_path : null;
  const storage = originalStorageOf(v.original_storage ?? null, path);
  const bytesOf = typeof v.original_bytes === "number" ? v.original_bytes : Number(v.original_bytes);
  if (Number.isFinite(bytesOf) && bytesOf > PDF_READ_MAX_BYTES) return null;
  const cacheKey = `${row.version_id ?? assetId}:${row.content_sha256 ?? ""}`;
  try {
    if (storage === "r2" && path && isR2Key(path)) {
      return { bytes: await readObjectBytes(path, PDF_READ_MAX_BYTES), cacheKey };
    }
    // Only R2 originals are read (Cloudinary removal, Nov 2026): every live PDF has one.
  } catch (error) {
    // Too big, gone, or storage unreachable: the caller falls back to page 1 / pictures only.
    // `strict` (the warm-up) wants to know, so it can try again instead of skipping pages.
    if (options.strict) throw error;
    return null;
  }
  return null;
}

/** Page counts by version and content (a new version is a new key). Per instance. */
const pageCounts = new Map<string, number>();
const PAGE_COUNT_CACHE_MAX = 500;

/**
 * How many pages the current version of this PDF has; null when it cannot be read. With `strict`
 * a failed read of the original throws instead (the warm-up retries it).
 */
export async function pdfPageCountFor(assetId: string, options: { strict?: boolean } = {}): Promise<number | null> {
  // A count already known for this version and content needs no read of the PDF.
  const row = await loadPdfRow(assetId);
  if (!row) return null;
  const known = pageCounts.get(`${row.version_id ?? assetId}:${row.content_sha256 ?? ""}`);
  if (known != null) return known;
  const original = await readPdfOriginal(assetId, options);
  if (!original) return null;
  const hit = pageCounts.get(original.cacheKey);
  if (hit != null) return hit;
  const { pdfPageCount } = await import("./pdf-preview");
  const count = await pdfPageCount(original.bytes);
  if (count == null) return null;
  if (pageCounts.size >= PAGE_COUNT_CACHE_MAX) pageCounts.delete(pageCounts.keys().next().value as string);
  pageCounts.set(original.cacheKey, count);
  return count;
}

/**
 * The whole document's text for the AI reading (lib/pdf-pages-rules.ts pdfTextForReading), with
 * the page count. `text` is empty when the PDF has no text layer (a scan); the page count still
 * decides which page pictures the reading asks for (Oct 29, 2026, item 3). Null when the PDF cannot
 * be read.
 */
export async function pdfTextForAnalysis(assetId: string): Promise<{ text: string; pageCount: number } | null> {
  const original = await readPdfOriginal(assetId);
  if (!original) return null;
  const { pdfPagesText } = await import("./pdf-preview");
  const read = await pdfPagesText(original.bytes, { maxPages: PDF_TEXT_MAX_PAGES, maxChars: PDF_TEXT_MAX_CHARS * 2 });
  if (!read) return null;
  if (pageCounts.size < PAGE_COUNT_CACHE_MAX) pageCounts.set(original.cacheKey, read.pageCount);
  const reading = pdfTextForReading(read.pages, read.pageCount);
  return { text: reading.text, pageCount: read.pageCount };
}
