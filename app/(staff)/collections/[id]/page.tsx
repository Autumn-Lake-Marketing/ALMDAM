import { Download, Pencil } from "lucide-react";
import Link from "next/link";
import { connection } from "next/server";
import { notFound, redirect } from "next/navigation";
import { requireCollectionsAccess } from "@/lib/auth";
import { CollectionGrid } from "@/app/components/CollectionGrid";
import { CollectionHead } from "@/app/components/CollectionHead";
import { QuietRefresh } from "@/app/components/ui/QuietRefresh";
import { getExpiryBypassRole } from "@/lib/asset-expiry";
import { staffDownloadAllowed } from "@/lib/asset-expiry-rules";
import { getCollectionWithChecks, listCollectionFiles, listCollectionHeadFiles } from "@/lib/collections";
import { SCREEN_BATCH_SIZE } from "@/lib/screen-batches-rules";
import { early } from "@/lib/early";
import {
  accessRequestsEnabled,
  assetExpiryEnabled,
  browseQuickActionsEnabled,
  getFeatureFlags,
} from "@/lib/feature-flags";
import { presentForPerson } from "@/lib/media-server";
import { guestDownloadFlag } from "@/lib/guest-share-rules";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { serverNow } from "@/lib/server-time";
import { can } from "@/lib/access-grant-rules";
import { collectionRights, mayAddToSomeCollection } from "@/lib/collection-access-rules";

export const metadata = { title: "Collection" };

/**
 * A collection opens like the Library: a grid of its files with the same cards. Settings
 * (name, description, files, share and gallery links) live on /collections/[id]/edit, which admins
 * and people with Full access to this collection can open; the Edit button is shown to them only.
 * Someone who may not see this collection gets the same 404 as an unknown id.
 */
export default async function CollectionDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await connection();
  const { id } = await params;
  // Started with the sign-in check and read only after requireRole passes (lib/early.ts).
  const collectionP = early(getCollectionWithChecks(id));
  const bypassRoleP = early(getExpiryBypassRole());
  const [user, flags] = await Promise.all([requireCollectionsAccess(), getFeatureFlags()]);
  if (user instanceof Response) return null;
  const [collection, bypassRole] = await Promise.all([collectionP, bypassRoleP]);
  if (!collection) notFound();
  // Not added and not open to them (and archived ones, which are for admins only): same as unknown.
  const rights = collectionRights(user, collection);
  if (!rights.see) notFound();
  if (collection.request_id) redirect(`/requests/${collection.request_id}`);
  // A file's Share dialog link lives in a hidden collection; its page is the file's (batch 10-28, item 5).
  if (collection.file_link_asset_id) redirect(`/assets/${collection.file_link_asset_id}`);
  const canEdit = rights.edit || rights.manage;
  // Only files this person could open on the file page (being added never shows pending files),
  // a screen at a time: the first 100 here, the rest from the files route as the person scrolls.
  // Shelves head (redesign mix): the cover and the next cover-eligible files (approved, unexpired),
  // fanned like prints.
  const [page, headFiles] = await Promise.all([
    listCollectionFiles(collection.id, { kind: "person", access: user }, { offset: 0, limit: SCREEN_BATCH_SIZE }),
    listCollectionHeadFiles(collection.id, collection.cover?.id),
  ]);
  const files = page.assets;
  const count = page.total;
  const media = await mediaDelivery({ assetIds: mediaIdsOf([...files, ...headFiles]) });
  const fan = headFiles.map((asset) => presentForPerson(user, asset, media));

  return (
    <div className="space-y-6">
      <QuietRefresh renderedAt={serverNow()} />
      <CollectionHead
        back={{ href: "/collections", label: "All collections" }}
        title={collection.name}
        description={collection.description}
        countLine={`${count} ${count === 1 ? "file" : "files"}`}
        limited={collection.visibility === "members"}
        fan={fan}
        actions={
          <>
            {count > 0 && rights.download ? (
              <a href={`/api/collections/${collection.id}/zip`} className="btn btn-secondary">
                <Download aria-hidden />
                Download ZIP
              </a>
            ) : null}
            {canEdit ? (
              <Link href={`/collections/${collection.id}/edit`} className="btn btn-primary">
                <Pencil aria-hidden />
                Edit
              </Link>
            ) : null}
          </>
        }
      />
      {collection.archived_at ? (
        <p className="alert alert-warning px-3 py-1.5 text-sm">
          This collection is archived: it is hidden from Collections and its links were turned off. Choose Edit to
          unarchive or delete it.
        </p>
      ) : null}
      <CollectionGrid
        assets={files.map((asset) => ({ ...presentForPerson(user, asset, media), ...guestDownloadFlag(user, asset.id) }))}
        hasMore={page.hasMore}
        batchUrl={`/api/collections/${collection.id}/assets`}
        canDownloadFiles={rights.download}
        quickActions={browseQuickActionsEnabled(flags)}
        expiryEnabled={assetExpiryEnabled(flags)}
        accessRequests={accessRequestsEnabled(flags)}
        canUseExpired={staffDownloadAllowed({
          status: "restricted",
          restrictionReason: "asset_expired",
          role: user.role,
          bypassRole,
          expiryEnabled: assetExpiryEnabled(flags),
        })}
        emptyAction={canEdit ? { href: `/collections/${collection.id}/edit`, label: "Add files" } : undefined}
        canCollect={mayAddToSomeCollection(user)}
        peekApprover={can(user, "collections")}
      />
    </div>
  );
}
