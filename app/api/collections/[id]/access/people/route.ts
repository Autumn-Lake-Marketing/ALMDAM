import { NextResponse } from "next/server";
import { requireCollectionsAccess } from "@/lib/auth";
import { collectionAccessFor } from "@/lib/collection-guard";
import { searchPeopleForCollection } from "@/lib/collection-access";

export const runtime = "nodejs";

/**
 * People an admin can add to this collection, by display name or email (active, not Guests). Admins
 * only, like the rest of the Access panel.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireCollectionsAccess();
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  const allowed = await collectionAccessFor(auth, id, "manage");
  if (allowed instanceof NextResponse) return allowed;
  const q = new URL(request.url).searchParams.get("q") ?? "";
  const people = await searchPeopleForCollection(q, id);
  return NextResponse.json({ people }, { headers: { "Cache-Control": "no-store, private" } });
}
