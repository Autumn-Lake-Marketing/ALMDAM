import "server-only";

import { buildAuditSummary, logAudit, type AuditEntry } from "./audit";
import {
  collectionLinkState,
  deleteCollection,
  listCollectionAssetIds,
  setCollectionArchived,
  setCollectionOwner,
  setShareLinkActive,
  type Collection,
} from "./collections";
import { revokeLibraryShareLink } from "./library-shares";

/**
 * Admin changes to a collection that the Collections routes do not have: archive, delete, and
 * owner. Collections → Edit and the AI connector's Admin tools both call these, so the Activity
 * rows match. Callers check requireRole("admin") (or the Admin AI level and role) first.
 */

export type CollectionActor = { id: string; email: string };

/** One row per file in the collection, so each file's Activity shows the link change too. */
function perAsset(
  assetIds: readonly string[],
  base: Omit<AuditEntry, "assetId">,
): AuditEntry[] {
  const targets: (string | null)[] = assetIds.length > 0 ? [...assetIds] : [null];
  return targets.map((assetId) => ({ ...base, assetId }));
}

export async function archiveCollection(input: {
  id: string;
  archived: boolean;
  actor: CollectionActor;
}): Promise<{ collection: Collection; revoked: { gallery: number; share: number } } | null> {
  const { id, archived, actor } = input;
  const links = archived ? await collectionLinkState(id) : { galleryIds: [], shareIds: [], uploadLinks: 0 };
  const collection = await setCollectionArchived(id, archived, actor.email);
  if (!collection) return null;
  let gallery = 0;
  let share = 0;
  const assetIds = links.galleryIds.length + links.shareIds.length > 0 ? await listCollectionAssetIds(id) : [];
  const rows: AuditEntry[] = [];
  for (const linkId of links.galleryIds) {
    if (await setShareLinkActive(id, linkId, false)) {
      gallery += 1;
      rows.push(
        ...perAsset(assetIds, {
          actorUserId: actor.id,
          actorEmail: actor.email,
          action: "gallery_link.revoke",
          entityType: "gallery_link",
          entityId: linkId,
          summary: buildAuditSummary({ action: "gallery_link.revoke", actorEmail: actor.email }),
        }),
      );
    }
  }
  for (const linkId of links.shareIds) {
    if (await revokeLibraryShareLink(id, linkId)) {
      share += 1;
      rows.push(
        ...perAsset(assetIds, {
          actorUserId: actor.id,
          actorEmail: actor.email,
          action: "share_link.revoke",
          entityType: "share_link",
          entityId: linkId,
          summary: buildAuditSummary({ action: "share_link.revoke", actorEmail: actor.email }),
        }),
      );
    }
  }
  const action = archived ? "collection.archive" : "collection.unarchive";
  rows.push({
    actorUserId: actor.id,
    actorEmail: actor.email,
    action,
    entityType: "collection",
    entityId: id,
    after: archived ? { links_turned_off: gallery + share } : null,
    summary: buildAuditSummary({ action, actorEmail: actor.email, detail: collection.name.slice(0, 80) }),
  });
  logAudit(rows);
  return { collection, revoked: { gallery, share } };
}

export async function removeCollection(input: { id: string; actor: CollectionActor }): Promise<{ id: string; name: string } | null> {
  const deleted = await deleteCollection(input.id);
  if (!deleted) return null;
  logAudit({
    actorUserId: input.actor.id,
    actorEmail: input.actor.email,
    action: "collection.delete",
    entityType: "collection",
    entityId: deleted.id,
    summary: buildAuditSummary({ action: "collection.delete", actorEmail: input.actor.email, detail: deleted.name.slice(0, 80) }),
  });
  return deleted;
}

export async function changeCollectionOwner(input: {
  id: string;
  owner: { id: string; email: string };
  actor: CollectionActor;
}): Promise<{ previous: string | null } | null> {
  const previous = await setCollectionOwner(input.id, input.owner);
  if (previous === undefined) return null;
  logAudit({
    actorUserId: input.actor.id,
    actorEmail: input.actor.email,
    action: "collection.owner_change",
    entityType: "collection",
    entityId: input.id,
    before: { owner: previous },
    after: { owner: input.owner.email },
    summary: buildAuditSummary({
      action: "collection.owner_change",
      actorEmail: input.actor.email,
      detail: `${previous ?? "nobody"} → ${input.owner.email}`,
    }),
  });
  return { previous };
}
