import "server-only";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { R2_GET_URL_SECONDS, R2_MAX_PARTS, R2_PART_URL_SECONDS } from "./originals-config";
import {
  attachmentDisposition,
  isDerivedKey,
  isDerivedPrefix,
  isR2Key,
  isStoredObjectKey,
  isTintKey,
  isTintPrefix,
  isVideoUploadKey,
  type UploadedPart,
} from "./r2-plan";

/**
 * Cloudflare R2 (S3 API) for originals. Keys are opaque (`originals/<uuid>/<uuid>`). The
 * credentials come from R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_ENDPOINT, and R2_BUCKET and
 * never leave this module: errors are rethrown as plain messages without keys, URLs, or names.
 */

export const R2_NOT_CONFIGURED = "Large file storage is not set up yet. Ask an admin.";

export class R2Error extends Error {
  constructor(message: string, readonly status = 503) {
    super(message);
    this.name = "R2Error";
  }
}

type R2Config = { client: S3Client; bucket: string };

let cached: R2Config | null | undefined;

function config(): R2Config | null {
  if (cached !== undefined) return cached;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const endpoint = process.env.R2_ENDPOINT?.trim();
  const bucket = process.env.R2_BUCKET?.trim();
  if (!accessKeyId || !secretAccessKey || !endpoint || !bucket) {
    cached = null;
    return cached;
  }
  cached = {
    bucket,
    client: new S3Client({
      region: "auto",
      endpoint,
      forcePathStyle: true,
      credentials: { accessKeyId, secretAccessKey },
      // R2 does not need the SDK's default CRC32 on every request; presigned part URLs must
      // not require a checksum header the browser does not send.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    }),
  };
  return cached;
}

export function r2Configured(): boolean {
  return config() !== null;
}

/** One cheap list call (no keys returned to the caller): whether R2 answers with these credentials. */
export async function r2Reachable(): Promise<boolean> {
  const c = config();
  if (!c) return false;
  try {
    await c.client.send(new ListObjectsV2Command({ Bucket: c.bucket, Prefix: "derived/", MaxKeys: 1 }));
    return true;
  } catch (error) {
    const name = error && typeof error === "object" && "name" in error ? String((error as { name?: unknown }).name) : "Error";
    console.error("[r2] health check failed:", name);
    return false;
  }
}

function requireR2(): R2Config {
  const c = config();
  if (!c) throw new R2Error(R2_NOT_CONFIGURED);
  return c;
}

/** Per-call cancel for server copies (the Cloudinary copy's time budget). */
function sendOptions(signal?: AbortSignal): { abortSignal: AbortSignal } | undefined {
  return signal ? { abortSignal: signal } : undefined;
}

/** Multipart uploads: originals, and a video's preview and poster (the video worker's uploads). */
function assertKey(key: string): void {
  if (!isR2Key(key) && !isVideoUploadKey(key)) throw new R2Error("Invalid original key.", 400);
}

function assertStoredKey(key: string): void {
  if (!isStoredObjectKey(key)) throw new R2Error("Invalid stored key.", 400);
}

/** Logs the SDK error name and status only (never the message: it can echo the key or URL). */
function fail(op: string, error: unknown): never {
  const name = error && typeof error === "object" && "name" in error ? String((error as { name?: unknown }).name) : "Error";
  const status =
    error && typeof error === "object" && "$metadata" in error
      ? (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
      : undefined;
  console.error(`[r2] ${op} failed:`, name, status ?? "");
  if (name === "NoSuchUpload") throw new R2Error("That upload expired. Start it again.", 410);
  if (name === "NoSuchKey" || name === "NotFound" || status === 404) throw new R2Error("The stored file was not found.", 404);
  throw new R2Error("Large file storage did not answer. Try again.");
}

export async function createMultipart(key: string, contentType: string, signal?: AbortSignal): Promise<string> {
  assertKey(key);
  const { client, bucket } = requireR2();
  try {
    const out = await client.send(
      new CreateMultipartUploadCommand({
        Bucket: bucket,
        Key: key,
        ContentType: contentType || "application/octet-stream",
      }),
      sendOptions(signal),
    );
    if (!out.UploadId) throw new Error("no upload id");
    return out.UploadId;
  } catch (error) {
    fail("create", error);
  }
}

/**
 * Presigned UploadPart URL. Only host is signed (the browser sets Content-Length itself); the
 * final object size is checked with HeadObject before anything is recorded.
 */
export async function presignPart(input: { key: string; uploadId: string; partNumber: number }): Promise<string> {
  assertKey(input.key);
  if (!Number.isInteger(input.partNumber) || input.partNumber < 1 || input.partNumber > R2_MAX_PARTS) {
    throw new R2Error("Invalid part number.", 400);
  }
  const { client, bucket } = requireR2();
  try {
    return await getSignedUrl(
      client,
      new UploadPartCommand({
        Bucket: bucket,
        Key: input.key,
        UploadId: input.uploadId,
        PartNumber: input.partNumber,
      }),
      { expiresIn: R2_PART_URL_SECONDS },
    );
  } catch (error) {
    fail("presign part", error);
  }
}

/**
 * Presigned single PUT (AI uploads of files the Upload page sends straight to Cloudinary). Only
 * host is signed; finish_upload checks the size with HeadObject and the bytes with SHA-256.
 */
export async function presignPut(key: string, ttlSeconds: number = R2_PART_URL_SECONDS): Promise<string> {
  assertKey(key);
  const { client, bucket } = requireR2();
  try {
    return await getSignedUrl(client, new PutObjectCommand({ Bucket: bucket, Key: key }), { expiresIn: ttlSeconds });
  } catch (error) {
    fail("presign put", error);
  }
}

/** Every part R2 holds for an unfinished upload (pages through ListParts). */
export async function listParts(key: string, uploadId: string): Promise<UploadedPart[]> {
  assertKey(key);
  const { client, bucket } = requireR2();
  const parts: UploadedPart[] = [];
  let marker: string | undefined;
  try {
    for (let page = 0; page < 20; page++) {
      const out = await client.send(
        new ListPartsCommand({ Bucket: bucket, Key: key, UploadId: uploadId, PartNumberMarker: marker, MaxParts: 1000 }),
      );
      for (const part of out.Parts ?? []) {
        if (part.PartNumber && part.ETag) {
          parts.push({ partNumber: part.PartNumber, etag: part.ETag, size: Number(part.Size ?? 0) });
        }
      }
      if (!out.IsTruncated || !out.NextPartNumberMarker) break;
      marker = String(out.NextPartNumberMarker);
    }
  } catch (error) {
    fail("list parts", error);
  }
  return parts;
}

export async function completeMultipart(
  key: string,
  uploadId: string,
  parts: { PartNumber: number; ETag: string }[],
  signal?: AbortSignal,
): Promise<void> {
  assertKey(key);
  const { client, bucket } = requireR2();
  try {
    await client.send(
      new CompleteMultipartUploadCommand({
        Bucket: bucket,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: { Parts: parts },
      }),
      sendOptions(signal),
    );
  } catch (error) {
    fail("complete", error);
  }
}

export async function abortMultipart(key: string, uploadId: string): Promise<void> {
  assertKey(key);
  const { client, bucket } = requireR2();
  try {
    await client.send(new AbortMultipartUploadCommand({ Bucket: bucket, Key: key, UploadId: uploadId }));
  } catch (error) {
    // Already gone is fine.
    const name = error && typeof error === "object" && "name" in error ? String((error as { name?: unknown }).name) : "";
    if (name === "NoSuchUpload") return;
    fail("abort", error);
  }
}

/** Server-side part upload (Dropbox jobs, backfill). Returns the part's ETag. */
export async function uploadPart(input: {
  key: string;
  uploadId: string;
  partNumber: number;
  body: Uint8Array;
  signal?: AbortSignal;
}): Promise<string> {
  assertKey(input.key);
  const { client, bucket } = requireR2();
  try {
    const out = await client.send(
      new UploadPartCommand({
        Bucket: bucket,
        Key: input.key,
        UploadId: input.uploadId,
        PartNumber: input.partNumber,
        Body: input.body,
        ContentLength: input.body.byteLength,
      }),
      sendOptions(input.signal),
    );
    if (!out.ETag) throw new Error("no etag");
    return out.ETag;
  } catch (error) {
    fail("upload part", error);
  }
}

/** Size of a stored object, or null when it is not there. */
export async function headObject(key: string, signal?: AbortSignal): Promise<{ size: number; contentType: string | null } | null> {
  assertStoredKey(key);
  const { client, bucket } = requireR2();
  try {
    const out = await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }), sendOptions(signal));
    return { size: Number(out.ContentLength ?? 0), contentType: out.ContentType ?? null };
  } catch (error) {
    const status =
      error && typeof error === "object" && "$metadata" in error
        ? (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
        : undefined;
    const name = error && typeof error === "object" && "name" in error ? String((error as { name?: unknown }).name) : "";
    if (status === 404 || name === "NotFound" || name === "NoSuchKey") return null;
    fail("head", error);
  }
}

export async function deleteObject(key: string): Promise<void> {
  assertStoredKey(key);
  const { client, bucket } = requireR2();
  try {
    await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
  } catch (error) {
    fail("delete", error);
  }
}

export type PresignGetOptions = {
  /** Show the file in the browser instead of downloading it. */
  inline?: boolean;
  contentType?: string | null;
  cacheControl?: string | null;
};

/** Short-lived download link that saves the file under `filename`. */
export async function presignGet(
  key: string,
  filename: string | null,
  ttlSeconds: number = R2_GET_URL_SECONDS,
  options?: PresignGetOptions,
): Promise<string> {
  assertStoredKey(key);
  const { client, bucket } = requireR2();
  const disposition = options?.inline ? "inline" : filename ? attachmentDisposition(filename) : undefined;
  try {
    return await getSignedUrl(
      client,
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ...(disposition ? { ResponseContentDisposition: disposition } : {}),
        ...(options?.contentType ? { ResponseContentType: options.contentType } : {}),
        ...(options?.cacheControl ? { ResponseCacheControl: options.cacheControl } : {}),
      }),
      { expiresIn: ttlSeconds },
    );
  } catch (error) {
    fail("presign get", error);
  }
}

