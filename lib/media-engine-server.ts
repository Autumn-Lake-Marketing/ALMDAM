import "server-only";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { db } from "./db";
import { EngineError, runImageJob } from "./image-engine";
import type { Size } from "./image-geometry";
import {
  bytesSourceId,
  contentTypeForFormat,
  DERIVED_SOURCE_MAX_BYTES,
  derivedObjectKey,
  engineMime,
  ensureDerived,
  sourceHash,
  type DerivedStore,
  type ImageJob,
} from "./image-ops";
import { writeWhileLive } from "./live-write";
import { pgErrorCode } from "./pg-errors";
import { derivedExists, getDerivedStream, putDerivedObject, readObjectBytes } from "./r2";
import { isR2Key, originalStorageOf } from "./r2-plan";

/**
 * Server side of the image engine: find the R2 original for one file version, and make (or
 * reuse) a derivative of it in R2 under `derived/`. Callers have already decided the person may
 * see this picture. Storage keys never leave this module and are never logged.
 */

export type EngineSource = {
  assetId: string;
  versionId: string;
  publicId: string;
  mime: string;
  status: string;
  expiredAt: string | null;
  restrictionReason: string | null;
  purged: boolean;
  /** The version's Cloudinary URL ("" for a file kept only in storage). */
  cloudinaryUrl: string;
  /** R2 key of the original, or null when the original is not in R2. */
  r2Key: string | null;
  originalBytes: number | null;
  /** Size of Cloudinary's copy when it differs from the original (big photos). */
  reference: Size | null;
};

type SourceRow = {
  asset_id: string;
  version_id: string;
  public_id: string;
  cloudinary_url: string | null;
  mime_type: string;
  status: string;
  is_current: boolean;
  a: Record<string, unknown>;
  v: Record<string, unknown>;
};

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

