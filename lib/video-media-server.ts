import "server-only";
import { EngineError, runImageJob } from "./image-engine";
import { ensureDerived, type ImageJob } from "./image-ops";
import { guardedDerivedStore, type EngineSource } from "./media-engine-server";
import { getDerivedStream, readObjectBytes } from "./r2";
import { belongsToOriginal, videoStillKey } from "./video-keys";
import { VIDEO_POSTER_MAX_BYTES } from "./video-media-rules";
import type { VideoPreviewRow } from "./video-previews";

/**
 * Pictures of a video (Cloudinary removal, part C): every size, crop, and mark the app asks of a
 * video is made by the image engine from the version's poster frame in R2, and kept under the
 * original's `derived/` prefix (lib/video-keys.ts videoStillKey), so deleting the file removes
 * them. The caller has already checked who may see the picture (lib/media-access.ts). Keys never
 * leave this module.
 */

/** The poster this row names, when it is one of this original's copies. */
export function posterOf(source: EngineSource, row: VideoPreviewRow | null): { key: string; rev: string } | null {
  if (!source.r2Key || !row?.poster_key || !row.poster_rev) return null;
  if (!belongsToOriginal(row.poster_key, source.r2Key)) return null;
  return { key: row.poster_key, rev: row.poster_rev };
}

/** The preview MP4 this row names, when it is one of this original's copies. */
export function previewOf(source: EngineSource, row: VideoPreviewRow | null): string | null {
  if (!source.r2Key || !row?.preview_key || row.status !== "ready") return null;
  return belongsToOriginal(row.preview_key, source.r2Key) ? row.preview_key : null;
}

function stillKey(source: EngineSource, poster: { rev: string }, job: ImageJob): string {
  if (!source.r2Key) throw new EngineError("This file has no original in R2.");
  return videoStillKey(source.r2Key, poster.rev, job);
}

async function produce(poster: { key: string }, job: ImageJob): Promise<{ bytes: Buffer; contentType: string }> {
  const input = await readObjectBytes(poster.key, VIDEO_POSTER_MAX_BYTES);
  const out = await runImageJob(input, "image/jpeg", job);
  return { bytes: out.bytes, contentType: out.contentType };
}

/** For the media route: a stored picture as a stream (hit), or the bytes just made (miss). */
export async function openVideoStill(
  source: EngineSource,
  poster: { key: string; rev: string },
  job: ImageJob,
): Promise<
  | { cache: "hit"; key: string; body: ReadableStream<Uint8Array>; size: number; contentType: string | null }
  | { cache: "miss"; key: string; bytes: Buffer; contentType: string }
> {
  const key = stillKey(source, poster, job);
  const found = await getDerivedStream(key);
  if (found) return { cache: "hit", key, body: found.body, size: found.size, contentType: found.contentType };
  const made = await ensureDerived(guardedDerivedStore(source.assetId), key, () => produce(poster, job));
  return { cache: "miss", key, bytes: made.bytes, contentType: made.contentType };
}

/** Server reads (AI apps' "Show me this image", embeds): the picture's bytes, made once. */
export async function videoStillBytes(
  source: EngineSource,
  poster: { key: string; rev: string },
  job: ImageJob,
): Promise<{ bytes: Buffer; contentType: string; cache: "hit" | "miss" }> {
  return ensureDerived(guardedDerivedStore(source.assetId), stillKey(source, poster, job), () => produce(poster, job));
}

/** Make sure the picture is in R2 (a download redirects to it); returns its key. */
export async function ensureVideoStillStored(
  source: EngineSource,
  poster: { key: string; rev: string },
  job: ImageJob,
): Promise<{ key: string; cache: "hit" | "miss" }> {
  const key = stillKey(source, poster, job);
  const made = await ensureDerived(guardedDerivedStore(source.assetId), key, () => produce(poster, job));
  return { key, cache: made.cache };
}