/**
 * Write one new original from the server (Dropbox and Core imports, Core tint sources). Refused
 * when the key already holds an object (`If-None-Match: *`), so an original is never replaced.
 */
export async function putOriginalObject(
  key: string,
  body: Buffer,
  contentType: string,
  signal?: AbortSignal,
  options: { replaceTint?: boolean } = {},
): Promise<void> {
  if (!isR2Key(key) && !isTintKey(key)) throw new R2Error("Invalid original key.", 400);
  // Only a broken Core tint source may be replaced (lib/core-generate.ts); originals never are.
  const replace = options.replaceTint === true && isTintKey(key);
  const { client, bucket } = requireR2();
  try {
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: contentType || "application/octet-stream",
        ContentLength: body.length,
        ...(replace ? {} : { IfNoneMatch: "*" }),
      }),
      sendOptions(signal),
    );
  } catch (error) {
    // A Core tint source written by another request already holds the same bytes.
    if (isTintKey(key) && statusOf(error) === 412) return;
    fail("put original", error);
  }
}

/** A Core tint source, or null when it has not been written yet. */
export async function getTintObject(key: string): Promise<Buffer | null> {
  if (!isTintKey(key)) throw new R2Error("Invalid tint key.", 400);
  const { client, bucket } = requireR2();
  try {
    const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!out.Body) return null;
    return Buffer.from(await out.Body.transformToByteArray());
  } catch (error) {
    if (missing(error)) return null;
    fail("get tint", error);
  }
}

