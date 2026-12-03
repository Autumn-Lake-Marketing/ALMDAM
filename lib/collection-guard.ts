import "server-only";

import { NextResponse } from "next/server";
import { collectionRightsById } from "./collection-access";
import type { CollectionAccessor, CollectionRef, CollectionRights } from "./collection-access-rules";

/**
 * One check for the Collections API routes: the collection exists and this person may see it
 * (otherwise 404, the same answer as an unknown id, so a collection someone was not added to
 * stays invisible), and they may do `need` there (otherwise 403).
 */
export async function collectionAccessFor(
  access: CollectionAccessor,
  collectionId: string,
  need: Exclude<keyof CollectionRights, "via">,
): Promise<{ collection: CollectionRef & { name: string }; rights: CollectionRights } | NextResponse> {
  const found = await collectionRightsById(access, collectionId);
  if (!found || !found.rights.see) return NextResponse.json({ error: "Unknown collection." }, { status: 404 });
  if (!found.rights[need]) return NextResponse.json({ error: COLLECTION_NEED_MESSAGE[need] }, { status: 403 });
  return found;
}

export const COLLECTION_NEED_MESSAGE: Record<Exclude<keyof CollectionRights, "via">, string> = {
  see: "You do not have access to that collection.",
  download: "Guests cannot download files.",
  addFiles: "You cannot add files to this collection. Ask an admin for Full access to it.",
  edit: "Changing this collection needs Full access to it. Ask an admin.",
  share: "Share and gallery links on this collection need Full access to it. Ask an admin.",
  manage: "Only admins can do that.",
};
