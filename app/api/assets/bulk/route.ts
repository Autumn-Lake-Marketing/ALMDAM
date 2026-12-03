import { NextResponse } from "next/server";
import { denyGuestDownload, requireCapability, requireRole } from "@/lib/auth";
import { can } from "@/lib/access-grant-rules";
import { BULK_ACTION_NEED, isBulkAction as isAction } from "@/lib/bulk-action-rules";
import {
  bulkAddTags,
  bulkAddToCollection,
  bulkApprove,
  bulkArchive,
  bulkRemoveTags,
  bulkRerunAiTags,
  bulkSetExpiry,
  prepareBulkZip,
} from "@/lib/bulk-actions";
import { getExpiryBypassRole } from "@/lib/asset-expiry";
import { expiresAtFromDate, isExpiryAction, staffDownloadAllowed } from "@/lib/asset-expiry-rules";
import { parseBulkIdList, parseTagList, type BulkResult } from "@/lib/bulk";
import { assetExpiryEnabled, getFeatureFlag, getFeatureFlags } from "@/lib/feature-flags";
import { collectionAccessFor } from "@/lib/collection-guard";

export const runtime = "nodejs";
export const maxDuration = 300;

// Who may run each action: lib/bulk-action-rules.ts (BULK_ACTION_NEED), shared with the bulk bar so
// the buttons a person sees are exactly the ones this route allows.

function jsonResult(status: number, result: BulkResult, error?: string) {
  return NextResponse.json(error ? { error, ...result } : result, { status });
}

function encodeBulkResult(result: BulkResult): string {
  return Buffer.from(JSON.stringify(result), "utf8").toString("base64url");
}

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const record = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const actionRaw = typeof record.action === "string" ? record.action : "";
  if (!isAction(actionRaw)) {
    return NextResponse.json({ error: "Unknown bulk action." }, { status: 400 });
  }
  if (!(await getFeatureFlag("bulk_actions_enabled"))) {
    return NextResponse.json({ error: "Bulk actions are turned off." }, { status: 403 });
  }
  if (actionRaw === "ai_tags" && !(await getFeatureFlag("ai_tagging_enabled"))) {
    return NextResponse.json({ error: "AI tagging is turned off." }, { status: 403 });
  }
  if (actionRaw === "set_expiry" && !(await getFeatureFlag("asset_expiry_enabled"))) {
    return NextResponse.json({ error: "Asset expiry is turned off." }, { status: 403 });
  }

  const need = BULK_ACTION_NEED[actionRaw];
  const auth = typeof need === "string" ? await requireRole(need) : await requireCapability(need);
  if (auth instanceof NextResponse) return auth;

  const ids = parseBulkIdList(record.ids);
  if (!ids.ok) return NextResponse.json({ error: ids.error }, { status: 400 });

  if (actionRaw === "add_tags" || actionRaw === "remove_tags") {
    const tags = parseTagList(record.tags);
    if (!tags.ok) return NextResponse.json({ error: tags.error }, { status: 400 });
    const actor = { id: auth.id, email: auth.email };
    const result =
      actionRaw === "add_tags"
        ? await bulkAddTags(ids.ids, tags.tags, actor)
        : await bulkRemoveTags(ids.ids, tags.tags, actor);
    return jsonResult(200, result);
  }

  const actor = { id: auth.id, email: auth.email, role: auth.role };

  if (actionRaw === "add_to_collection") {
    const collectionId = typeof record.collection_id === "string" ? record.collection_id.trim() : "";
    if (!collectionId) return NextResponse.json({ error: "Choose a collection." }, { status: 400 });
    // Only a collection this person may add files to (lib/collection-access-rules.ts); one they
    // may not see reads as unknown.
    const allowed = await collectionAccessFor(auth, collectionId, "addFiles");
    if (allowed instanceof NextResponse) return allowed;
    const result = await bulkAddToCollection(ids.ids, collectionId, actor);
    if ("error" in result && "status" in result) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return jsonResult(200, result);
  }

  if (actionRaw === "approve") {
    return jsonResult(200, await bulkApprove(ids.ids, auth.email, actor));
  }

  if (actionRaw === "archive") {
    return jsonResult(200, await bulkArchive(ids.ids, actor));
  }

  if (actionRaw === "set_expiry") {
    const rawDate = record.expires_at;
    const expiresAt = rawDate == null || rawDate === "" ? null : expiresAtFromDate(rawDate);
    if (rawDate != null && rawDate !== "" && !expiresAt) {
      return NextResponse.json({ error: "Expires on is not a valid date." }, { status: 400 });
    }
    const actionValue = record.expiry_action == null || record.expiry_action === "" ? "restrict" : record.expiry_action;
    if (!isExpiryAction(actionValue)) {
      return NextResponse.json({ error: "Expiry action must be restrict or archive." }, { status: 400 });
    }
    const result = await bulkSetExpiry(ids.ids, expiresAt, actionValue, actor);
    if ("error" in result && "status" in result) {
      return NextResponse.json({ error: result.error }, { status: result.status });
    }
    return jsonResult(200, result);
  }

  if (actionRaw === "ai_tags") {
    return jsonResult(200, await bulkRerunAiTags(ids.ids, actor));
  }

  const guest = await denyGuestDownload();
  if (guest) return guest;
  const preset = typeof record.preset === "string" && record.preset.trim() ? record.preset.trim().toLowerCase() : "original";
  const [flags, bypassRole] = await Promise.all([getFeatureFlags(), getExpiryBypassRole()]);
  const zip = await prepareBulkZip({
    ids: ids.ids,
    presetSlug: preset,
    allowPending: can(auth, "review_queue"),
    allowExpired: staffDownloadAllowed({
      status: "restricted",
      restrictionReason: "asset_expired",
      role: auth.role,
      bypassRole,
      expiryEnabled: assetExpiryEnabled(flags),
    }),
    userEmail: auth.email,
    origin: new URL(request.url).origin,
  });
  if (zip.kind === "json") return jsonResult(zip.status, zip.result, zip.error);
  return new NextResponse(zip.stream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${zip.filename}"`,
      "Cache-Control": "no-store",
      "X-Bulk-Result": encodeBulkResult(zip.result),
    },
  });
}
