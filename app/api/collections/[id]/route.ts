import { NextResponse } from "next/server";
import { requireCollectionsAccess } from "@/lib/auth";
import { isUuid } from "@/lib/assets";
import { buildAuditSummary, logAudit } from "@/lib/audit";
import { getCollection, getCollectionDetail, parseCollectionBody, updateCollection } from "@/lib/collections";
import { collectionAccessFor } from "@/lib/collection-guard";
import { openableCollectionFiles } from "@/lib/collection-access";
import { presentForPerson, presentWithCoverForPerson } from "@/lib/media-server";
import { guestDownloadFlag } from "@/lib/guest-share-rules";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";

export const runtime = "nodejs";

export async function GET(
  _request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireCollectionsAccess();
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  const allowed = await collectionAccessFor(auth, id, "see");
  if (allowed instanceof NextResponse) return allowed;
  // Gallery links (with their tokens) only for people who may manage links on this collection.
  const collection = await getCollectionDetail(id, { shareLinks: allowed.rights.share });
  if (!collection) return NextResponse.json({ error: "Unknown collection." }, { status: 404 });
  const files = openableCollectionFiles(auth, collection.assets);
  const media = await mediaDelivery({ assetIds: mediaIdsOf([{ cover: collection.cover }, ...files]) });
  return NextResponse.json({
    collection: {
      ...presentWithCoverForPerson(auth, collection, media),
      assets: files.map((asset) => ({ ...presentForPerson(auth, asset, media), ...guestDownloadFlag(auth, asset.id) })),
    },
  });
}

export async function PATCH(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const auth = await requireCollectionsAccess();
  if (auth instanceof NextResponse) return auth;
  const { id } = await context.params;
  if (!isUuid(id)) return NextResponse.json({ error: "Unknown collection." }, { status: 404 });
  // Name, description, and cover: Full access to this collection (or an admin). Featured: admins.
  const allowed = await collectionAccessFor(auth, id, "edit");
  if (allowed instanceof NextResponse) return allowed;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseCollectionBody(body, true);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  if (parsed.input.featured !== undefined && !allowed.rights.manage) {
    const current = await getCollection(id);
    if (current && current.featured !== parsed.input.featured) {
      return NextResponse.json({ error: "Only admins can feature a collection." }, { status: 403 });
    }
    delete parsed.input.featured;
  }
  const collection = await updateCollection(id, parsed.input);
  if (!collection) return NextResponse.json({ error: "Unknown collection." }, { status: 404 });
  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action: "collection.edit",
    entityType: "collection",
    entityId: id,
    summary: buildAuditSummary({ action: "collection.edit", actorEmail: auth.email }),
  });
  return NextResponse.json({ ok: true, collection });
}
