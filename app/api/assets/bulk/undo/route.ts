import { NextResponse } from "next/server";
import { requireRole } from "@/lib/auth";
import { hasRole } from "@/lib/auth-rules";
import { can } from "@/lib/access-grant-rules";
import { isUuid } from "@/lib/assets";
import { canUndoBatch, undoBulkBatch, type UndoableAction } from "@/lib/bulk-undo";
import { getFeatureFlag } from "@/lib/feature-flags";
import { db } from "@/lib/db";
import { collectionRightsById } from "@/lib/collection-access";

export const runtime = "nodejs";

export async function POST(request: Request) {
  if (!(await getFeatureFlag("bulk_undo_enabled"))) {
    return NextResponse.json({ error: "Undo is turned off." }, { status: 403 });
  }
  const auth = await requireRole("guest");
  if (auth instanceof NextResponse) return auth;
  // Someone who can make no bulk change at all cannot undo one (Contributors and up, or Edit tags).
  if (!hasRole(auth.role, "contributor") && !can(auth, "edit_tags")) {
    return NextResponse.json({ error: "You do not have access to that." }, { status: 403 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const batchId = typeof (body as { batch_id?: unknown }).batch_id === "string"
    ? (body as { batch_id: string }).batch_id.trim()
    : "";
  if (!isUuid(batchId)) {
    return NextResponse.json({ error: "batch_id is required." }, { status: 400 });
  }

  try {
    const peek = await db().query<{ action: string }>(
      `select action from asset_library.audit_log
        where batch_id = $1::uuid
          and action = any($2::text[])
        limit 1`,
      [batchId, ["bulk.add_tags", "bulk.remove_tags", "bulk.archive", "bulk.add_to_collection"]],
    );
    const action = peek.rows[0]?.action as UndoableAction | undefined;
    if (action && !canUndoBatch(action, auth)) {
      return NextResponse.json({ error: "You do not have access to that." }, { status: 403 });
    }
    // Undoing a collection add removes files from that collection: only while the person may
    // still add files to it (an admin may have changed their access since).
    if (action === "bulk.add_to_collection") {
      const { rows } = await db().query<{ collection_id: string | null }>(
        `select distinct before->>'collection_id' as collection_id
           from asset_library.audit_log
          where batch_id = $1::uuid and action = 'bulk.add_to_collection'`,
        [batchId],
      );
      for (const row of rows) {
        if (!row.collection_id) continue;
        const found = await collectionRightsById(auth, row.collection_id);
        if (found && !found.rights.addFiles) {
          return NextResponse.json({ error: "You can no longer change that collection." }, { status: 403 });
        }
      }
    }
    const outcome = await undoBulkBatch({
      batchId,
      requesterEmail: auth.email,
      requesterId: auth.id,
      requesterIsAdmin: hasRole(auth.role, "admin"),
    });
    if (outcome.status !== 200) {
      return NextResponse.json({ error: outcome.error, ...outcome.result }, { status: outcome.status });
    }
    return NextResponse.json(outcome.result);
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
    if (code === "42P01") {
      return NextResponse.json({ error: "Activity log is not in the database yet." }, { status: 503 });
    }
    throw error;
  }
}
