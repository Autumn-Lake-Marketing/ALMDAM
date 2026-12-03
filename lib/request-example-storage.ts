import "server-only";
import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/** Private bucket. Objects are never served by a public URL. */
export const REQUEST_EXAMPLE_BUCKET = "request-examples";
export const REQUEST_EXAMPLE_SIGNED_URL_SECONDS = 60;

export const EXAMPLE_STORAGE_NOT_CONFIGURED =
  "Example files can't be stored right now. Submit the request without a file, or try again later.";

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

export function requestExampleStorageConfigured(): boolean {
  return storageClient() !== null;
}

export class RequestExampleStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RequestExampleStorageError";
  }
}

function requireClient(): SupabaseClient {
  const c = storageClient();
  if (!c) throw new RequestExampleStorageError(EXAMPLE_STORAGE_NOT_CONFIGURED);
  return c;
}

/** Opaque path. The original filename never appears here. */
export function requestExampleObjectPath(requestId: string, ext: string): string {
  return `requests/${requestId}/${randomUUID()}.${ext}`;
}

export async function uploadRequestExample(path: string, bytes: Uint8Array, mime: string): Promise<void> {
  const { error } = await requireClient()
    .storage.from(REQUEST_EXAMPLE_BUCKET)
    .upload(path, bytes, { contentType: mime, upsert: false, cacheControl: "no-store" });
  if (error) throw new RequestExampleStorageError("Could not store the example file.");
}

export async function signedRequestExampleUrl(path: string, downloadName: string): Promise<string> {
  const { data, error } = await requireClient()
    .storage.from(REQUEST_EXAMPLE_BUCKET)
    .createSignedUrl(path, REQUEST_EXAMPLE_SIGNED_URL_SECONDS, { download: downloadName });
  if (error || !data?.signedUrl) {
    throw new RequestExampleStorageError("Could not open the example file.");
  }
  return data.signedUrl;
}

export async function removeRequestExample(path: string): Promise<void> {
  const c = storageClient();
  if (!c) return;
  const { error } = await c.storage.from(REQUEST_EXAMPLE_BUCKET).remove([path]);
  if (error) console.error("[requests] could not remove an example object");
}
