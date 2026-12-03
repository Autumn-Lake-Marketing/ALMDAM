import { NextResponse } from "next/server";
import { requireCollectionsAccess } from "@/lib/auth";
import { isUuid } from "@/lib/assets";
import { getExpiryBypassRole } from "@/lib/asset-expiry";
import { staffCanShareExpired } from "@/lib/asset-expiry-rules";
import { buildAuditSummary, logAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { assetExpiryEnabled, getFeatureFlags } from "@/lib/feature-flags";
import {
  attachAssetsToCollection,
  getCollectionWithChecks,
  listCollectionFiles,
  removeAssetFromCollection,
  reorderCollectionAssets,
} from "@/lib/collections";
import { collectionAccessFor } from "@/lib/collection-guard";
import { canOpenFile } from "@/lib/mcp-vision-rules";
import { screenWindowFrom } from "@/lib/screen-batches-rules";
import { presentForPerson } from "@/lib/media-server";
import { guestDownloadFlag } from "@/lib/guest-share-rules";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";

export const runtime = "nodejs";

/**
 * One batch of the collection's files this person could open on the file page (a screen at a time;
 * the collection page sends the first 100). Same right as opening the collection (`see`).
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireCollectionsAccess();
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  const allowed = await collectionAccessFor(auth, id, "see");
  if (allowed instanceof NextResponse) return allowed;
  const url = new URL(request.url);
  const window = screenWindowFrom({ offset: url.searchParams.get("offset"), limit: url.searchParams.get("limit") });
  if (!(await getCollectionWithChecks(id))) return NextResponse.json({ error: "Unknown collection." }, { status: 404 });
  const page = await listCollectionFiles(id, { kind: "person", access: auth }, window);
  const media = await mediaDelivery({ assetIds: mediaIdsOf(page.assets) });
  return NextResponse.json(
    {
      assets: page.assets.map((asset) => ({ ...presentForPerson(auth, asset, media), ...guestDownloadFlag(auth, asset.id) })),
      total: page.total,
      offset: page.offset,
      hasMore: page.hasMore,
    },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireCollectionsAccess();
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  // Adding files: Full access to this collection, or View Collections with Contributor and up on a
  // collection open to everyone (lib/collection-access-rules.ts).
  const allowed = await collectionAccessFor(auth, id, "addFiles");
  if (allowed instanceof NextResponse) return allowed;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const assetIds = Array.isArray((body as { asset_ids?: unknown }).asset_ids)
    ? (body as { asset_ids: unknown[] }).asset_ids.map((x) => String(x))
    : typeof (body as { asset_id?: unknown }).asset_id === "string"
      ? [(body as { asset_id: string }).asset_id]
      : [];
  const ids = assetIds.filter((x) => isUuid(x));
  if (ids.length === 0) return NextResponse.json({ error: "No assets provided." }, { status: 400 });
  const [flags, bypassRole, rows] = await Promise.all([
    getFeatureFlags(),
    getExpiryBypassRole(),
    db().query<{ id: string; status: string; restriction_reason: string | null; expired_at: string | null }>(
      `select id::text as id, status::text as status, restriction_reason, expired_at::text as expired_at
         from asset_library.assets where id = any($1::uuid[])`,
      [ids],
    ),
  ]);
  // Only existing files this person could open themselves (as on the file page).
  if (rows.rows.length !== new Set(ids).size) {
    return NextResponse.json({ error: "One of those files was not found." }, { status: 404 });
  }
  if (rows.rows.some((row) => !canOpenFile(row.status, auth, row.id))) {
    return NextResponse.json({ error: "One of those files was not found." }, { status: 404 });
  }
  const blocked = rows.rows.find(
    (row) =>
      !staffCanShareExpired({
        status: row.status,
        restrictionReason: row.restriction_reason,
        expiredAt: row.expired_at,
        role: auth.role,
        bypassRole,
        expiryEnabled: assetExpiryEnabled(flags),
      }),
  );
  if (blocked) {
    return NextResponse.json(
      { error: "Expired assets cannot be added to a collection for this role." },
      { status: 403 },
    );
  }
  const inserted = await attachAssetsToCollection(id, ids);
  if (inserted.length > 0) {
    logAudit(
      inserted.map((assetId) => ({
        actorUserId: auth.id,
        actorEmail: auth.email,
        action: "collection.add_assets" as const,
        entityType: "collection" as const,
        entityId: id,
        assetId,
        summary: buildAuditSummary({
          action: "collection.add_assets",
          actorEmail: auth.email,
          count: inserted.length,
        }),
      })),
    );
  }
  return NextResponse.json({ ok: true });
}

export async function PUT(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireCollectionsAccess();
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  // Reordering and removing: Full access to this collection (or an admin).
  const allowed = await collectionAccessFor(auth, id, "edit");
  if (allowed instanceof NextResponse) return allowed;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const assetIds = Array.isArray((body as { asset_ids?: unknown }).asset_ids)
    ? (body as { asset_ids: unknown[] }).asset_ids.map((x) => String(x)).filter((x) => isUuid(x))
    : [];
  await reorderCollectionAssets(id, assetIds);
  return NextResponse.json({ ok: true });
}

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireCollectionsAccess();
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  const allowed = await collectionAccessFor(auth, id, "edit");
  if (allowed instanceof NextResponse) return allowed;
  const url = new URL(request.url);
  const assetId = url.searchParams.get("asset_id") ?? "";
  if (!isUuid(assetId)) return NextResponse.json({ error: "asset_id is required." }, { status: 400 });
  await removeAssetFromCollection(id, assetId);
  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action: "collection.remove_assets",
    entityType: "collection",
    entityId: id,
    assetId,
    summary: buildAuditSummary({ action: "collection.remove_assets", actorEmail: auth.email, count: 1 }),
  });
  return NextResponse.json({ ok: true });
}