/**
 * Delete every Core tint source made from one asset (`tints/<asset id>/`). `derivedPrefixOf`
 * names the engine copies made from each tint's bytes (sizes of a swatch); they are deleted
 * before the tint itself, so a retry after a partial failure still finds them.
 */
export async function deleteTintPrefix(
  prefix: string,
  derivedPrefixOf?: (key: string, bytes: Buffer) => string,
): Promise<number> {
  if (!isTintPrefix(prefix)) throw new R2Error("Invalid tint prefix.", 400);
  const { client, bucket } = requireR2();
  let removed = 0;
  const keys: string[] = [];
  try {
    let token: string | undefined;
    for (let page = 0; page < 50; page++) {
      const listed = await client.send(new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token, MaxKeys: 1000 }));
      keys.push(...(listed.Contents ?? []).map((item) => item.Key).filter((k): k is string => isTintKey(k)));
      if (!listed.IsTruncated || !listed.NextContinuationToken) break;
      token = listed.NextContinuationToken;
    }
  } catch (error) {
    fail("list tints", error);
  }
  for (const key of keys) {
    if (derivedPrefixOf) {
      const bytes = await getTintObject(key);
      if (bytes) removed += await deleteDerivedPrefix(derivedPrefixOf(key, bytes));
    }
    try {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
      removed++;
    } catch (error) {
      fail("delete tints", error);
    }
  }
  return removed;
}

