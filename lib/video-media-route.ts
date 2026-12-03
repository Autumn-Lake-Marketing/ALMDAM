import "server-only";
import { NextResponse } from "next/server";
import { EngineError } from "./image-engine";
import { attachmentNameOf, contentTypeForFormat, parseCloudinaryChain, type DeliveryParts } from "./image-ops";
import { mediaCacheControl } from "./media-cache";
import { logEngineFailure, type EngineSource } from "./media-engine-server";
import { INLINE_MAX_BYTES, redirect, unavailable } from "./media-responses";
import type { MediaAudience, MediaTokenPayload } from "./media-token";
import { presignGet } from "./r2";
import { ensureVideoStillStored, openVideoStill, posterOf, previewOf } from "./video-media-server";
import { classifyVideoDelivery, isVideoMime, videoPlaySeconds } from "./video-media-rules";
import { loadVideoPreview } from "./video-previews";

/**
 * `/api/media/<token>` for a video (Cloudinary removal, part C). The route already verified the
 * token and re-checked who may see the file (lib/media-access.ts). Here:
 * - the original (play, or save as Original with `fl_attachment`) and the 720p preview are a
 *   302 to a presigned R2 GET. R2 answers Range requests with 206, so the player seeks without
 *   the bytes passing through a Vercel function. A play link's R2 URL lasts at most 15 minutes
 *   (never past the page's own link), so a file that may no longer be played stops within 15
 *   minutes; the player asks the page's link again when it runs out (app/components/VideoPlayer.tsx).
 * - pictures (grid, detail, the protected mark, …) are made by the image engine from the poster
 *   frame and kept in R2, exactly like a picture's sizes.
 * Nothing here calls Cloudinary. Keys never appear in a response or a log.
 */
export async function serveVideo(input: {
  source: EngineSource;
  parts: DeliveryParts;
  payload: MediaTokenPayload;
  audience: MediaAudience;
}): Promise<NextResponse> {
  const { source, parts, payload, audience } = input;
  if (!isVideoMime(source.mime) || !source.r2Key) return unavailable(404);
  const kind = classifyVideoDelivery(parts.chain, parts.extension);
  if (!kind) {
    logEngineFailure("serve", source.assetId, new EngineError("unsupported video transform"));
    return unavailable(410);
  }
  const attachment = attachmentNameOf(parts.chain);
  const nowSeconds = Math.floor(Date.now() / 1000);
  try {
    if (kind.kind === "original") {
      const ext = parts.extension ? `.${parts.extension}` : "";
      const ttl = attachment ? 300 : videoPlaySeconds(payload.x, nowSeconds);
      const url = await presignGet(source.r2Key, attachment ? `${attachment}${ext}` : null, ttl, {
        inline: !attachment,
        contentType: source.mime,
        ...(attachment ? {} : { cacheControl: `private, max-age=${ttl}` }),
      });
      return redirect(url, "no-store", "original");
    }
    const row = await loadVideoPreview(source.r2Key);
    if (kind.kind === "preview") {
      const key = previewOf(source, row);
      if (!key) return unavailable(404);
      const ttl = videoPlaySeconds(payload.x, nowSeconds);
      const url = await presignGet(key, null, ttl, { inline: true, contentType: "video/mp4", cacheControl: `private, max-age=${ttl}` });
      return redirect(url, "no-store", "preview");
    }
    const poster = posterOf(source, row);
    if (!poster) return unavailable(404);
    const job = parseCloudinaryChain(kind.chain, { mime: "image/jpeg", extension: parts.extension });
    if (!job) {
      logEngineFailure("serve", source.assetId, new EngineError("unsupported transform"));
      return unavailable(410);
    }
    if (attachment) {
      const stored = await ensureVideoStillStored(source, poster, job);
      const url = await presignGet(stored.key, `${attachment}.${job.format}`, 300, { contentType: contentTypeForFormat(job.format) });
      return redirect(url, "no-store", stored.cache);
    }
    const cacheControl = mediaCacheControl({ audience, expiresAt: payload.x, nowSeconds });
    const out = await openVideoStill(source, poster, job);
    const contentType = out.contentType ?? contentTypeForFormat(job.format);
    if (out.cache === "miss" && out.bytes.length > INLINE_MAX_BYTES) {
      const url = await presignGet(out.key, null, 300, { inline: true, contentType });
      return redirect(url, "no-store", out.cache);
    }
    const headers: Record<string, string> = {
      "Content-Type": contentType,
      "Cache-Control": cacheControl,
      "Content-Disposition": "inline",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Media-Cache": out.cache,
    };
    if (out.cache === "hit") {
      return new NextResponse(out.body, { status: 200, headers: { ...headers, ...(out.size ? { "Content-Length": String(out.size) } : {}) } });
    }
    return new NextResponse(new Uint8Array(out.bytes), { status: 200, headers: { ...headers, "Content-Length": String(out.bytes.length) } });
  } catch (error) {
    if (error instanceof Error && error.name === "FileDeletedError") return unavailable(410);
    logEngineFailure("serve", source.assetId, error);
    return unavailable(410);
  }
}
