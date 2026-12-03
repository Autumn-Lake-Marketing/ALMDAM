import { connection } from "next/server";
import { forbidden, notFound, redirect } from "next/navigation";
import { requireCollectionsAccess } from "@/lib/auth";
import { CollectionDetailClient } from "@/app/components/CollectionDetailClient";
import { CollectionForm } from "@/app/components/CollectionForm";
import { LibrarySharePanel } from "@/app/components/LibrarySharePanel";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { getCollectionDetail } from "@/lib/collections";
import { presentCoverForClient, presentForClient } from "@/lib/media-server";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { getFeatureFlags, shareLinksEnabled } from "@/lib/feature-flags";
import { listLibraryShareLinks } from "@/lib/library-shares";
import { listRecentShareOpens } from "@/lib/share-open-log";
import { CollectionDangerZone } from "./collection-danger-zone";
import { CollectionAccessPanel } from "@/app/components/CollectionAccessPanel";
import { pictureRole } from "@/lib/access-grant-rules";
import { collectionRights } from "@/lib/collection-access-rules";
import { getCollectionAccessState, openableCollectionFiles } from "@/lib/collection-access";
import { listFacilities } from "@/lib/assets";

export const metadata = { title: "Edit collection" };

/**
 * Collection settings: name, description, cover, files, share links, and gallery links, for admins
 * and people with Full access to this collection. Featured, who has access, and archive or delete
 * stay with admins. The collection itself opens as a grid at /collections/[id].
 */
export default async function CollectionEditPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await connection();
  const [user, { id }, flags] = await Promise.all([requireCollectionsAccess(), params, getFeatureFlags()]);
  if (user instanceof Response) return null;
  const sharesOn = shareLinksEnabled(flags);
  const library = await getCollectionDetail(id);
  if (!library) notFound();
  const rights = collectionRights(user, library);
  if (!rights.see) notFound();
  if (library.request_id) redirect(`/requests/${library.request_id}`);
  if (library.file_link_asset_id) redirect(`/assets/${library.file_link_asset_id}`);
  if (!rights.edit && !rights.manage) forbidden();
  const [shareLinks, accessState, facilities] = await Promise.all([
    sharesOn && rights.share ? listLibraryShareLinks(id) : Promise.resolve([]),
    rights.manage ? getCollectionAccessState(id) : Promise.resolve(null),
    rights.manage ? listFacilities() : Promise.resolve([]),
  ]);
  const opens = sharesOn
    ? await listRecentShareOpens({
        libraryIds: shareLinks.map((link) => link.id),
        galleryIds: library.share_links.map((link) => link.id),
      })
    : {};
  const accessFlags = {
    shareLinksEnabled: sharesOn,
    passwordEnabled: flags.share_link_password_enabled,
    loginEnabled: flags.share_link_login_enabled,
  };

  const files = openableCollectionFiles(user, library.assets);
  const media = await mediaDelivery({ assetIds: mediaIdsOf([{ cover: library.cover }, ...files]) });
  return (
    <div className="space-y-8">
      <PageHeader
        back={{ href: `/collections/${library.id}`, label: library.name }}
        title="Edit collection"
        subtitle={library.archived_at ? "Archived. Name, description, files, and share links." : "Name, description, files, and share links."}
      />

      <div className="max-w-2xl space-y-4">
        <CollectionForm
          collectionId={library.id}
          initial={{
            name: library.name,
            description: library.description,
            cover_asset_id: library.cover_asset_id,
            featured: library.featured,
            cover: presentCoverForClient(pictureRole(user), library.cover, media),
          }}
          canFeature={rights.manage}
        />
      </div>

      {accessState ? (
        <CollectionAccessPanel
          collectionId={library.id}
          state={accessState}
          facilities={facilities.map((facility) => ({ id: facility.id, name: facility.name }))}
        />
      ) : null}

      {sharesOn && rights.share ? (
        <LibrarySharePanel libraryId={library.id} links={shareLinks} accessFlags={accessFlags} opens={opens} />
      ) : null}

      <CollectionDetailClient
        collectionId={library.id}
        assets={files.map((asset) => presentForClient(pictureRole(user), asset, media))}
        shareLinks={rights.share ? library.share_links : []}
        sharesEnabled={sharesOn && rights.share}
        accessFlags={accessFlags}
        opens={opens}
      />

      {rights.manage ? (
        <CollectionDangerZone collectionId={library.id} name={library.name} archivedAt={library.archived_at ?? null} />
      ) : null}
    </div>
  );
}
