import { hashFileContents, WHOLE_FILE_MAX } from "@/app/components/fileHashCore";
import { hashInWorker } from "@/app/components/uploadWorkerClient";

/**
 * SHA-256 of a picked file for duplicate checks and upload verification (fileHashCore.ts). The
 * work runs in the upload worker so the tab never freezes while a big file is hashed (Nov 12
 * speed list, item 8); on the page when a worker cannot start. A big file's result is remembered
 * for that file (name, size, and modified time) so a retry or resume does not hash it again.
 */

const CACHE = "almdam:hash:v1";
const CACHE_MAX = 40;

function cacheId(file: File): string {
  return `${file.name}\u0000${file.size}\u0000${file.lastModified}`;
}

function readCache(): Record<string, { hex: string; at: number }> {
  try {
    return JSON.parse(window.localStorage.getItem(CACHE) ?? "{}") as Record<string, { hex: string; at: number }>;
  } catch {
    return {};
  }
}

function remember(file: File, hex: string): void {
  try {
    const cache = readCache();
    cache[cacheId(file)] = { hex, at: Date.now() };
    const entries = Object.entries(cache).sort((a, b) => b[1].at - a[1].at).slice(0, CACHE_MAX);
    window.localStorage.setItem(CACHE, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // Not remembered; the file is hashed again next time.
  }
}

export async function hashFile(file: File, onProgress?: (hashed: number, total: number) => void): Promise<string> {
  const big = file.size > WHOLE_FILE_MAX;
  const cached = big && typeof window !== "undefined" ? readCache()[cacheId(file)] : undefined;
  if (cached && /^[0-9a-f]{64}$/.test(cached.hex)) {
    onProgress?.(file.size, file.size);
    return cached.hex;
  }
  const hex = (await hashInWorker(file, onProgress)) ?? (await hashFileContents(file, onProgress));
  if (big) remember(file, hex);
  return hex;
}
