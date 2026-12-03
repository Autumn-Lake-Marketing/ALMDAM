import { createHash } from "node:crypto";

/** Dropbox hashes files in 4 MiB blocks (https://www.dropbox.com/developers/reference/content-hash). */
export const DROPBOX_HASH_BLOCK = 4 * 1024 * 1024;

/**
 * Dropbox's `content_hash` of some bytes: SHA-256 of each 4 MiB block, the block digests joined,
 * then SHA-256 of that, in hex. It matches the `content_hash` Dropbox returns in file metadata, so
 * a later import of the same file can be recognised without downloading it again.
 */
export function dropboxContentHash(bytes: Uint8Array): string {
  const digests: Buffer[] = [];
  for (let start = 0; start < bytes.length; start += DROPBOX_HASH_BLOCK) {
    digests.push(createHash("sha256").update(bytes.subarray(start, start + DROPBOX_HASH_BLOCK)).digest());
  }
  return createHash("sha256").update(Buffer.concat(digests)).digest("hex");
}

/** A Dropbox `content_hash` as stored (64 lower-case hex characters), or null. */
export function asDropboxContentHash(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hex = value.trim().toLowerCase();
  return /^[0-9a-f]{64}$/.test(hex) ? hex : null;
}
