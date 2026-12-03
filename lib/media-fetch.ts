import "server-only";
import { isIdentityChain, parseCloudinaryChain, parseDeliveryParts } from "./image-ops";
import { isCloudinaryHost, type MediaDelivery, type MediaRef } from "./media-delivery";
import { getObjectStream } from "./r2";

export type { MediaDelivery, MediaRef };


/**
 * Server-side read of a delivery URL (ZIPs, embeds, Core, brand templates, AI renditions).
 * Engine files run in-process (made once, then read from R2). Anything the engine cannot make
 * (a type it cannot draw, an original not in R2, an engine error, or no engine configured here)
 * answers 404 and is logged: there is no Cloudinary fallback (Cloudinary removal, Nov 2026).
 * Callers already treat a non-OK answer as "this picture is not available".
 */
export async function fetchMedia(media: MediaDelivery, cloudinaryUrl: string, ref: MediaRef, init?: RequestInit): Promise<Response> {
  // Not a delivery URL at all (a short-lived R2 or Supabase link to a stored original, or local
  // brand art): fetched as it is. A delivery URL never leaves the server.
  if (!parseDeliveryParts(cloudinaryUrl)) {
    // Never Cloudinary, even a URL shape the delivery parser does not know.
    if (isCloudinaryHost(cloudinaryUrl)) return new Response(null, { status: 404 });
    return fetch(cloudinaryUrl, init);
  }
  if (!media.usesEngine(cloudinaryUrl, ref)) return new Response(null, { status: 404 });
  // Loaded only here, so pages that just build links never load Sharp, canvas, or PDFium.
  const [{ derivedBytes, engineCanRead, loadEngineSource, logEngineFailure, publicIdCandidates }, { EngineError }] = await Promise.all([
    import("./media-engine-server"),
    import("./image-engine"),
  ]);
  const parts = parseDeliveryParts(cloudinaryUrl);
  try {
    const source = parts ? await loadEngineSource(ref.assetId as string, publicIdCandidates(parts)) : null;
    if (!parts || !source || source.purged) return new Response(null, { status: 404 });
    // Videos: server reads are pictures of the poster frame (AI apps' "Show me this image", embeds).
    if (parts.resourceType === "video") return await fetchVideoStill(source, parts);
    if (!engineCanRead(source)) {
      logEngineFailure("server read", ref.assetId ?? "", new EngineError("engine cannot read this file"));
      return new Response(null, { status: 404 });
    }
    if (isIdentityChain(parts.chain)) {
      const original = await getObjectStream(source.r2Key as string);
      return new Response(original.body, { status: 200, headers: { "content-type": source.mime, "content-length": String(original.size) } });
    }
    const job = parseCloudinaryChain(parts.chain, { mime: source.mime, extension: parts.extension });
    if (!job) {
      logEngineFailure("server read", ref.assetId ?? "", new EngineError("unsupported transform"));
      return new Response(null, { status: 404 });
    }
    const made = await derivedBytes(source, job);
    return new Response(new Uint8Array(made.bytes), {
      status: 200,
      headers: { "content-type": made.contentType, "content-length": String(made.bytes.length), "x-media-cache": made.cache },
    });
  } catch (error) {
    // Deleted while the copy was being made (lib/live-write.ts): gone, not an engine failure.
    if (error instanceof Error && error.name === "FileDeletedError") return new Response(null, { status: 404 });
    logEngineFailure("server read", ref.assetId ?? "", error);
    return new Response(null, { status: 502 });
  }
}

/** A picture of a video's poster frame (lib/video-media-server.ts); never the video itself. */
async function fetchVideoStill(
  source: import("./media-engine-server").EngineSource,
  parts: NonNullable<ReturnType<typeof parseDeliveryParts>>,
): Promise<Response> {
  const [{ classifyVideoDelivery }, { loadVideoPreview }, { posterOf, videoStillBytes }] = await Promise.all([
    import("./video-media-rules"),
    import("./video-previews"),
    import("./video-media-server"),
  ]);
  const kind = classifyVideoDelivery(parts.chain, parts.extension);
  if (kind?.kind !== "still" || !source.r2Key) return new Response(null, { status: 404 });
  const poster = posterOf(source, await loadVideoPreview(source.r2Key));
  const job = poster ? parseCloudinaryChain(kind.chain, { mime: "image/jpeg", extension: parts.extension }) : null;
  if (!poster || !job) return new Response(null, { status: 404 });
  const made = await videoStillBytes(source, poster, job);
  return new Response(new Uint8Array(made.bytes), {
    status: 200,
    headers: { "content-type": made.contentType, "content-length": String(made.bytes.length), "x-media-cache": made.cache },
  });
}
