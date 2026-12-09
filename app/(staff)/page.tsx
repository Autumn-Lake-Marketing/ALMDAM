import { after, connection } from "next/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { requireRole } from "@/lib/auth";
import { hasRole } from "@/lib/auth-rules";
import { presentForPerson } from "@/lib/media-server";
import { guestDownloadFlag } from "@/lib/guest-share-rules";
import { seesFileProvenance } from "@/lib/asset-page-rules";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { getExpiryBypassRole } from "@/lib/asset-expiry";
import { staffDownloadAllowed } from "@/lib/asset-expiry-rules";
import { listFacilities } from "@/lib/assets";
import { listCollectionOptions } from "@/lib/collections";
import { brandingVisible, creatorLabels, libraryFacetCounts, listLibraryResults, prepareLibrarySearch } from "@/lib/library";
import { brandingCardForClient, collectionCardForClient } from "@/lib/library-cards";
import { early } from "@/lib/early";
import { brandingSearchHref, libraryHref, parseLibraryQuery, shouldLogLibrarySearch } from "@/lib/library-query";
import { recordSearchEvent } from "@/lib/search-events";
import { listActiveDownloadPresets } from "@/lib/download-presets-db";
import {
  aiTaggingEnabled,
  assetExpiryEnabled,
  accessRequestsEnabled,
  assetRequestsEnabled,
  browseQuickActionsEnabled,
  bulkActionsEnabled,
  bulkUndoEnabled,
  coreAssetsEnabled,
  getFeatureFlags,
  smartSearchEnabled,
} from "@/lib/feature-flags";
import { serverNow } from "@/lib/server-time";
import { LibraryHome } from "@/app/components/LibraryHome";
import { LibraryInstant } from "@/app/components/library/LibraryInstant";
import { pictureRole, pictureRoleFor } from "@/lib/access-grant-rules";

// The home tab shows just the app name, not "Autumn Lake Healthcare – Library".
export const metadata = { title: { absolute: "Autumn Lake Healthcare" } };

/** Keep this page in the browser cache so Back does not wait on the server. Seconds. */
export const unstable_dynamicStaleTime = 120;

export default async function LibraryPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  // The Library no longer has a Branding kits type. Old `?type=core` links open the Branding page
  // with the same words (people who cannot open Branding get the Library without the type). Checked
  // before anything streams, so it is a real redirect, not a client-side one.
  const query = parseLibraryQuery(await searchParams);
  if (query.type === "core") {
    const [user, flags] = await Promise.all([requireRole("guest"), getFeatureFlags()]);
    if (user instanceof Response) return null;
    redirect(
      brandingVisible(user.role, coreAssetsEnabled(flags)) ? brandingSearchHref(query.q) : libraryHref({ ...query, type: null }),
    );
  }
  return (
    <Suspense fallback={<LibraryInstant />}>
      <LibraryContent searchParams={searchParams} />
    </Suspense>
  );
}

async function LibraryContent({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const sp = await searchParams;
  // Old saved-search links (`saved=<id>`) open the Library with their words and filters; the id is
  // ignored (saved searches were removed on Oct 25, 2026). There are no pages (infinite scroll,
  // Nov 10, 2026): an old `page=` link renders the first batch, and the grid loads the rest.
  const query = { ...parseLibraryQuery(sp), page: 1 };
  // Everything that does not depend on who is signed in starts with the sign-in check, and is
  // only used once requireRole has passed.
  const facilitiesP = early(listFacilities());
  const presetsP = early(listActiveDownloadPresets());
  const bypassRoleP = early(getExpiryBypassRole());
  // The smart-search plan and the release and expiry checks do not depend on the person.
  const preparedP = early(prepareLibrarySearch(query));
  const [user, flags] = await Promise.all([requireRole("guest"), getFeatureFlags()]);
  if (user instanceof Response) return null;
  const facetPromise = libraryFacetCounts(query, user).catch(() => null);
  const viewer = {
    role: user.role,
    capabilities: user.capabilities,
    collectionGrants: user.collectionGrants,
    guestFiles: user.guestFiles,
    id: user.id,
    email: user.email,
  };
  const [facilities, results, downloadPresets, collections, bypassRole, creatorNames] = await Promise.all([
    facilitiesP,
    listLibraryResults(query, viewer, preparedP),
    presetsP,
    // Add to collection: only collections this person may add files to (lib/collection-access-rules.ts).
    user.role !== "guest" ? listCollectionOptions(user, "add") : Promise.resolve([]),
    bypassRoleP,
    creatorLabels(query.creatorKeys),
  ]);
  if (shouldLogLibrarySearch(query)) {
    after(() =>
      recordSearchEvent({
        userId: user.id,
        userEmail: user.email,
        query,
        resultCount: results.total + results.brandingTotal + results.collections.length,
        searchMode: results.searchMode,
      }),
    );
  }

  const covers = [...results.branding, ...results.collections].map((card) => ({ cover: card.cover }));
  const media = await mediaDelivery({ assetIds: mediaIdsOf([...results.assets, ...covers]) });
  return (
    <LibraryHome
      facilities={facilities}
      initialQuery={query}
      initialAssets={results.assets.map((asset) => {
        const shown = { ...presentForPerson(user, asset, media), ...guestDownloadFlag(user, asset.id) };
        // Who uploaded a file is not sent below Approver (Review page fixes, item 10).
        return seesFileProvenance(user.role) ? shown : { ...shown, uploaded_by: null };
      })}
      initialCards={[
        ...results.branding.map((card) => brandingCardForClient(pictureRole(user), card, media)),
        ...results.collections.map((card) => collectionCardForClient(pictureRoleFor(user, card.cover?.id), card, media)),
      ]}
      initialBrandingTotal={results.brandingTotal}
      creatorNames={creatorNames}
      initialTotal={results.total}
      initialHasMore={results.hasMore}
      initialAsOf={results.asOf}
      coreEnabled={brandingVisible(user.role, coreAssetsEnabled(flags))}
      role={user.role}
      downloadPresets={downloadPresets}
      collections={collections}
      bulkEnabled={bulkActionsEnabled(flags)}
      aiTagging={aiTaggingEnabled(flags)}
      quickActions={browseQuickActionsEnabled(flags)}
      smartSearch={smartSearchEnabled(flags)}
      undoEnabled={bulkUndoEnabled(flags) && bulkActionsEnabled(flags)}
      expiryEnabled={assetExpiryEnabled(flags)}
      requestsEnabled={assetRequestsEnabled(flags) && hasRole(user.role, "viewer")}
      accessRequestsEnabled={accessRequestsEnabled(flags) && hasRole(user.role, "viewer")}
      guestRequests={user.role === "guest" && assetRequestsEnabled(flags) && accessRequestsEnabled(flags)}
      canUseExpired={staffDownloadAllowed({
        status: "restricted",
        restrictionReason: "asset_expired",
        role: user.role,
        bypassRole,
        expiryEnabled: assetExpiryEnabled(flags),
      })}
      facetPromise={facetPromise}
      renderedAt={serverNow()}
    />
  );
}
