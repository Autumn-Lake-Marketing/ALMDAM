import { NextResponse } from "next/server";
import { requireCapability, requireCollectionsAccess } from "@/lib/auth";
import { buildAuditSummary, logAudit } from "@/lib/audit";
import {
  completeCollectionInput,
  createCollection,
  listCollections,
  parseCollectionBody,
} from "@/lib/collections";
import { presentWithCoverForPerson } from "@/lib/media-server";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { collectionRights, seesEveryCollection } from "@/lib/collection-access-rules";

export const runtime = "nodejs";

/**
 * Collections this person may see (View Collections, or added to them). `?can=add` lists only the
 * ones they may add files to (Add to collection on a Library card). Each says what they may do.
 */
export async function GET(request: Request) {
  const auth = await requireCollectionsAccess();
  if (auth instanceof NextResponse) return auth;
  const onlyAddable = new URL(request.url).searchParams.get("can") === "add";
  const listed = (await listCollections(auth))
    .map((collection) => ({ collection, rights: collectionRights(auth, collection) }))
    .filter(({ rights }) => !onlyAddable || rights.addFiles);
  const media = await mediaDelivery({ assetIds: mediaIdsOf(listed.map(({ collection }) => ({ cover: collection.cover }))) });
  const collections = listed.map(({ collection, rights }) => ({
    ...presentWithCoverForPerson(auth, collection, media),
    can_add: rights.addFiles,
    can_edit: rights.edit,
  }));
  return NextResponse.json({ collections });
}

export async function POST(request: Request) {
  const auth = await requireCapability("collections");
  if (auth instanceof NextResponse) return auth;
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const parsed = parseCollectionBody(body, false);
  if ("error" in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
  // Featured changes everyone's Collections list: admins only, as on edit.
  if (parsed.input.featured && !seesEveryCollection(auth)) {
    return NextResponse.json({ error: "Only admins can feature a collection." }, { status: 403 });
  }
  const collection = await createCollection(completeCollectionInput(parsed.input), { id: auth.id, email: auth.email });
  logAudit({
    actorUserId: auth.id,
    actorEmail: auth.email,
    action: "collection.create",
    entityType: "collection",
    entityId: collection.id,
    summary: buildAuditSummary({ action: "collection.create", actorEmail: auth.email }),
  });
  return NextResponse.json({ ok: true, id: collection.id, collection });
}