/** Write one derived object. Originals stay on the multipart path and are never replaced here. */
export async function putDerivedObject(key: string, body: Buffer, contentType: string): Promise<void> {
  if (!isDerivedKey(key)) throw new R2Error("Invalid derived key.", 400);
  const { client, bucket } = requireR2();
  try {
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: body,
        ContentType: contentType,
        ContentLength: body.length,
        CacheControl: "private, max-age=31536000, immutable",
      }),
    );
  } catch (error) {
    fail("put derived", error);
  }
}

function statusOf(error: unknown): number | undefined {
  return error && typeof error === "object" && "$metadata" in error
    ? (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode
    : undefined;
}

function missing(error: unknown): boolean {
  const name = error && typeof error === "object" && "name" in error ? String((error as { name?: unknown }).name) : "";
  return name === "NoSuchKey" || name === "NotFound" || statusOf(error) === 404;
}

/**
 * One derived object as a stream, or null when it has not been made yet. A miss is the normal
 * first request for a size, so it is not logged.
 */
export async function getDerivedStream(
  key: string,
): Promise<{ body: ReadableStream<Uint8Array>; size: number; contentType: string | null } | null> {
  if (!isDerivedKey(key)) throw new R2Error("Invalid derived key.", 400);
  const { client, bucket } = requireR2();
  try {
    const out = await client.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
    if (!out.Body) return null;
    return {
      body: out.Body.transformToWebStream() as ReadableStream<Uint8Array>,
      size: Number(out.ContentLength ?? 0),
      contentType: out.ContentType ?? null,
    };
  } catch (error) {
    if (missing(error)) return null;
    fail("get derived", error);
  }
}

/** Whether a derived object exists, without logging a miss. */
export async function derivedExists(key: string): Promise<boolean> {
  if (!isDerivedKey(key)) throw new R2Error("Invalid derived key.", 400);
  const { client, bucket } = requireR2();
  try {
    await client.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return true;
  } catch (error) {
    if (missing(error)) return false;
    fail("head derived", error);
  }
}

/**
 * Delete every derivative of one original (`derived/<source hash>/`). Used when a file's stored
 * copies are deleted. Returns how many objects were removed.
 */
export async function deleteDerivedPrefix(prefix: string): Promise<number> {
  if (!isDerivedPrefix(prefix)) throw new R2Error("Invalid derived prefix.", 400);
  const { client, bucket } = requireR2();
  let removed = 0;
  let token: string | undefined;
  try {
    for (let page = 0; page < 50; page++) {
      const listed = await client.send(
        new ListObjectsV2Command({ Bucket: bucket, Prefix: prefix, ContinuationToken: token, MaxKeys: 1000 }),
      );
      const keys = (listed.Contents ?? []).map((item) => item.Key).filter((key): key is string => isDerivedKey(key));
      // One DELETE per object: a file has a handful of sizes, and single deletes avoid the
      // checksum header DeleteObjects needs.
      for (const key of keys) {
        await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: key }));
        removed++;
      }
      if (!listed.IsTruncated || !listed.NextContinuationToken) break;
      token = listed.NextContinuationToken;
    }
  } catch (error) {
    fail("delete derived", error);
  }
  return removed;
}

