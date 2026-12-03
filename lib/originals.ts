import "server-only";
import { createHash } from "node:crypto";
import { asSha256Hex, sha256Matches } from "./content-sha256";
import { db } from "./db";
import { SERVER_HASH_MAX_BYTES, formatBytesShort } from "./originals-config";
import { pgErrorCode } from "./pg-errors";
import { deleteObject, getObjectStream, headObject, presignGet, r2Configured } from "./r2";
import { originalStorageOf, type OriginalStorage } from "./r2-plan";
import { signedOriginalDownloadUrl, signedOriginalReadUrl } from "./original-storage";

/**
 * Originals that live outside Cloudinary. Every read branches on `original_storage`:
 * `r2` → short-lived presigned R2 URL, `supabase` → 60-second signed Storage URL (rows from
 * before R2). Keys never leave the server; callers run every access check first.
 */

export type OriginalRef = { storage: OriginalStorage; key: string; bytes: number | null };

/** Row columns → ref, or null when Cloudinary holds the original. */
export function originalRefFromRow(row: {
  original_storage?: string | null;
  original_storage_path?: string | null;
  original_bytes?: string | number | null;
}): OriginalRef | null {
  const storage = originalStorageOf(row.original_storage ?? null, row.original_storage_path ?? null);
  if (!storage || !row.original_storage_path) return null;
  const bytes = row.original_bytes == null ? null : Number(row.original_bytes);
  return { storage, key: row.original_storage_path, bytes: Number.isFinite(bytes) ? bytes : null };
}

/** Download link that saves under `filename`. */
export async function originalDownloadUrl(ref: OriginalRef, filename: string): Promise<string> {
  if (ref.storage === "r2") return presignGet(ref.key, filename);
  return signedOriginalDownloadUrl(ref.key, filename);
}

/** Read link for server-side fetches (ZIPs). */
export async function originalReadUrl(ref: OriginalRef): Promise<string> {
  if (ref.storage === "r2") return presignGet(ref.key, null);
  return signedOriginalReadUrl(ref.key);
}

/** Stored originals among `ids` (server-side ZIPs). */
export async function originalRefsFor(ids: readonly string[]): Promise<Map<string, OriginalRef>> {
  if (ids.length === 0) return new Map();
  try {
    const { rows } = await db().query<{
      id: string;
      original_storage: string | null;
      original_storage_path: string | null;
      original_bytes: string | null;
    }>(
      `select id::text as id,
              (to_jsonb(a)->>'original_storage') as original_storage,
              (to_jsonb(a)->>'original_storage_path') as original_storage_path,
              (to_jsonb(a)->>'original_bytes') as original_bytes
         from asset_library.assets a
        where id = any($1::uuid[])
          and (to_jsonb(a)->>'original_storage_path') is not null`,
      [ids],
    );
    const out = new Map<string, OriginalRef>();
    for (const row of rows) {
      const ref = originalRefFromRow(row);
      if (ref) out.set(row.id, ref);
    }
    return out;
  } catch (error) {
    if (pgErrorCode(error) === "42703") return new Map();
    throw error;
  }
}

let columnReady: { value: boolean; checkedAt: number } | null = null;

/** Whether `assets.original_storage` exists (the R2 migration is applied). */
async function originalStorageColumnReady(): Promise<boolean> {
  if (columnReady?.value) return true;
  if (columnReady && Date.now() - columnReady.checkedAt < 60_000) return columnReady.value;
  try {
    const { rows } = await db().query<{ ok: boolean }>(
      `select exists (
         select 1 from information_schema.columns
          where table_schema = 'asset_library' and table_name = 'asset_versions'
            and column_name = 'original_storage'
       ) as ok`,
    );
    columnReady = { value: Boolean(rows[0]?.ok), checkedAt: Date.now() };
  } catch {
    columnReady = { value: false, checkedAt: Date.now() };
  }
  return columnReady.value;
}

/**
 * Every new original goes to R2 when R2 is configured and the migration is in. The old
 * `r2_originals` switch is retired (Cloudinary removal, Nov 2026): R2 is the only place a new
 * file can go, so turning it off no longer sends uploads anywhere else. Without R2, uploads are
 * refused with a plain message.
 */
