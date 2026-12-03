/** Lowercase hex SHA-256 of file bytes. Shared by browser (Web Crypto) and server. */

import type { MediaUrls } from "./media";

export type DuplicateMatchKind = "hash" | "filename";

export type DuplicateMatch = {
  id: string;
  filename: string;
  cloudinary_url: string;
  mime_type: string;
  file_size_bytes: number;
  status: "pending" | "approved" | "restricted" | "rejected" | "archived";
  kind: DuplicateMatchKind;
  /** Signed display URLs (staff only). Outside upload links get none. */
  media?: MediaUrls;
};

export const SHA256_HEX_RE = /^[0-9a-f]{64}$/;

export function isSha256Hex(value: string): boolean {
  return SHA256_HEX_RE.test(value);
}

export function asSha256Hex(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const hex = value.trim().toLowerCase();
  return isSha256Hex(hex) ? hex : null;
}

export async function computeContentSha256(source: Blob | ArrayBuffer): Promise<string> {
  const buf = source instanceof Blob ? await source.arrayBuffer() : source;
  const digest = await crypto.subtle.digest("SHA-256", buf);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function sha256Matches(expected: string, actual: string): boolean {
  if (expected.length !== 64 || actual.length !== 64) return false;
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= expected.charCodeAt(i) ^ actual.charCodeAt(i);
  return diff === 0;
}
