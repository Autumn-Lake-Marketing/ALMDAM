import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { applyReview, getAsset, isUuid } from "@/lib/assets";
import { renameFile } from "@/lib/file-rename-rules";

export const runtime = "nodejs";

/**
 * Edit labels (facilities and tags) and the file name: Edit tags (Approvers and Admins by default,
 * or an access grant). The name keeps the uploaded extension (lib/file-rename-rules.ts); a rename is
 * written to Activity as `asset.rename`, without the names.
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireCapability("edit_tags");
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const existing = await getAsset(id);
  if (!existing) return NextResponse.json({ error: "Not found" }, { status: 404 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const { facility_ids, tags, filename } = body as { facility_ids?: unknown; tags?: string[]; filename?: unknown };
  const hasFacility = Object.prototype.hasOwnProperty.call(body, "facility_ids");
  const hasTags = Object.prototype.hasOwnProperty.call(body, "tags");
  const hasFilename = Object.prototype.hasOwnProperty.call(body, "filename");
  if (!hasFacility && !hasTags && !hasFilename) {
    return NextResponse.json({ error: "Provide facility_ids, tags, and/or filename" }, { status: 400 });
  }

  if (hasFacility && !Array.isArray(facility_ids)) {
    return NextResponse.json({ error: "facility_ids must be an array" }, { status: 400 });
  }
  const facilityIds = hasFacility
    ? (facility_ids as unknown[]).map((id) => String(id).trim()).filter((id) => id && id !== "null")
    : undefined;
  const parsedTags = hasTags
    ? Array.isArray(tags)
      ? tags.map((t) => String(t).trim()).filter(Boolean)
      : []
    : undefined;
  let newName: string | undefined;
  if (hasFilename) {
    const renamed = renameFile(filename, existing.filename);
    if (!renamed.ok) return NextResponse.json({ error: renamed.error }, { status: 400 });
    if (renamed.changed) newName = renamed.filename;
  }

  await applyReview(id, { facilityIds, tags: parsedTags, filename: newName, actor: auth.email, actorUserId: auth.id });
  return NextResponse.json({ ok: true, ...(newName ? { filename: newName } : {}) });
}
