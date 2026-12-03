import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { getAsset, isUuid } from "@/lib/assets";
import { canChangeCreators, CREATORS_REVIEWERS_ONLY, parseCreatorList } from "@/lib/creator-rules";
import { CreatorError, replaceAssetCreators } from "@/lib/creators";

export const runtime = "nodejs";

/**
 * Change who made a file after upload (`canChangeCreators`): Approvers and Admins, and the person
 * asked to review this file while the request is open. Contributors (even on their own uploads),
 * Viewers, and Guests get 403. Body:
 * `{ creators: [{ user_id } | { name } | { name, email } | "Name <email>", …] }`, at least one.
 * Written to Activity as `asset.metadata_edit` ("creators changed").
 */
export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  if (!canChangeCreators(auth, id)) return NextResponse.json({ error: CREATORS_REVIEWERS_ONLY }, { status: 403 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseCreatorList((body as { creators?: unknown } | null)?.creators);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  const existing = await getAsset(id);
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });
  try {
    const creators = await replaceAssetCreators(id, parsed.creators, { id: auth.id, email: auth.email });
    return NextResponse.json({ ok: true, creators });
  } catch (error) {
    if (error instanceof CreatorError) return NextResponse.json({ error: error.message }, { status: 400 });
    throw error;
  }
}
