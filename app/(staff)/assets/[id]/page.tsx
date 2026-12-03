import { Suspense } from "react";
import { connection } from "next/server";
import { headers } from "next/headers";
import { forbidden, notFound } from "next/navigation";
import { requireRole } from "@/lib/auth";
import { presentForClient } from "@/lib/media-server";
import { mediaDelivery } from "@/lib/media-delivery";
import { hasRole } from "@/lib/auth-rules";
import { getAsset, isUuid, listFacilities } from "@/lib/assets";
import { regionsForAsset } from "@/lib/regions";
import { AssetDetailClient, type AiNote, type EmbedsResult } from "@/app/components/AssetDetailClient";
import { getAssetCoreMembership, listCoreKitOptions } from "@/lib/core-kits";
import { coreAssetIdForFile } from "@/lib/core-assets";
import { coreAssetHref } from "@/lib/core-layout";
import { enforceAssetExpiry, getExpiryBypassRole } from "@/lib/asset-expiry";
import {
  enforceReleaseRestrictions,
  listAssetReleases,
  listLinkableReleases,
  listPrivacyHistory,
  type LinkedRelease,
} from "@/lib/photo-releases";
import { toLinkedReleaseView, toReleaseOption, utcToday } from "@/lib/photo-release-rules";
import { listActiveDownloadPresets } from "@/lib/download-presets-db";
import { listPersonalDownloadSizes } from "@/lib/user-download-sizes";
import { listActivity } from "@/lib/activity";
import { AssetActivity } from "@/app/components/AssetActivity";
import { hasOpenAccessRequest } from "@/lib/asset-requests";
import { pendingGuestAccessIds } from "@/lib/guest-access-requests";
import { guestFileExpiresAt, guestFileLevel } from "@/lib/guest-share-rules";
import { accessRequestsEnabled, assetRequestsEnabled, activityLogEnabled, aiTaggingEnabled, assetExpiryEnabled, bulkActionsEnabled, checklistRequiredOnApprove, coreAssetsEnabled, embedLinksEnabled, getFeatureFlags, ocrPhiEnabled, photoReleasesEnabled, rejectedAutoDeleteEnabled, similarAssetsEnabled } from "@/lib/feature-flags";
import { MoreLikeThis } from "@/app/components/MoreLikeThis";
import { TextInImage } from "@/app/components/TextInImage";
import { visionFileNote } from "@/lib/ai-analysis";
import { canSeeAiDescription } from "@/lib/ai-description-rules";
import { can, hasReviewRequest, pictureRoleFor } from "@/lib/access-grant-rules";
import { canOpenFile } from "@/lib/mcp-vision-rules";
import { fileActions } from "@/lib/file-action-rules";
import { resolveTagSource } from "@/lib/ai-tag-source";
import { canAskForReview } from "@/lib/review-request-rules";
import { listReviewCandidates, listReviewRequestsForAsset, reviewRequestsReady } from "@/lib/review-requests";
import { ReviewRequestPanel, type ReviewChecklist } from "@/app/components/ReviewRequestPanel";
import { aiSuggestsPeople } from "@/lib/photo-release-rules";
import { listPrivacyState } from "@/lib/photo-releases";
import { phiViewsForAssets } from "@/lib/phi-reviews";
import { parsePurgedAt } from "@/lib/rejected-purge";
import { embedDecision, embedPauseCopy, embedPresetChoices, requestOriginFromHeaders } from "@/lib/embed-rules";
import { isMissingRelation, listEmbedsForAsset, publicEmbedFields } from "@/lib/embeds";
import { staffDownloadAllowed } from "@/lib/asset-expiry-rules";
import { safeLibraryReturnHref } from "@/lib/library-query";
import { creatorsForViewer, seesApprovedState, seesFileProvenance, withoutApproval, withoutProvenance } from "@/lib/asset-page-rules";

export const metadata = { title: "Asset" };

