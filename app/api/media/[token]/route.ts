import { NextResponse } from "next/server";
import { INLINE_MAX_BYTES, redirect, unavailable } from "@/lib/media-responses";
import { attachmentNameOf, contentTypeForFormat, isIdentityChain, parseCloudinaryChain, parseDeliveryParts } from "@/lib/image-ops";
import { mediaAccess } from "@/lib/media-access";
import { mediaSigningKey } from "@/lib/media-delivery";
import {
  engineCanRead,
  ensureDerivedStored,
  loadEngineSource,
  logEngineFailure,
  openDerived,
  publicIdCandidates,
} from "@/lib/media-engine-server";
import { EngineError } from "@/lib/image-engine";
import { mediaCacheControl } from "@/lib/media-cache";
import { audienceOf, verifyMediaToken } from "@/lib/media-token";
import { presignGet } from "@/lib/r2";
import { serveVideo } from "@/lib/video-media-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
// A cold derivative reads the original (up to 150 MB) from R2 and runs Sharp (PDFs: PDFium) once.
// 300 seconds is the most Vercel's Hobby plan allows (and its default with Fluid compute). Memory
// cannot be raised on Hobby (always 2 GB / 1 vCPU, and vercel.json `functions.memory` is ignored
// there with a build warning), so lib/image-engine.ts admits big jobs by pixel weight instead.
export const maxDuration = 300;

/**
 * A picture or download size from the in-house image engine (lib/media-delivery.ts makes these
 * links). Public in proxy.ts because public share pages use it; the signed token is the
 * capability and it expires (pictures on a page after 6 to 12 hours, redirects after 10 minutes;
 * email-signature logos never, but only while the file stays approved).
 *
 * Opening it: verify the token, load the file version, re-check its state for whoever the link
 * was made for (lib/media-access.ts), then serve the derivative from R2 (made on the first
 * request and kept under `derived/`). A file the engine cannot read, or an engine failure, gets the
 * grey "Image unavailable" picture and a log line; there is no Cloudinary fallback (Cloudinary
 * removal, Nov 2026). Storage keys never appear in a response or a log.
 */

/** The engine cannot make this picture: the placeholder, logged with the asset id only. */
function engineUnavailable(assetId: string, reason: string, error?: unknown): NextResponse {
  logEngineFailure("serve", assetId, error ?? new EngineError(reason));
  return unavailable(410);
}

export async function GET(_request: Request, context: { params: Promise<{ token: string }> }) {
  const { token } = await context.params;
  const key = mediaSigningKey();
  if (!key) return unavailable(404);
  const payload = verifyMediaToken(token, key);
  if (!payload) return unavailable(404);
  const parts = parseDeliveryParts(payload.u);
  if (!parts) return unavailable(404);

  const source = await loadEngineSource(payload.a, publicIdCandidates(parts));
  // Not a version of that asset as stored (should not happen: the token is ours).
  if (!source) return unavailable(404);
  const audience = audienceOf(payload);
  const access = mediaAccess(
    audience,
    { status: source.status, expiredAt: source.expiredAt, restrictionReason: source.restrictionReason, purged: source.purged },
    parts.chain,
  );
  if (!access.ok) return unavailable(access.status);

  // Videos: the original or the 720p preview, played from R2 with Range; pictures of the poster.
  if (parts.resourceType === "video") return serveVideo({ source, parts, payload, audience });

  const attachment = attachmentNameOf(parts.chain);
  // Share and public pictures may sit in Vercel's CDN, never past the token's expiry; staff
  // pictures stay private (lib/media-cache.ts). Downloads are never cached.
  const cacheControl = attachment
    ? "no-store"
    : mediaCacheControl({ audience, expiresAt: payload.x, nowSeconds: Math.floor(Date.now() / 1000) });
  if (!engineCanRead(source)) return engineUnavailable(source.assetId, "engine cannot read this file");

  try {
    if (isIdentityChain(parts.chain)) {
      // The stored original itself (video-less "original" links). Short-lived and never cached.
      const ext = parts.extension ? `.${parts.extension}` : "";
      const url = await presignGet(source.r2Key as string, attachment ? `${attachment}${ext}` : null, 300, {
        inline: !attachment,
        contentType: source.mime,
      });
      return redirect(url, "no-store", "original");
    }
    const job = parseCloudinaryChain(parts.chain, { mime: source.mime, extension: parts.extension });
    if (!job) return engineUnavailable(source.assetId, "unsupported transform");
    if (attachment) {
      // Downloads: a 5-minute R2 link that saves as "<title>-<size>.<ext>", like Cloudinary's fl_attachment.
      const stored = await ensureDerivedStored(source, job);
      const url = await presignGet(stored.key, `${attachment}.${job.format}`, 300, { contentType: contentTypeForFormat(job.format) });
      return redirect(url, "no-store", stored.cache);
    }
    const out = await openDerived(source, job);
    if (out.cache === "miss" && out.bytes.length > INLINE_MAX_BYTES) {
      const url = await presignGet(out.key, null, 300, { inline: true, contentType: out.contentType });
      return redirect(url, "no-store", out.cache);
    }
    const headers = {
      "Content-Type": out.contentType,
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
    // Deleted while this size was being made (lib/live-write.ts): gone, like any deleted file.
    if (error instanceof Error && error.name === "FileDeletedError") return unavailable(410);
    return engineUnavailable(source.assetId, "engine error", error);
  }
}
