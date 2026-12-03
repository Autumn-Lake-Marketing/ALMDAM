/**
 * R2 keys of a video's copies (Cloudinary removal, part C). Server only (node:crypto). Every key
 * sits under the original's `derived/<source hash>/` prefix, so deleting the file
 * (lib/rejected-purge-db.ts deleteTarget, sweepDeletedFileCopies) removes the preview, every
 * poster, and every picture made from a poster with its other engine copies. Hashes only, never a
 * filename.
 */

import { createHash } from "node:crypto";
import { canonicalJob, sourceHash, type ImageJob } from "./image-ops";
import { BROWSER_POSTER_MAX_BYTES } from "./video-media-rules";

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

const REV_RE = /^[0-9a-f-]{8,64}$/;

/** The preview MP4 of one original, for one worker lease (`rev`). */
export function videoPreviewKey(originalKey: string, rev: string): string {
  if (!REV_RE.test(rev)) throw new Error("Invalid preview revision.");
  return `derived/${sourceHash(originalKey)}/${sha256(`video-preview:v1:${rev}`)}.mp4`;
}

/** One poster frame of one original (`rev` changes with every new poster). */
export function videoPosterKey(originalKey: string, rev: string): string {
  if (!REV_RE.test(rev)) throw new Error("Invalid poster revision.");
  return `derived/${sourceHash(originalKey)}/${sha256(`video-poster:v1:${rev}`)}.jpg`;
}

/**
 * A picture made from one poster: same prefix as the original's other copies, and the poster's
 * revision is in the hash, so a newer poster never serves a size made from an older one.
 */
export function videoStillKey(originalKey: string, posterRev: string, job: ImageJob): string {
  if (!REV_RE.test(posterRev)) throw new Error("Invalid poster revision.");
  return `derived/${sourceHash(originalKey)}/${sha256(`video-still:v1:${posterRev}:${canonicalJob(job)}`)}.${job.format}`;
}

/** Whether `key` is one of this original's copies (a stored row is never trusted blindly). */
export function belongsToOriginal(key: string | null | undefined, originalKey: string): key is string {
  return typeof key === "string" && key.startsWith(`derived/${sourceHash(originalKey)}/`);
}

/** `data:image/jpeg;base64,…` (or PNG/WebP) from the browser → bytes, or null when it is not one or too big. */
export function parsePosterDataUrl(value: unknown): Buffer | null {
  if (typeof value !== "string" || value.length > Math.ceil((BROWSER_POSTER_MAX_BYTES * 4) / 3) + 64) return null;
  const match = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match) return null;
  const bytes = Buffer.from(match[1], "base64");
  if (bytes.length === 0 || bytes.length > BROWSER_POSTER_MAX_BYTES) return null;
  return bytes;
}
