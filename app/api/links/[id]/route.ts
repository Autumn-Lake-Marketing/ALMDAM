import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { getFeatureFlag } from "@/lib/feature-flags";
import { isUuid } from "@/lib/assets";
import { buildAuditSummary, logAudit } from "@/lib/audit";
import { keepHiddenLinkCollections, uploadLinkCollectionsRefusal } from "@/lib/collection-access";
import {
  accessFieldsError,
  getUploadLink,
  parseUploadLinkBody,
  requireCreatorAudit,
  isLinkMigrationRefusal,
  updateUploadLink,
} from "@/lib/upload-links";

export const runtime = "nodejs";

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  if (!(await getFeatureFlag("public_upload_links_enabled"))) {
    return NextResponse.json({ error: "Uploads are turned off." }, { status: 403 });
  }
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Unknown link." }, { status: 404 });

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseUploadLinkBody(body, true);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const existing = await getUploadLink(id);
  if (!existing) return NextResponse.json({ error: "Unknown link." }, { status: 404 });
  const accessError = accessFieldsError(parsed.input, existing);
  if (accessError) return NextResponse.json({ error: accessError }, { status: 400 });
  // Collections the link already sends files to may stay; new ones must be ones this person may add files to.
  if (parsed.input.collectionIds) {
    const existingIds = existing.collections.map((collection) => collection.id);
    const collectionError = await uploadLinkCollectionsRefusal(auth, parsed.input.collectionIds, existingIds);
    if (collectionError) return NextResponse.json({ error: collectionError }, { status: 403 });
    // Collections this person cannot see were never in their form: they stay on the link.
    parsed.input.collectionIds = await keepHiddenLinkCollections(auth, parsed.input.collectionIds, existingIds);
  }
  let link;
  try {
    link = await updateUploadLink(id, parsed.input);
  } catch (error) {
    if (isLinkMigrationRefusal(error)) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    throw error;
  }
  if (!link) return NextResponse.json({ error: "Unknown link." }, { status: 404 });
  const action = existing.active && !link.active ? "upload_link.revoke" : "upload_link.edit";
  const creatorChange = requireCreatorAudit(existing.require_creator, link.require_creator);
  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action,
    entityType: "upload_link",
    entityId: id,
    summary: buildAuditSummary({ action, actorEmail: auth.email, detail: creatorChange?.detail }),
    ...(creatorChange ? { before: creatorChange.before, after: creatorChange.after } : {}),
  });
  return NextResponse.json({ ok: true, link });
}
