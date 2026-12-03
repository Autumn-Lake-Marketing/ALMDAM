import { Check } from "lucide-react";
import { requireCapability } from "@/lib/auth";
import { ASSET_SOURCES, type AssetSource } from "@/lib/assets";
import { PageHeader } from "@/app/components/ui/PageHeader";
import { EmptyState } from "@/app/components/ui/EmptyState";
import { ReviewClient } from "@/app/components/ReviewClient";
import { loadReviewGroupBatch, loadReviewPageSettings } from "@/lib/review-intake";
import { reviewRowsFor } from "@/lib/review-group-rows";
import {
  reviewBatchTitle,
  reviewGroupKeyFromParam,
  reviewGroupSubtitle,
  reviewListHref,
  type ReviewGroupMode,
} from "@/lib/review-groups";
import { hasRole } from "@/lib/auth-rules";
import { reviewStamp } from "@/lib/review-stamp";
import { early } from "@/lib/early";
import { SCREEN_BATCH_SIZE } from "@/lib/screen-batches-rules";

/**
 * One upload (`/review/[batch]`) or one person (`/review/person/[key]`): only that group's files
 * are read, a screen at a time (the first 100 here; the rest from `GET /api/review/group` as the
 * person scrolls), never the whole queue.
 */
export async function ReviewGroupPage({
  mode,
  rawKey,
  sourceParam,
}: {
  mode: ReviewGroupMode;
  rawKey: string;
  sourceParam: string | string[] | undefined;
}) {
  const stampPromise = early(reviewStamp());
  const settingsPromise = early(loadReviewPageSettings());
  const source = ASSET_SOURCES.find((item) => item === sourceParam) as AssetSource | undefined;
  const key = reviewGroupKeyFromParam(rawKey);
  const batchPromise = early(loadReviewGroupBatch({ source, mode, key }, { offset: 0, limit: SCREEN_BATCH_SIZE }));
  const user = await requireCapability("review_queue");
  if (user instanceof Response) return null;
  const [settings, batch] = await Promise.all([settingsPromise, batchPromise]);
  const backHref = reviewListHref(mode, source ?? null);

  if (!batch || batch.assets.length === 0) {
    return (
      <>
        <PageHeader back={{ href: backHref, label: "All uploads" }} title="Review" />
        <EmptyState
          icon={Check}
          title="All done"
          description={mode === "person" ? "Nothing left from this person." : "Nothing left in this upload."}
          action={{ href: backHref, label: "All uploads" }}
        />
      </>
    );
  }

  const sample = batch.assets[0];
  const [rows, stamp] = await Promise.all([reviewRowsFor(batch.assets, user, settings), stampPromise]);
  const params = new URLSearchParams({ mode, key });
  if (source) params.set("source", source);
  return (
    <>
      <PageHeader
        back={{ href: backHref, label: "All uploads" }}
        title={sample ? reviewBatchTitle(sample) : "Upload"}
        subtitle={reviewGroupSubtitle(batch.summary)}
      />
      <ReviewClient
        view="files"
        assets={rows.assets}
        batch={{ url: `/api/review/group?${params.toString()}`, hasMore: batch.hasMore }}
        facilities={settings.facilities}
        kits={settings.kits}
        memberships={rows.memberships}
        releasesByAsset={rows.releasesByAsset}
        privacyByAsset={rows.privacyByAsset}
        releaseOptions={hasRole(user.role, "approver") ? settings.releaseOptions : []}
        today={settings.today}
        releasesEnabled={settings.releasesOn}
        checklistRequired={settings.checklistOn}
        coreEnabled={settings.coreOn}
        bulkEnabled={settings.bulkOn}
        rejectedAutoDelete={settings.rejectedAutoDelete}
        phiByAsset={rows.phiByAsset}
        ocrEnabled={settings.ocrOn}
        creatorsByAsset={rows.creatorsByAsset}
        aiNotes={rows.aiNotes}
        asksByAsset={rows.asksByAsset}
        stamp={stamp.stamp}
        stampLatest={stamp.latest}
        groupMode={mode}
        source={source ?? null}
        backHref={backHref}
      />
    </>
  );
}
