import { NextResponse } from "next/server";
import { requireCollectionsAccess } from "@/lib/auth";
import { zipCollection } from "@/lib/collections";
import { collectionAccessFor } from "@/lib/collection-guard";

export const runtime = "nodejs";
// Streams files of up to 200 MB each; originals bigger than that are listed, not zipped.
export const maxDuration = 300;

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireCollectionsAccess();
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  // Anyone who may open the collection and download (Viewer level is enough; a Guest needs Full access).
  const allowed = await collectionAccessFor(auth, id, "download");
  if (allowed instanceof NextResponse) return allowed;
  const zip = await zipCollection(id, { audience: "staff", origin: new URL(request.url).origin });
  if (!zip) return NextResponse.json({ error: "Unknown collection." }, { status: 404 });
  return new NextResponse(zip.stream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${zip.filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