/** Started before it is awaited; keeps an early failure from being reported as unhandled. */
function started<T>(promise: Promise<T>): Promise<T> {
  promise.catch(() => {});
  return promise;
}

async function loadActivity(assetId: string) {
  try {
    return (await listActivity({ action: "", kind: "", actor: "", who: "", connectionId: "", assetId, from: "", to: "", limit: 100, offset: 0 })).rows;
  } catch (error) {
    const code = typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
    if (code !== "42P01") throw error;
    return [];
  }
}

async function ActivitySection({ assetId, rows }: { assetId: string; rows: ReturnType<typeof loadActivity> }) {
  return <AssetActivity assetId={assetId} initial={await rows} />;
}

async function loadEmbeds(assetId: string): Promise<EmbedsResult> {
  try {
    const listed = await listEmbedsForAsset(assetId, requestOriginFromHeaders(await headers()));
    return { rows: listed.map(publicEmbedFields), unavailable: false };
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    return { rows: [], unavailable: true };
  }
}

function PanelLoading() {
  return (
    <div className="space-y-2" aria-busy="true">
      <span className="sr-only">Loading</span>
      <div className="asset-skeleton h-4 w-40 rounded" />
      <div className="asset-skeleton h-16 w-full rounded-lg" />
    </div>
  );
}

/*
 * The header, preview, and file facts wait only for the sign-in check and the asset row. Everything
 * that does not depend on the signed-in person starts at the same time as that check, and data that
 * only a tab or a lower panel needs (embeds, activity, releases to link, privacy history, text in
 * image, AI description) streams in behind Suspense.
 */
