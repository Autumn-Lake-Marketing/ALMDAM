import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { libraryFacetCounts } from "@/lib/library";
import { parseLibraryQuery } from "@/lib/library-query";

export const runtime = "nodejs";

/** Filter counts (F9) for the signed-in person. Does not return asset rows. */
export async function GET(request: Request) {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  const query = parseLibraryQuery(new URL(request.url).searchParams);
  const counts = await libraryFacetCounts(query, auth);
  return NextResponse.json(counts, { headers: { "Cache-Control": "private, no-store" } });
}
