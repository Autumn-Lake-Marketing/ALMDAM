import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { enforceAssetExpiry } from "@/lib/asset-expiry";
import { getAsset, isUuid } from "@/lib/assets";
import { pictureRoleFor } from "@/lib/access-grant-rules";
import { mediaDelivery } from "@/lib/media-delivery";
import { pdfPagesForClient } from "@/lib/media-server";
import { canOpenFile } from "@/lib/mcp-vision-rules";
import { isPagedPdf, PDF_PAGES_SHOWN, shownPdfPages, pagesInWindow, parsePdfWindow } from "@/lib/pdf-pages-rules";
import { pdfPageCountFor } from "@/lib/pdf-source";
import { enforceReleaseRestrictions } from "@/lib/photo-releases";
import { parsePurgedAt } from "@/lib/rejected-purge";

export const runtime = "nodejs";
// Counting pages reads the original (up to 80 MB) once per version and instance.
export const maxDuration = 60;

/**
 * Every page of a PDF for the file page (Oct 27, 2026, item 10): how many pages it has and a
 * signed preview and zoom picture for each (the first 200). The same people who may open the file
 * page get it, and each page is clean or watermarked exactly as the file's own picture is for them.
 * Unknown files, files this person cannot open, and files that are not PDFs answer 404 alike.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  const notFound = () => NextResponse.json({ error: "Not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
  if (!isUuid(id)) return notFound();
  await Promise.all([enforceAssetExpiry({ assetIds: [id] }), enforceReleaseRestrictions({ assetIds: [id] })]);
  const asset = await getAsset(id);
  if (!asset || !canOpenFile(asset.status, auth, asset.id) || parsePurgedAt(asset.purged_at)) return notFound();
  if (!isPagedPdf(asset.mime_type, asset.filename)) return notFound();
  const count = await pdfPageCountFor(asset.id);
  const media = await mediaDelivery({ assetIds: [asset.id] });
  // The one decision: which role this person sees this file's picture as. Clean pages (preview
  // and full size) only when that role sees the file clean; otherwise every page is the marked one.
  // The full-screen viewer draws nothing but these URLs.
  const pictureRole = pictureRoleFor(auth, asset.id);
  // `from` / `limit` ask for one window of pages (the file page pages through them as the reader
  // gets near); without them, every page offered (up to 200), as before.
  const url = new URL(request.url);
  const offered = shownPdfPages(count);
  const window = parsePdfWindow({ from: url.searchParams.get("from"), limit: url.searchParams.get("limit") });
  const pages = pdfPagesForClient(pictureRole, asset, pagesInWindow(offered, window), media);
  return NextResponse.json(
    {
      // Null when the server could not read the PDF: page 1 only, as before.
      count,
      shown: count == null ? pages.length : offered.length,
      from: window?.from ?? 1,
      capped: count != null && count > PDF_PAGES_SHOWN,
      pages,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}
