import { NextResponse } from "next/server";
import { requireCollectionsAccess } from "@/lib/auth";
import { collectionAccessFor } from "@/lib/collection-guard";
import {
  CollectionAccessNotReadyError,
  getCollectionAccessState,
  setCollectionFacility,
  setCollectionMember,
  setCollectionVisibility,
  type AccessChangeResult,
} from "@/lib/collection-access";
import { isCollectionLevel, isCollectionVisibility } from "@/lib/collection-access-rules";

export const runtime = "nodejs";

/**
 * Who can see one collection (Collections → Edit → Access). Admins only: they see and change every
 * collection (lib/collection-access-rules.ts, `manage`); anyone else gets 403, or 404 for a
 * collection they may not see.
 */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireCollectionsAccess();
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  const allowed = await collectionAccessFor(auth, id, "manage");
  if (allowed instanceof NextResponse) return allowed;
  const state = await getCollectionAccessState(id);
  if (!state) return NextResponse.json({ error: "Unknown collection." }, { status: 404 });
  return NextResponse.json({ access: state }, { headers: { "Cache-Control": "no-store, private" } });
}

/**
 * One change: `{ action: "visibility", visibility: "everyone" | "members" }`,
 * `{ action: "person", user_id, level: "viewer" | "full" | "none" }` (none removes them), or
 * `{ action: "facility", facility_id, level: "viewer" | "none" }`. Each is logged (collection access
 * log and Activity) and applies on the person's next click.
 */
export async function POST(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireCollectionsAccess();
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  const allowed = await collectionAccessFor(auth, id, "manage");
  if (allowed instanceof NextResponse) return allowed;
  let body: Record<string, unknown>;
  try {
    const parsed = (await request.json()) as unknown;
    body = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const actor = { id: auth.id, email: auth.email };
  let result: AccessChangeResult;
  try {
    if (body.action === "visibility") {
      if (!isCollectionVisibility(body.visibility)) {
        return NextResponse.json({ error: "Choose who can see this collection." }, { status: 400 });
      }
      result = await setCollectionVisibility({ collectionId: id, visibility: body.visibility, actor });
    } else if (body.action === "person") {
      const level = body.level === "none" ? "none" : isCollectionLevel(body.level) ? body.level : null;
      if (!level || typeof body.user_id !== "string") {
        return NextResponse.json({ error: "Choose a person and Viewer or Full access." }, { status: 400 });
      }
      result = await setCollectionMember({ collectionId: id, userId: body.user_id, level, actor });
    } else if (body.action === "facility") {
      const level = body.level === "none" ? "none" : body.level === "viewer" ? "viewer" : null;
      if (!level || typeof body.facility_id !== "string") {
        return NextResponse.json({ error: "Choose a facility." }, { status: 400 });
      }
      result = await setCollectionFacility({ collectionId: id, facilityId: body.facility_id, level, actor });
    } else {
      return NextResponse.json({ error: "Unknown change." }, { status: 400 });
    }
  } catch (error) {
    if (error instanceof CollectionAccessNotReadyError) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    throw error;
  }
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
  return NextResponse.json({ ok: true, changed: result.changed, message: result.changed ? result.words : "Nothing changed." });
}
