import "server-only";
import { createHash, randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { asSha256Hex, sha256Matches } from "./content-sha256";
import { db } from "./db";
import { pgErrorCode } from "./pg-errors";
import {
  ORIGINAL_SIGNED_URL_SECONDS,
  ORIGINALS_BUCKET,
  formatMegabytes,
  originalObjectPath,
} from "./large-upload";

/**
 * Originals over the Cloudinary limit live in the private `asset-originals` bucket. The browser
 * gets a signed upload URL for one opaque path; downloads are 60-second signed URLs minted
 * after the same checks as any other download. Paths never leave the server otherwise.
 */

export const ORIGINAL_STORAGE_NOT_CONFIGURED =
  "Files over 10 MB can't be stored right now. Try a smaller file, or ask an admin.";
const READ_ERROR = "Upload failed, please try again.";

let client: SupabaseClient | undefined;

function storageClient(): SupabaseClient | null {
  if (client) return client;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (!url || !key) return null;
  client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  return client;
}

export function originalStorageConfigured(): boolean {
  return storageClient() !== null;
}

export class OriginalStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OriginalStorageError";
  }
}

function requireClient(): SupabaseClient {
  const c = storageClient();
  if (!c) throw new OriginalStorageError(ORIGINAL_STORAGE_NOT_CONFIGURED);
  return c;
}

/** One signed upload URL for a new opaque path under this upload slot. No overwrite. */
export async function createOriginalUploadSlot(slotId: string): Promise<{ path: string; signedUrl: string }> {
  const path = originalObjectPath(slotId, randomUUID());
  const { data, error } = await requireClient().storage.from(ORIGINALS_BUCKET).createSignedUploadUrl(path);
  if (error || !data?.signedUrl) {
    console.error("[originals] could not sign an upload:", error?.message ?? "no URL");
    throw new OriginalStorageError(ORIGINAL_STORAGE_NOT_CONFIGURED);
  }
  return { path, signedUrl: data.signedUrl };
}

/** 60-second download link that saves the file under `downloadName`. */
export async function signedOriginalDownloadUrl(path: string, downloadName: string): Promise<string> {
  const { data, error } = await requireClient()
    .storage.from(ORIGINALS_BUCKET)
    .createSignedUrl(path, ORIGINAL_SIGNED_URL_SECONDS, { download: downloadName });
  if (error || !data?.signedUrl) {
    throw new OriginalStorageError(`Could not open the original: ${error?.message ?? "no URL"}`);
  }
  return data.signedUrl;
}

/**
 * Deletes one original. A missing object counts as gone so a retry can finish.
 * The path is not logged.
 */
export async function removeStoredOriginal(path: string): Promise<"gone" | "unconfigured" | "failed"> {
  const c = storageClient();
  if (!c) return "unconfigured";
  const { error } = await c.storage.from(ORIGINALS_BUCKET).remove([path]);
  if (!error) return "gone";
  const statusCode =
    typeof error === "object" && error && "statusCode" in error ? Number((error as { statusCode?: unknown }).statusCode) : 0;
  const status = typeof error === "object" && error && "status" in error ? Number((error as { status?: unknown }).status) : 0;
  if (status === 404 || statusCode === 404) return "gone";
  console.error("[originals] remove failed");
  return "failed";
}

/** Short-lived read URL for server-side fetches (ZIPs). */
export async function signedOriginalReadUrl(path: string): Promise<string> {
  const { data, error } = await requireClient()
    .storage.from(ORIGINALS_BUCKET)
    .createSignedUrl(path, ORIGINAL_SIGNED_URL_SECONDS);
  if (error || !data?.signedUrl) {
    throw new OriginalStorageError(`Could not open the original: ${error?.message ?? "no URL"}`);
  }
  return data.signedUrl;
}

/** First bytes kept for embedded metadata (EXIF and XMP sit near the start). */
const HEAD_BYTES = 1024 * 1024;

/**
 * Reads a just-uploaded original once: byte cap, sha256 against the browser's hash, and the
 * first megabyte for embedded metadata. Streams, so a 200 MB file is never held in memory.
 */
export async function readStoredOriginal(input: {
  path: string;
  clientHex: unknown;
  maxBytes: number;
}): Promise<{ hash: string; sizeBytes: number; head: ArrayBuffer }> {
  const expected = asSha256Hex(input.clientHex);
  if (!expected) throw new Error("Invalid content hash.");
  let url: string;
  try {
    url = await signedOriginalReadUrl(input.path);
  } catch {
    throw new Error(READ_ERROR);
  }
  let response: Response;
  try {
    response = await fetch(url, { redirect: "error", cache: "no-store", signal: AbortSignal.timeout(120_000) });
  } catch {
    throw new Error(READ_ERROR);
  }
  if (!response.ok || !response.body) throw new Error(READ_ERROR);
  const tooLarge = `The file is over ${formatMegabytes(input.maxBytes)}.`;
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > input.maxBytes) throw new Error(tooLarge);

  const hash = createHash("sha256");
  const head = new Uint8Array(HEAD_BYTES);
  let headLength = 0;
  let total = 0;
  const reader = response.body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > input.maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error(tooLarge);
      }
      hash.update(value);
      if (headLength < HEAD_BYTES) {
        const take = Math.min(HEAD_BYTES - headLength, value.byteLength);
        head.set(value.subarray(0, take), headLength);
        headLength += take;
      }
    }
  } catch (error) {
    if (error instanceof Error && error.message === tooLarge) throw error;
    throw new Error(READ_ERROR);
  }
  const hex = hash.digest("hex");
  if (!sha256Matches(expected, hex)) throw new Error("File content hash does not match the uploaded bytes.");
  return { hash: hex, sizeBytes: total, head: head.slice(0, headLength).buffer };
}

/** Storage paths for the files among `ids` that have one (server-side ZIPs). */
export async function originalPathsFor(ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  try {
    const { rows } = await db().query<{ id: string; path: string }>(
      `select id::text as id, original_storage_path as path
         from asset_library.assets
        where id = any($1::uuid[]) and original_storage_path is not null`,
      [ids],
    );
    return new Map(rows.map((row) => [row.id, row.path]));
  } catch (error) {
    // Before the migration the column does not exist; nothing is in Storage yet.
    if (pgErrorCode(error) === "42703") return new Map();
    throw error;
  }
}
