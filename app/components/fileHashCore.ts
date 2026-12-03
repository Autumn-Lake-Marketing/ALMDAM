import { computeContentSha256 } from "@/lib/content-sha256";
import { Sha256 } from "@/lib/sha256-incremental";

/**
 * The hashing itself, with no page APIs, so it runs the same in the upload worker
 * (uploadWorker.ts) and, when a worker cannot start, on the page. Small files use Web Crypto in one
 * go; big files are read in slices and hashed incrementally, so a 100 GB file never sits in memory.
 */

/** Web Crypto needs the whole file in memory; above this, hash in slices. */
export const WHOLE_FILE_MAX = 256 * 1024 * 1024;
export const HASH_SLICE = 8 * 1024 * 1024;

export async function hashFileContents(file: Blob, onProgress?: (hashed: number, total: number) => void): Promise<string> {
  if (file.size <= WHOLE_FILE_MAX) {
    const hex = await computeContentSha256(file);
    onProgress?.(file.size, file.size);
    return hex;
  }
  const hash = new Sha256();
  for (let offset = 0; offset < file.size; offset += HASH_SLICE) {
    const chunk = new Uint8Array(await file.slice(offset, Math.min(file.size, offset + HASH_SLICE)).arrayBuffer());
    hash.update(chunk);
    onProgress?.(Math.min(file.size, offset + HASH_SLICE), file.size);
  }
  return hash.digestHex();
}
