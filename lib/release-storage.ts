import "server-only";
import { randomUUID } from "node:crypto";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/** Private bucket (public = false). Objects are never served by public URL. */
export const RELEASE_BUCKET = "photo-releases";
/** Signed download URLs live this long; links are minted per click after requireRole('approver'). */
export const RELEASE_SIGNED_URL_SECONDS = 60;

export const STORAGE_NOT_CONFIGURED =
  "Release form storage is not configured. Set SUPABASE_SERVICE_ROLE_KEY on the server.";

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

export function releaseStorageConfigured(): boolean {
  return storageClient() !== null;
}

export class ReleaseStorageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReleaseStorageError";
  }
}

function requireClient(): SupabaseClient {
  const c = storageClient();
  if (!c) throw new ReleaseStorageError(STORAGE_NOT_CONFIGURED);
  return c;
}

/** Opaque object path: no names or original filenames, so the path itself carries no PHI. */
export function releaseObjectPath(releaseId: string, ext: string): string {
  return `releases/${releaseId}/${randomUUID()}.${ext}`;
}

export async function uploadReleaseForm(path: string, bytes: Uint8Array, mime: string): Promise<void> {
  const { error } = await requireClient()
    .storage.from(RELEASE_BUCKET)
    .upload(path, bytes, { contentType: mime, upsert: false, cacheControl: "no-store" });
  if (error) throw new ReleaseStorageError(`Could not store the signed form: ${error.message}`);
}

export async function signedReleaseFormUrl(path: string, downloadName: string): Promise<string> {
  const { data, error } = await requireClient()
    .storage.from(RELEASE_BUCKET)
    .createSignedUrl(path, RELEASE_SIGNED_URL_SECONDS, { download: downloadName });
  if (error || !data?.signedUrl) {
    throw new ReleaseStorageError(`Could not open the signed form: ${error?.message ?? "no URL"}`);
  }
  return data.signedUrl;
}

/** Best effort; a failed delete leaves an unreferenced private object, never a public one. */
export async function removeReleaseForm(path: string): Promise<void> {
  const c = storageClient();
  if (!c) return;
  const { error } = await c.storage.from(RELEASE_BUCKET).remove([path]);
  if (error) console.error(`[photo-releases] could not remove a replaced form object: ${error.message}`);
}