export async function r2OriginalsActive(): Promise<boolean> {
  if (!r2Configured()) return false;
  return originalStorageColumnReady();
}

const HEAD_BYTES = 1024 * 1024;
const CONFIRM_FAILED = "The upload could not be confirmed. Try again.";

export type VerifiedR2Original = {
  hash: string;
  sizeBytes: number;
  head: ArrayBuffer;
  /** False when the file was too big to read back and the browser's hash was recorded. */
  hashVerified: boolean;
  /** The whole file, when it was read back and is at most `keepBytesUpTo`. */
  bytes?: Buffer;
};

/**
 * Confirms an R2 original before it is recorded: the object exists, its size matches what the
 * browser declared and fits the cap. Up to SERVER_HASH_MAX_BYTES the bytes are streamed back
 * and hashed against the browser's SHA-256; bigger files keep the browser's hash. The first
 * megabyte is read for embedded metadata either way. An object over the cap is deleted.
 */
export async function verifyR2Original(input: {
  key: string;
  clientHex: unknown;
  declaredSize: number;
  maxBytes: number;
  /** Keep the bytes read for the hash when the file is at most this big (pixel probe). */
  keepBytesUpTo?: number;
}): Promise<VerifiedR2Original> {
  const expected = asSha256Hex(input.clientHex);
  if (!expected) throw new Error("Invalid content hash.");
  let head: Awaited<ReturnType<typeof headObject>>;
  try {
    head = await headObject(input.key);
  } catch {
    throw new Error(CONFIRM_FAILED);
  }
  if (!head) throw new Error("The uploaded file was not found. Upload it again.");
  if (head.size > input.maxBytes) {
    await deleteObject(input.key).catch(() => undefined);
    throw new Error(`The file is bigger than ${formatBytesShort(input.maxBytes)}.`);
  }
  if (Number.isFinite(input.declaredSize) && head.size !== input.declaredSize) {
    throw new Error("The uploaded file is incomplete. Upload it again.");
  }

  if (head.size <= SERVER_HASH_MAX_BYTES) {
    const keep = head.size <= (input.keepBytesUpTo ?? 0);
    const { hash, headBytes, bytes } = await hashObject(input.key, head.size, keep);
    if (!sha256Matches(expected, hash)) throw new Error("File content hash does not match the uploaded bytes.");
    return { hash, sizeBytes: head.size, head: headBytes, hashVerified: true, ...(bytes ? { bytes } : {}) };
  }

  const headBytes = await readHead(input.key, head.size);
  return { hash: expected, sizeBytes: head.size, head: headBytes, hashVerified: false };
}

async function hashObject(
  key: string,
  size: number,
  keep = false,
): Promise<{ hash: string; headBytes: ArrayBuffer; bytes: Buffer | null }> {
  let stream: ReadableStream<Uint8Array>;
  try {
    stream = (await getObjectStream(key)).body;
  } catch {
    throw new Error(CONFIRM_FAILED);
  }
  const hash = createHash("sha256");
  const head = new Uint8Array(Math.min(HEAD_BYTES, size));
  let headLength = 0;
  let total = 0;
  const kept: Uint8Array[] = [];
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > size) throw new Error(CONFIRM_FAILED);
      hash.update(value);
      if (keep) kept.push(value);
      if (headLength < head.length) {
        const take = Math.min(head.length - headLength, value.byteLength);
        head.set(value.subarray(0, take), headLength);
        headLength += take;
      }
    }
  } catch {
    await reader.cancel().catch(() => undefined);
    throw new Error(CONFIRM_FAILED);
  }
  return { hash: hash.digest("hex"), headBytes: head.slice(0, headLength).buffer, bytes: keep ? Buffer.concat(kept, total) : null };
}

async function readHead(key: string, size: number): Promise<ArrayBuffer> {
  if (size === 0) return new ArrayBuffer(0);
  try {
    const { body } = await getObjectStream(key, [0, Math.min(HEAD_BYTES, size) - 1]);
    return await new Response(body).arrayBuffer();
  } catch {
    // Metadata is optional; the file itself was confirmed by size.
    return new ArrayBuffer(0);
  }
}