export default async function AssetPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>;
}) {
  await connection();
  const [{ id }, sp] = await Promise.all([params, searchParams]);
  if (!isUuid(id)) {
    if ((await requireRole("guest")) instanceof Response) return null;
    notFound();
  }
  const userP = requireRole("guest");
  const flagsP = started(getFeatureFlags());
  const assetP = started(
    Promise.all([enforceAssetExpiry({ assetIds: [id] }), enforceReleaseRestrictions({ assetIds: [id] })]).then(() =>
      getAsset(id),
    ),
  );
  const facilitiesP = started(listFacilities());
  const presetsP = started(listActiveDownloadPresets());
  const bypassRoleP = started(getExpiryBypassRole());
  // Which originals are in R2 (picture links) is known from the id alone, so it starts now.
  const mediaP = started(mediaDelivery({ assetIds: [id] }));
  const flagged = <T,>(on: (flags: Awaited<typeof flagsP>) => boolean, load: () => Promise<T>, off: T) =>
    started(flagsP.then((flags) => (on(flags) ? load() : off)));
  const kitsP = flagged(coreAssetsEnabled, () => listCoreKitOptions(), []);
  const membershipP = flagged(coreAssetsEnabled, () => getAssetCoreMembership(id), null);
  const coreAssetP = flagged(coreAssetsEnabled, () => coreAssetIdForFile(id), null);
  // Release status is derived from dates, so this list is right before or after the restriction check.
  const releaseMapP = flagged(photoReleasesEnabled, () => listAssetReleases([id]), {} as Record<string, LinkedRelease[]>);
  // The AI description is read only once the person is known, and only for admins
  // (lib/ai-description-rules.ts); everyone else sees the AI tags in its place.
  const aiNoteP: Promise<AiNote> = flagged(
    (flags) => aiTaggingEnabled(flags) || ocrPhiEnabled(flags),
    () =>
      userP.then((user) =>
        user instanceof Response ? { taggedBy: null, description: null } : visionFileNote(id, user),
      ),
    { taggedBy: null, description: null },
  );

  const [user, flags] = await Promise.all([userP, flagsP]);
  if (user instanceof Response) return null;
  const releasesOn = photoReleasesEnabled(flags);
  const coreOn = coreAssetsEnabled(flags);
  const canApprove = hasRole(user.role, "approver");
  // The Review queue (Approvers and Admins) opens files waiting for review, their earlier versions,
  // the privacy history, and flagged text in the picture. Someone asked to review this one file
  // (an open review request) opens it too, sees it clean, and sees its flagged text.
  const canReview = can(user, "review_queue");
  const reviewRequested = hasReviewRequest(user, id);
  const canSaveSize = hasRole(user.role, "contributor");
  const showAi = aiTaggingEnabled(flags) || ocrPhiEnabled(flags);
  const accessOn = accessRequestsEnabled(flags);
  const embedOn = embedLinksEnabled(flags);
  const showActivity = user.role === "admin" && activityLogEnabled(flags);

  const personalSizesP = started(canSaveSize ? listPersonalDownloadSizes(user.email) : Promise.resolve([]));
  const pendingAccessP = started(accessOn && !canApprove ? hasOpenAccessRequest(id, user.id) : Promise.resolve(false));
  // Guests ask for access to this file (batch 10-28, item 3): Requests and access requests on.
  const guestAsksOn = user.role === "guest" && accessOn && assetRequestsEnabled(flags);
  const guestPendingP = started(guestAsksOn ? pendingGuestAccessIds(user.id, [id]).then((ids) => ids.length > 0) : Promise.resolve(false));
  const linkableP = started(
    releasesOn && canApprove ? listLinkableReleases().then((rows) => rows.map(toReleaseOption)) : Promise.resolve([]),
  );
  const privacyHistoryP = started(releasesOn && canReview ? listPrivacyHistory(id) : Promise.resolve([]));
  const embedsP = started(embedOn && canApprove ? loadEmbeds(id) : Promise.resolve({ rows: [], unavailable: false }));
  const activityP = showActivity ? started(loadActivity(id)) : null;
  // Regions are shown with the facilities (read only); none before the regions migration.
  const regionsP = started(regionsForAsset(id));

  const [asset, facilities, kits, membership, releaseMap, downloadPresets, bypassRole, personalSizes, pendingAccess, coreAssetId, guestPending, regions] =
    await Promise.all([assetP, facilitiesP, kitsP, membershipP, releaseMapP, presetsP, bypassRoleP, personalSizesP, pendingAccessP, coreAssetP, guestPendingP, regionsP]);
  if (!asset) notFound();
  if (!canOpenFile(asset.status, user, asset.id)) {
    forbidden();
  }
  const purged = Boolean(parsePurgedAt(asset.purged_at));
  // Every button and menu item follows the server's rule for it (lib/file-action-rules.ts).
  const actions = fileActions({
    access: user,
    assetId: asset.id,
    status: asset.status,
    purged,
    brandingFile: Boolean(membership),
    aiTaggable: resolveTagSource(asset) !== "skip",
    expiredAt: asset.expired_at ?? null,
    restrictionReason: asset.restriction_reason ?? null,
    flags: {
      aiTagging: aiTaggingEnabled(flags),
      expiry: assetExpiryEnabled(flags),
      photoReleases: releasesOn,
      embeds: embedOn,
      bulk: bulkActionsEnabled(flags),
      branding: coreOn,
    },
  });
  const managesRequests = canAskForReview(user);
  const showReviewCard = actions.approve || actions.reject || actions.askForReview || reviewRequested || managesRequests;
  // The Review card's lookups stream in behind Suspense (Nov 12 speed list, item 5): the picture,
  // header, and details do not wait for them.
  const reviewDataP = started(
    Promise.all([
      showReviewCard ? listReviewRequestsForAsset(asset.id, user) : Promise.resolve([]),
      actions.askForReview ? listReviewCandidates(user.id) : Promise.resolve([]),
      actions.askForReview ? reviewRequestsReady() : Promise.resolve(true),
      actions.privacyChecklist ? listPrivacyState([asset.id]) : Promise.resolve({} as Awaited<ReturnType<typeof listPrivacyState>>),
      actions.approve && ocrPhiEnabled(flags) ? phiViewsForAssets([asset.id]) : Promise.resolve({} as Awaited<ReturnType<typeof phiViewsForAssets>>),
    ]),
  );
  const checklistBase = actions.privacyChecklist
    ? {
        aiPeople: aiSuggestsPeople(asset.ai_tags.map((tag) => tag.name)),
        releases: (releaseMap[asset.id] ?? []).map((release) => toLinkedReleaseView(release, canApprove)),
        today: utcToday(),
        required: checklistRequiredOnApprove(flags),
      }
    : null;
  const reviewPanel = showReviewCard ? (
    <Suspense fallback={<PanelLoading />}>
      <ReviewCard
        data={reviewDataP}
        checklistBase={checklistBase}
        userId={user.id}
        panel={{
          assetId: asset.id,
          me: user.email,
          canApprove: actions.approve,
          canReject: actions.reject,
          canAsk: actions.askForReview,
          canManage: managesRequests,
          viaRequest: actions.viaReviewRequest,
          filename: asset.filename,
          // Rename before approving here too (Oct 27, 2026, item 11): Edit tags, as on Review.
          canRename: actions.editLabels,
        }}
      />
    </Suspense>
  ) : null;
  const releases = (releaseMap[asset.id] ?? []).map((r) => toLinkedReleaseView(r, canApprove));
  const expiryOn = assetExpiryEnabled(flags);
  const canDownloadExpired = staffDownloadAllowed({
    status: asset.status,
    restrictionReason: asset.restriction_reason,
    role: user.role,
    bypassRole,
    expiryEnabled: expiryOn,
  });
  const libraryHref = safeLibraryReturnHref(typeof sp.from === "string" ? sp.from : null);
  const embedPresets = embedOn && canApprove ? embedPresetChoices(downloadPresets, asset.mime_type) : [];
  const embedGate = embedDecision(
    {
      status: asset.status,
      expired_at: asset.expired_at ?? null,
      restriction_reason: asset.restriction_reason ?? null,
      blocked_release: releasesOn && releases.some((release) => release.status === "expired" || release.status === "revoked"),
    },
    { revoked_at: null },
    { embed_links_enabled: true, photo_releases_enabled: releasesOn },
  );

  // Earlier versions (possibly replaced for PHI or rejected) stay with people who review files.
  const currentOnly =
    asset.versions.find((version) => version.id === asset.current_version_id) ?? asset.versions[0];
  const visibleVersions = canReview ? asset.versions : currentOnly ? [currentOnly] : [];

  const media = await mediaP;
  // Below Approver, who added and approved the file (and when) is not sent at all (item 10), and
  // Creators go by name only unless the person may change them.
  const provenance = seesFileProvenance(user.role);
  // Who approved a file, and that it is Approved, is shown to Admins only (batch 10-29b, item 13).
  const approval = seesApprovedState(user.role);
  const blank = <T extends Parameters<typeof withoutProvenance>[0]>(row: T): T => {
    const stamped = provenance ? row : withoutProvenance(row);
    return approval ? stamped : withoutApproval(stamped);
  };
  const shown = {
    ...blank(asset),
    creators: creatorsForViewer(asset.creators, actions.editCreators),
  };
  const backs = [{ href: libraryHref, label: "Library" }];
  if ((asset.status === "pending" || asset.status === "rejected") && canReview) {
    backs.push({ href: "/review", label: "Review" });
  }
  if (coreOn && membership) backs.push({ href: `/branding/${membership.kit_id}`, label: membership.kit_name });

  return (
    <AssetDetailClient
      backs={backs}
        asset={{
          ...presentForClient(pictureRoleFor(user, asset.id), shown, media),
          regions,
          versions: visibleVersions.map((version) =>
            presentForClient(
              pictureRoleFor(user, asset.id),
              {
                ...blank(version),
                asset_id: asset.id,
                status: asset.status,
                expired_at: asset.expired_at,
                restriction_reason: asset.restriction_reason,
                purged_at: asset.purged_at,
              },
              media,
            ),
          ),
        }}
        facilities={facilities}
        membership={membership}
        coreAssetHref={membership && coreAssetId ? coreAssetHref(coreAssetId) : null}
        kits={kits}
        role={user.role}
        releases={releases}
        releaseOptions={linkableP}
        privacyHistory={privacyHistoryP}
        today={utcToday()}
        downloadPresets={downloadPresets}
        releasesEnabled={releasesOn}
        coreEnabled={coreOn}
        expiryEnabled={expiryOn}
        rejectedAutoDelete={rejectedAutoDeleteEnabled(flags)}
        canDownloadExpired={canDownloadExpired}
        embedEnabled={embedOn && canApprove}
        embedPresets={embedPresets.map(({ name, slug, format }) => ({ name, slug, format }))}
        canCreateEmbed={embedGate.serve}
        embedPauseMessage={embedPauseCopy(embedGate)}
        embeds={embedsP}
        embedActorEmail={user.email}
        embedCanRevokeAny={user.role === "admin"}
        accessRequests={accessOn}
        accessRequested={pendingAccess}
        guestAccess={
          user.role === "guest"
            ? { enabled: guestAsksOn, level: guestFileLevel(user, asset.id), expiresAt: guestFileExpiresAt(user, asset.id), pending: guestPending }
            : null
        }
        personalSizes={personalSizes}
        canSaveSize={canSaveSize}
        initialTab={typeof sp.tab === "string" ? sp.tab : ""}
        showAi={showAi}
        showAiDescription={canSeeAiDescription(user)}
        canEditCreators={actions.editCreators}
        actions={actions}
        reviewPanel={reviewPanel}
        aiNote={aiNoteP}
        activity={
          activityP ? (
            <Suspense fallback={<PanelLoading />}>
              <ActivitySection assetId={asset.id} rows={activityP} />
            </Suspense>
          ) : null
        }
        reviewText={
          ocrPhiEnabled(flags) && (canReview || reviewRequested) ? (
            <Suspense fallback={null}>
              <TextInImage assetId={asset.id} reviewer={canReview || reviewRequested} />
            </Suspense>
          ) : null
        }
        aiText={
          ocrPhiEnabled(flags) ? (
            <Suspense fallback={null}>
              <TextInImage assetId={asset.id} reviewer={canReview || reviewRequested} />
            </Suspense>
          ) : null
        }
        similar={similarAssetsEnabled(flags) ? <MoreLikeThis assetId={asset.id} layout="strip" countView /> : null}
    />
  );
}

