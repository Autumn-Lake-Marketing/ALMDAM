import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { actorLabel } from "@/lib/auth-rules";
import { scheduleAiTagging } from "@/lib/ai-tags";
import { getFeatureFlag } from "@/lib/feature-flags";
import { addAssetVersion, AssetNotFoundError, getResubmitTarget, isUuid, parsePixelPair } from "@/lib/assets";
import { fileTooLargeMessage } from "@/lib/large-upload";
import { MAX_ORIGINAL_BYTES, SUPABASE_ORIGINAL_MAX_BYTES } from "@/lib/originals-config";
import { verifyUploadedAsset, type VerifiedUpload } from "@/lib/upload-register";
import { savePosterFromUpload } from "@/lib/video-previews";
import {
  ACCESS_REQUIRED,
  accessCookieName,
  cookieHeaderValue,
  readAccessSession,
} from "@/lib/link-access";
import {
  getOpenUploadLinkByToken,
  LINK_GONE_MESSAGE,
  maxFileBytes,
  mimeAllowed,
} from "@/lib/upload-links";
import { uploadSubmitterCookieName } from "@/lib/upload-submitter";
import { hashUploadSubmitter, submitterOwnsUpload } from "@/lib/upload-submitter-db";

export const runtime = "nodejs";
// Originals up to 512 MB are streamed back from storage and hashed before the version is written.
export const maxDuration = 300;

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const raw = body as {
    cloudinary_public_id?: unknown;
    cloudinary_url?: unknown;
    filename?: unknown;
    mime_type?: unknown;
    file_size_bytes?: unknown;
    uploaded_by?: unknown;
    content_sha256?: unknown;
    upload_link_token?: unknown;
    width?: unknown;
    height?: unknown;
    has_alpha?: unknown;
    original_storage_path?: unknown;
  /** "r2" for new uploads; absent or "supabase" for the older Storage path. */
  original_storage?: unknown;
    original_width?: unknown;
    original_height?: unknown;
    cloudinary_sha256?: unknown;
    /** Videos: a poster frame the browser took (small JPEG data URL; lib/video-previews.ts). */
    video_poster?: unknown;
  };

  const publicId = typeof raw.cloudinary_public_id === "string" ? raw.cloudinary_public_id : "";
  const url = typeof raw.cloudinary_url === "string" ? raw.cloudinary_url : "";
  const filename = typeof raw.filename === "string" ? raw.filename : "";
  const mimeType =
    typeof raw.mime_type === "string" && raw.mime_type ? raw.mime_type : "application/octet-stream";
  const declaredSize = Number(raw.file_size_bytes);
  let uploadedBy =
    typeof raw.uploaded_by === "string" && raw.uploaded_by.trim() ? raw.uploaded_by.trim() : null;
  const token =
    typeof raw.upload_link_token === "string" && raw.upload_link_token.trim()
      ? raw.upload_link_token.trim()
      : "";
  if (token && !(await getFeatureFlag("public_upload_links_enabled"))) {
    return NextResponse.json({ error: "Uploads are turned off." }, { status: 403 });
  }

  const storedOriginal = Boolean(raw.original_storage_path);
  if (!filename || (!storedOriginal && (!url || !publicId))) {
    return NextResponse.json({ error: "Invalid version payload." }, { status: 400 });
  }

  let linkCap = MAX_ORIGINAL_BYTES;
  let actorUserId: string | null = null;
  const link = token ? await getOpenUploadLinkByToken(token) : null;
  if (token) {
    if (!link) return NextResponse.json({ error: LINK_GONE_MESSAGE }, { status: 410 });
    const access = readAccessSession(
      link,
      cookieHeaderValue(request, accessCookieName(link.token)),
    );
    if (!access.granted) {
      return NextResponse.json({ error: ACCESS_REQUIRED }, { status: 403 });
    }
    const target = await getResubmitTarget(id, link.id);
    const owner = target
      ? await submitterOwnsUpload(
          id,
          link.id,
          hashUploadSubmitter(cookieHeaderValue(request, uploadSubmitterCookieName(link.token))),
        )
      : false;
    if (!target || !owner) {
      return NextResponse.json({ error: "This file cannot be replaced on this link." }, { status: 400 });
    }
    if (!mimeAllowed(link, mimeType)) {
      return NextResponse.json({ error: `File "${filename}" is not an allowed type.` }, { status: 400 });
    }
    linkCap = maxFileBytes(link);
  } else {
    const auth = await requireCapability("upload");
    if (auth instanceof NextResponse) return auth;
    uploadedBy = actorLabel(typeof raw.uploaded_by === "string" ? raw.uploaded_by : "", auth.email);
    actorUserId = auth.id;
  }

  // R2 originals go up to 100 GB; Cloudinary and Supabase files keep the 200 MB cap.
  const sizeCap = Math.min(
    linkCap,
    raw.original_storage === "r2" ? MAX_ORIGINAL_BYTES : SUPABASE_ORIGINAL_MAX_BYTES,
  );
  if (!Number.isFinite(declaredSize) || declaredSize < 0 || declaredSize > sizeCap) {
    return NextResponse.json({ error: fileTooLargeMessage(filename, sizeCap) }, { status: 400 });
  }

  let verified: VerifiedUpload;
  try {
    verified = await verifyUploadedAsset({
      publicId,
      url,
      mimeType,
      clientHex: raw.content_sha256,
      cloudinaryHex: raw.cloudinary_sha256,
      originalPath: raw.original_storage_path,
      originalStorage: raw.original_storage,
      declaredSize,
      originalWidth: raw.original_width,
      originalHeight: raw.original_height,
      maxBytes: sizeCap,
      strictMime: Boolean(link),
      filename,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Could not verify content hash.";
    return NextResponse.json({ error: `File "${filename}": ${message}` }, { status: 400 });
  }

  // Approved and restricted files go back to pending for any role, so the new file is not live
  // until it is reviewed. The public-link path only reaches rejected files (getResubmitTarget).
  let result: Awaited<ReturnType<typeof addAssetVersion>>;
  try {
    result = await addAssetVersion(id, {
      cloudinaryPublicId: verified.cloudinaryPublicId,
      cloudinaryUrl: verified.cloudinaryUrl,
      filename,
      mimeType,
      fileSizeBytes: verified.fileSizeBytes,
      uploadedBy,
      contentSha256: verified.contentSha256,
      embeddedMetadata: verified.embedded,
      original: verified.original,
      actorUserId,
      ...(() => {
        // Pixel size and transparency come from the original on the server (a client's numbers only fill a gap).
        const pixels = parsePixelPair(verified.pixels?.width, verified.pixels?.height) ?? parsePixelPair(raw.width, raw.height);
        const hasAlpha =
          verified.pixels?.hasAlpha ?? (raw.has_alpha === true ? true : raw.has_alpha === false ? false : null);
        return {
          ...(pixels ? { width: pixels.width, height: pixels.height } : {}),
          ...(hasAlpha == null ? {} : { hasAlpha }),
        };
      })(),
    });
  } catch (e) {
    if (e instanceof AssetNotFoundError || (e instanceof Error && e.name === "AssetNotFoundError")) {
      return NextResponse.json({ error: "Not found" }, { status: 404 });
    }
    throw e;
  }

  await savePosterFromUpload({ assetId: id, mime: mimeType, original: verified.original, poster: raw.video_poster });
  if (verified.cloudinaryUrl) {
    scheduleAiTagging([{ assetId: id, cloudinaryPublicId: verified.cloudinaryPublicId, mimeType }]);
  }
  return NextResponse.json({ ok: true, status: result.status, needsReview: result.needsReview });
}
