import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { getFeatureFlag } from "@/lib/feature-flags";
import { buildAuditSummary, logAudit } from "@/lib/audit";
import { uploadLinkCollectionsRefusal } from "@/lib/collection-access";
import {
  accessFieldsError,
  completeUploadLinkInput,
  createUploadLink,
  parseUploadLinkBody,
  requireCreatorAudit,
  isLinkMigrationRefusal,
} from "@/lib/upload-links";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const auth = await requireRole("approver");
  if (auth instanceof NextResponse) return auth;
  if (!(await getFeatureFlag("public_upload_links_enabled"))) {
    return NextResponse.json({ error: "Uploads are turned off." }, { status: 403 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseUploadLinkBody(body, false);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const accessError = accessFieldsError(parsed.input);
  if (accessError) return NextResponse.json({ error: accessError }, { status: 400 });
  // Files from the link go into these collections: only ones this person may add files to.
  const collectionError = await uploadLinkCollectionsRefusal(auth, parsed.input.collectionIds ?? []);
  if (collectionError) return NextResponse.json({ error: collectionError }, { status: 403 });
  let link;
  try {
    link = await createUploadLink(completeUploadLinkInput(parsed.input));
  } catch (error) {
    if (isLinkMigrationRefusal(error)) {
      return NextResponse.json({ error: error.message }, { status: 409 });
    }
    throw error;
  }
  const creatorChange = requireCreatorAudit(null, link.require_creator);
  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action: "upload_link.create",
    entityType: "upload_link",
    entityId: link.id,
    summary: buildAuditSummary({ action: "upload_link.create", actorEmail: auth.email, detail: creatorChange?.detail }),
    ...(creatorChange ? { after: creatorChange.after } : {}),
  });
  return NextResponse.json({ ok: true, id: link.id, token: link.token, link });
}