/** Streamed read (server-side checks and ZIPs). `range` is inclusive, e.g. [0, 1048575]. */
export async function getObjectStream(
  key: string,
  range?: [number, number],
  signal?: AbortSignal,
): Promise<{ body: ReadableStream<Uint8Array>; size: number }> {
  assertStoredKey(key);
  const { client, bucket } = requireR2();
  try {
    const out = await client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ...(range ? { Range: `bytes=${range[0]}-${range[1]}` } : {}),
      }),
      sendOptions(signal),
    );
    if (!out.Body) throw new Error("no body");
    return { body: out.Body.transformToWebStream() as ReadableStream<Uint8Array>, size: Number(out.ContentLength ?? 0) };
  } catch (error) {
    fail("get", error);
  }
}

/** Whole small object in memory (staged AI uploads up to the Cloudinary video limit). */
export async function readObjectBytes(key: string, maxBytes: number): Promise<Buffer> {
  const { body, size } = await getObjectStream(key);
  if (size > maxBytes) {
    await body.cancel().catch(() => undefined);
    throw new R2Error("The stored file is bigger than expected.", 400);
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) throw new R2Error("The stored file is bigger than expected.", 400);
      chunks.push(value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (error instanceof R2Error) throw error;
    throw new R2Error("Large file storage did not answer. Try again.");
  }
  return Buffer.concat(chunks, total);
}

/**
 * Server-side upload of a stream of unknown or known length as a multipart upload, buffering
 * one part at a time. Aborts the upload on any failure. Returns the byte count.
 *
 * `beforeComplete` runs after the last part and before CompleteMultipartUpload. If it throws, the
 * upload is aborted and nothing becomes visible at the key (the Cloudinary copy checks the bytes'
 * SHA-256 there before the object exists).
 */
export async function putStreamMultipart(input: {
  key: string;
  contentType: string;
  body: ReadableStream<Uint8Array>;
  partSize: number;
  onPart?: (bytesSoFar: number) => void;
  beforeComplete?: (total: number) => void | Promise<void>;
  /**
   * Wraps CompleteMultipartUpload, the call that makes the object visible (the Cloudinary copy
   * holds a database lock across it so a concurrent delete waits). Must call `complete` once.
   */
  aroundComplete?: (complete: () => Promise<void>) => Promise<void>;
  /** Cancels every R2 call of this upload (the Cloudinary copy's time budget). */
  signal?: AbortSignal;
}): Promise<number> {
  const uploadId = await createMultipart(input.key, input.contentType, input.signal);
  const reader = input.body.getReader();
  const parts: { PartNumber: number; ETag: string }[] = [];
  let buffer = new Uint8Array(input.partSize);
  let filled = 0;
  let total = 0;
  const flush = async (last = false) => {
    const partNumber = parts.length + 1;
    const etag = await uploadPart({ key: input.key, uploadId, partNumber, body: buffer.subarray(0, filled), signal: input.signal });
    parts.push({ PartNumber: partNumber, ETag: etag });
    // Every part but the last is exactly partSize: the buffer is refilled from the start.
    if (!last) buffer = new Uint8Array(input.partSize);
    filled = 0;
    input.onPart?.(total);
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let offset = 0;
      while (offset < value.byteLength) {
        const take = Math.min(input.partSize - filled, value.byteLength - offset);
        buffer.set(value.subarray(offset, offset + take), filled);
        filled += take;
        offset += take;
        total += take;
        if (filled === input.partSize) await flush();
      }
    }
    if (filled > 0 || parts.length === 0) await flush(true);
    await input.beforeComplete?.(total);
    const complete = () => completeMultipart(input.key, uploadId, parts, input.signal);
    if (input.aroundComplete) await input.aroundComplete(complete);
    else await complete();
    return total;
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    await abortMultipart(input.key, uploadId).catch(() => undefined);
    throw error;
  }
}