function positive(value: unknown): number | null {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

/** Public ids to look for: as parsed, and with the delivery extension (ids stored with one). */
export function publicIdCandidates(parts: { publicId: string; extension: string | null }): string[] {
  return parts.extension ? [parts.publicId, `${parts.publicId}.${parts.extension}`] : [parts.publicId];
}

/**
 * The version of `assetId` stored under one of `publicIds` (public ids are unique per version),
 * with the asset's current status. Null when that file is not part of that asset.
 */
export async function loadEngineSource(assetId: string, publicIds: readonly string[]): Promise<EngineSource | null> {
  let rows: SourceRow[];
  try {
    ({ rows } = await db().query<SourceRow>(
      `select a.id::text as asset_id,
              v.id::text as version_id,
              v.cloudinary_public_id as public_id,
              v.cloudinary_url,
              v.mime_type,
              a.status::text as status,
              (a.current_version_id = v.id) as is_current,
              to_jsonb(a) - 'search_vector' as a,
              to_jsonb(v) as v
         from asset_library.asset_versions v
         join asset_library.assets a on a.id = v.asset_id
        where a.id = $1::uuid
          and v.cloudinary_public_id = any($2::text[])
        limit 1`,
      [assetId, [...publicIds]],
    ));
  } catch (error) {
    if (pgErrorCode(error) === "22P02") return null;
    throw error;
  }
  const row = rows[0];
  if (!row) return null;
  const v = row.v ?? {};
  const a = row.a ?? {};
  const path = text(v.original_storage_path);
  const storage = originalStorageOf(v.original_storage ?? null, path);
  const width = positive(v.width) ?? (row.is_current ? positive(a.width) : null);
  const height = positive(v.height) ?? (row.is_current ? positive(a.height) : null);
  const originalWidth = positive(v.original_width);
  return {
    assetId: row.asset_id,
    versionId: row.version_id,
    publicId: row.public_id,
    mime: row.mime_type,
    status: row.status,
    expiredAt: text(a.expired_at),
    restrictionReason: text(a.restriction_reason),
    purged: Boolean(text(a.purged_at)),
    cloudinaryUrl: row.cloudinary_url ?? "",
    r2Key: storage === "r2" && path && isR2Key(path) ? path : null,
    originalBytes: positive(v.original_bytes),
    reference: width && height && originalWidth && originalWidth !== width ? { width, height } : null,
  };
}

/** Whether the engine can make pictures from this version's original. */
export function engineCanRead(source: Pick<EngineSource, "r2Key" | "mime" | "originalBytes">): boolean {
  if (!source.r2Key || !engineMime(source.mime)) return false;
  return source.originalBytes == null || source.originalBytes <= DERIVED_SOURCE_MAX_BYTES;
}

export function derivedKeyFor(source: EngineSource, job: ImageJob): string {
  if (!source.r2Key) throw new EngineError("This file has no original in R2.");
  return derivedObjectKey(sourceHash(source.r2Key), job);
}

async function streamBytes(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  return Buffer.from(await new Response(stream).arrayBuffer());
}

/**
 * Engine copies written to R2 inside {@link countDerivedWrites} (the warm-up's Branding kits). A
 * size another request on this instance was already making when the caller asked for it is
 * written in that request's context, so it is not counted here (it is found next time).
 */
const derivedWrites = new AsyncLocalStorage<{ writes: number }>();

/**
 * Runs `fn` and counts the engine copies it wrote to R2 (sizes it found already there are not
 * counted), so a caller that goes through other code (lib/core-generate.ts) can tell a size it
 * made from one that was already kept.
 */
export async function countDerivedWrites<T>(fn: () => Promise<T>): Promise<{ value: T; writes: number }> {
  const tally = { writes: 0 };
  const value = await derivedWrites.run(tally, fn);
  return { value, writes: tally.writes };
}

const r2Store: DerivedStore = {
  async get(key) {
    const found = await getDerivedStream(key);
    if (!found) return null;
    return { bytes: await streamBytes(found.body), contentType: found.contentType ?? "application/octet-stream" };
  },
  exists: derivedExists,
  async put(key, bytes, contentType) {
    await putDerivedObject(key, bytes, contentType);
    const tally = derivedWrites.getStore();
    if (tally) tally.writes++;
  },
};

/**
 * R2 for copies of one file: every write passes the delete guard (lib/live-write.ts), whoever
 * started the work. A request that joins a size another request is making shares that run, and
 * so its guarded write.
 */
function storeFor(assetId: string | null | undefined, stillKept?: () => Promise<boolean>): DerivedStore {
  if (!assetId) return r2Store;
  return {
    ...r2Store,
    put: (key, bytes, contentType) =>
      writeWhileLive([assetId], async () => {
        // Checked while the row is held, so no delete can remove what this size depends on
        // between the check and the write. When it is gone the size is made but not kept.
        if (stillKept && !(await stillKept())) return;
        await r2Store.put(key, bytes, contentType);
      }),
  };
}

/** The guarded R2 store for copies of one file (the video stills use it too: lib/video-media-server.ts). */
export function guardedDerivedStore(assetId: string): DerivedStore {
  return storeFor(assetId);
}

/** Read the original (capped) and run the job. The original is only read. */
async function produce(source: EngineSource, job: ImageJob): Promise<{ bytes: Buffer; contentType: string }> {
  if (!source.r2Key) throw new EngineError("This file has no original in R2.");
  const input = await readObjectBytes(source.r2Key, DERIVED_SOURCE_MAX_BYTES);
  const out = await runImageJob(input, source.mime, job, { reference: source.reference });
  return { bytes: out.bytes, contentType: out.contentType };
}

/** The derivative's bytes, made once and kept in R2 (server-side reads: ZIPs, embeds, Core). */
export async function derivedBytes(
  source: EngineSource,
  job: ImageJob,
  store: DerivedStore = storeFor(source.assetId),
): Promise<{ bytes: Buffer; contentType: string; cache: "hit" | "miss" }> {
  return ensureDerived(store, derivedKeyFor(source, job), () => produce(source, job));
}

/** Make sure the derivative is in R2 (downloads redirect to it); nothing is read back on a hit. */
export async function ensureDerivedStored(source: EngineSource, job: ImageJob): Promise<{ key: string; cache: "hit" | "miss" }> {
  const key = derivedKeyFor(source, job);
  if (await derivedExists(key)) return { key, cache: "hit" };
  const made = await ensureDerived(storeFor(source.assetId), key, () => produce(source, job));
  return { key, cache: made.cache };
}

/**
 * The warm-up's form of {@link ensureDerivedStored}. A size already in R2 is left alone and the
 * original is not read for it; otherwise `original()` is called (the warm-up reads it once per
 * file and keeps it) and the size is made. The write passes the delete guard like every engine
 * write (a deleted file: `FileDeletedError`). Same key, same bytes as the live route.
 */
export async function ensureDerivedFromOriginal(
  source: EngineSource,
  job: ImageJob,
  original: () => Promise<Buffer>,
): Promise<{ key: string; cache: "hit" | "miss" }> {
  const key = derivedKeyFor(source, job);
  if (await derivedExists(key)) return { key, cache: "hit" };
  const store: DerivedStore = { ...storeFor(source.assetId), get: async () => null };
  const made = await ensureDerived(store, key, async () => {
    const out = await runImageJob(await original(), source.mime, job, { reference: source.reference });
    return { bytes: out.bytes, contentType: out.contentType };
  });
  return { key, cache: made.cache };
}

/** The original's bytes for the warm-up (capped at the engine's source limit). */
export async function readEngineOriginal(source: EngineSource): Promise<Buffer> {
  if (!source.r2Key) throw new EngineError("This file has no original in R2.");
  return readObjectBytes(source.r2Key, DERIVED_SOURCE_MAX_BYTES);
}

/**
 * For the media route: a stored derivative as a stream (hit), or the bytes just made (miss).
 * A hit never buffers the file in the function.
 */
export async function openDerived(
  source: EngineSource,
  job: ImageJob,
): Promise<
  | { cache: "hit"; key: string; body: ReadableStream<Uint8Array>; size: number; contentType: string }
  | { cache: "miss"; key: string; bytes: Buffer; contentType: string }
> {
  const key = derivedKeyFor(source, job);
  const found = await getDerivedStream(key);
  if (found) {
    return { cache: "hit", key, body: found.body, size: found.size, contentType: found.contentType ?? contentTypeForFormat(job.format) };
  }
  const made = await ensureDerived(storeFor(source.assetId), key, () => produce(source, job));
  return { cache: "miss", key, bytes: made.bytes, contentType: made.contentType };
}

/**
 * A derivative of bytes made on the server (a tinted Core SVG, a recoloured PNG), kept in R2
 * under `derived/<hash of the bytes>/`, so the same tint and size is made once. `owner` is the file
 * the bytes were made from (the tint's master): its delete guard applies to the write.
 * `stillKept` (a tint size) is asked inside that guard: a delete finds a tint's sizes by hashing
 * the stored tint, so a size is kept only while exactly these bytes are still stored.
 */
export async function derivedFromBytes(
  input: Buffer,
  mime: string,
  job: ImageJob,
  store?: DerivedStore | null,
  owner?: string | null,
  stillKept?: () => Promise<boolean>,
): Promise<{ bytes: Buffer; contentType: string; cache: "hit" | "miss" }> {
  const digest = createHash("sha256").update(input).digest("hex");
  const key = derivedObjectKey(sourceHash(bytesSourceId(mime, digest)), job);
  return ensureDerived(store ?? storeFor(owner, stillKept), key, async () => {
    const out = await runImageJob(input, mime, job);
    return { bytes: out.bytes, contentType: out.contentType };
  });
}

/** Log line for an engine failure: asset id and a plain reason, never a key or URL. */
export function logEngineFailure(op: string, assetId: string, error: unknown): void {
  const reason = error instanceof EngineError ? error.message : error instanceof Error ? error.name : "unknown";
  console.error(`[media-engine] ${op} failed`, assetId, reason);
}