type ReviewCardData = [
  Awaited<ReturnType<typeof listReviewRequestsForAsset>>,
  Awaited<ReturnType<typeof listReviewCandidates>>,
  boolean,
  Awaited<ReturnType<typeof listPrivacyState>>,
  Awaited<ReturnType<typeof phiViewsForAssets>>,
];

/** The file page's Review card, drawn once its lookups (requests, checklist, PHI) are in. */
async function ReviewCard({
  data,
  checklistBase,
  userId,
  panel,
}: {
  data: Promise<ReviewCardData>;
  checklistBase: Omit<ReviewChecklist, "state"> | null;
  userId: string;
  panel: Omit<
    Parameters<typeof ReviewRequestPanel>[0],
    "myRequest" | "requests" | "candidates" | "checklist" | "phiOpen" | "ready"
  >;
}) {
  const [requests, candidates, requestsReady, privacyState, phiViews] = await data;
  const myRequest = requests.find((request) => request.status === "open" && request.reviewer_user_id === userId) ?? null;
  const checklist: ReviewChecklist | null = checklistBase ? { ...checklistBase, state: privacyState[panel.assetId] ?? {} } : null;
  return (
    <ReviewRequestPanel
      {...panel}
      myRequest={myRequest}
      requests={requests}
      candidates={candidates}
      checklist={checklist}
      phiOpen={Boolean(phiViews[panel.assetId]?.open)}
      ready={requestsReady}
    />
  );
}
