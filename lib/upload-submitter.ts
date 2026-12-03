/**
 * Per-browser submitter key for public upload links (`/u/[token]`). The browser keeps a random
 * key in an httpOnly cookie scoped by name to one link. The database stores only a keyed hash
 * of it (`assets.upload_submitter_hash`), so the upload page can list a visitor's own files
 * that need changes without showing anyone else's.
 */
import { createHash, randomBytes } from "node:crypto";

/** 180 days. */
export const UPLOAD_SUBMITTER_MAX_AGE = 180 * 24 * 60 * 60;

const KEY_RE = /^[A-Za-z0-9_-]{43}$/;

export function uploadSubmitterCookieName(token: string): string {
  const h = createHash("sha256").update(`upload-submitter:${token}`).digest("hex").slice(0, 16);
  return `almdam_us_${h}`;
}

/** 32 random bytes, base64url (43 characters). */
export function newUploadSubmitterKey(): string {
  return randomBytes(32).toString("base64url");
}

export function isUploadSubmitterKey(value: unknown): value is string {
  return typeof value === "string" && KEY_RE.test(value);
}

/** What gets hashed (with the server secret). Versioned so the scheme can change later. */
export function uploadSubmitterHashInput(key: string): string {
  return `upload-submitter:v1:${key}`;
}

export function uploadSubmitterCookieOptions(production: boolean): {
  httpOnly: true;
  sameSite: "lax";
  secure: boolean;
  path: "/";
  maxAge: number;
} {
  return { httpOnly: true, sameSite: "lax", secure: production, path: "/", maxAge: UPLOAD_SUBMITTER_MAX_AGE };
}

/** Keep the existing key when it is well formed; otherwise mint one. `issued` says a cookie must be set. */
export function resolveUploadSubmitterKey(existing: string | undefined | null): { key: string; issued: boolean } {
  if (isUploadSubmitterKey(existing)) return { key: existing, issued: false };
  return { key: newUploadSubmitterKey(), issued: true };
}

/** Files that the public upload page may show in its shared gallery. */
export function isUploadGalleryAssetEligible(asset: { status: string; expired_at?: string | null }): boolean {
  return asset.status === "approved" && !asset.expired_at;
}

/** Duplicate match for an anonymous upload-link visitor: no image URL, no public id, no size. */
export function anonymousDuplicateMatch<
  T extends { id: string; filename: string; mime_type: string; status: string; kind: string },
>(match: T): Pick<T, "id" | "filename" | "mime_type" | "status" | "kind"> & { cloudinary_url: ""; file_size_bytes: 0 } {
  return {
    id: match.id,
    filename: match.filename,
    mime_type: match.mime_type,
    status: match.status,
    kind: match.kind,
    cloudinary_url: "",
    file_size_bytes: 0,
  };
}
