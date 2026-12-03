import { after, NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { canDownloadFile, GUEST_DOWNLOAD_ERROR } from "@/lib/guest-share-rules";
import { isUuid } from "@/lib/assets";
import { SIZE_LIGHTBOX_WIDTH, SIZE_PREVIEW_WIDTH } from "@/lib/download-presets";
import { logDownloadEvent } from "@/lib/download-presets-db";
import { resolveStaffDownload } from "@/lib/staff-download";

export const runtime = "nodejs";

/**
 * Staff download. Viewer and up, as for browsing the approved library; a Guest only for a file
 * shared with them with Full access (batch 10-27b item 3).
 * Restricted assets are refused after `enforceReleaseRestrictions` (photo-release
 * read-time check). PDF accepts Original only. SVG can also use a picture size.
 * `?size=` is a personal size owned by the signed-in person.
 * `?preview=240|1200` returns the same picture without the attachment flag, capped to that
 * width, for the sizes dialog. It runs every check above, is not logged as a download, and
 * the redirect is to a signed URL (the browser never builds Cloudinary URLs).
 * The rules live in `resolveStaffDownload` (lib/staff-download.ts), which AI download links share.
 */
const PREVIEW_WIDTHS = new Set([SIZE_PREVIEW_WIDTH, SIZE_LIGHTBOX_WIDTH]);

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;

  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  // Guests download only a file shared with them with Full access (lib/guest-share-rules.ts).
  if (!canDownloadFile(auth, id)) return NextResponse.json({ error: GUEST_DOWNLOAD_ERROR }, { status: 403 });
  const params = new URL(request.url).searchParams;
  const wantsCustom = params.has("w") || params.has("h") || params.has("fit") || params.has("fmt");
  const previewParam = params.get("preview");
  const previewWidth = previewParam == null ? null : Number(previewParam);
  if (previewWidth != null && !PREVIEW_WIDTHS.has(previewWidth)) {
    return NextResponse.json({ error: "Unknown preview size." }, { status: 400 });
  }

  const result = await resolveStaffDownload(auth, {
    assetId: id,
    preset: params.get("preset"),
    sizeId: params.get("size"),
    custom: wantsCustom
      ? { w: params.get("w"), h: params.get("h"), fit: params.get("fit"), fmt: params.get("fmt") }
      : null,
    crop: params.get("crop"),
    previewWidth,
  });
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });

  const log = result.log;
  if (log) {
    const userEmail = auth.email;
    after(() => {
      void logDownloadEvent({ ...log, userEmail }).catch(() => undefined);
    });
  }
  const response = NextResponse.redirect(new URL(result.url, request.url), 302);
  if (result.kind === "preview") {
    response.headers.set("Cache-Control", "private, max-age=300");
    return response;
  }
  response.headers.set("Cache-Control", "no-store");
  if (result.kind === "original") response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
