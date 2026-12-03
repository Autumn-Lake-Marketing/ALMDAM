import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { hasRole } from "@/lib/auth-rules";
import { can } from "@/lib/access-grant-rules";
import { getAssetForDownload, isUuid } from "@/lib/assets";
import { ensureStoredPixelSize } from "@/lib/cloudinary-dimensions";

export const runtime = "nodejs";

/**
 * Read this file's pixel size, filling it in from Cloudinary when the row has none.
 * Used before the crop editor. Viewers and above. Same visibility as the file page.
 */
export async function POST(_request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("viewer");
  if (auth instanceof NextResponse) return auth;

  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });

  const asset = await getAssetForDownload(id);
  if (!asset) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (
    ((asset.status === "pending" || asset.status === "rejected") && !can(auth, "review_queue")) ||
    (asset.status === "archived" && !hasRole(auth.role, "approver"))
  ) {
    return NextResponse.json({ error: "Not found" }, { status: 404 });
  }

  const filled = await ensureStoredPixelSize({
    id: asset.id,
    publicId: asset.cloudinary_public_id,
    width: asset.width,
    height: asset.height,
    mime: asset.mime_type,
  });
  if ("missing" in filled) {
    if (filled.reason === "unconfigured" || filled.reason === "failed") {
      return NextResponse.json({ error: "The photo size could not be read." }, { status: filled.reason === "unconfigured" ? 503 : 502 });
    }
    return NextResponse.json({ error: "This photo has no size on file." }, { status: 404 });
  }
  return NextResponse.json({ width: filled.width, height: filled.height });
}
