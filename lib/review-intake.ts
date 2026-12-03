import "server-only";

import {
  ASSET_SOURCES,
  buildAssetListFilter,
  countAssets,
  listAssets,
  listFacilities,
  type Asset,
  type AssetListFilter,
  type AssetSource,
  type Facility,
} from "@/lib/assets";
import { coreMembershipsForAssets, listCoreKitOptions, type CoreMembership } from "@/lib/core-kits";
import { enforceAssetExpiry } from "@/lib/asset-expiry";
import {
  enforceReleaseRestrictions,
  listAssetReleases,
  listLinkableReleases,
  listPrivacyState,
  type LinkedRelease,
} from "@/lib/photo-releases";
import {
  toLinkedReleaseView,
  toReleaseOption,
  utcToday,
  type LinkedReleaseView,
  type PrivacyState,
  type ReleaseOption,
} from "@/lib/photo-release-rules";
import {
  bulkActionsEnabled,
  checklistRequiredOnApprove,
  rejectedAutoDeleteEnabled,
  coreAssetsEnabled,
  getFeatureFlags,
  ocrPhiEnabled,
  photoReleasesEnabled,
  type FeatureFlags,
} from "@/lib/feature-flags";
import { phiViewsForAssets } from "@/lib/phi-reviews";
import type { PhiAssetView } from "@/lib/ai-analysis-rules";
import { listAssetCreators } from "@/lib/creators";
import type { AssetCreator } from "@/lib/creator-rules";
import { groupReviewAssets, uploaderEmail, type ReviewGroupMode } from "@/lib/review-groups";
import { reviewGroupScope, type ReviewGroupScope } from "@/lib/screen-batches-rules";
import { db } from "@/lib/db";

/** Display names of the people who uploaded these files (Review titles say names, not emails). */
async function uploaderNames(assets: readonly Asset[]): Promise<Map<string, string>> {
  const emails = [...new Set(assets.map((asset) => uploaderEmail(asset.uploaded_by)).filter((email): email is string => Boolean(email)))];
  if (emails.length === 0) return new Map();
  const { rows } = await db().query<{ email: string; name: string | null }>(
    `select email, nullif(btrim(to_jsonb(u)->>'display_name'), '') as name from asset_library.app_users u where email = any($1::text[])`,
    [emails],
  );
  return new Map(rows.filter((row) => row.name).map((row) => [row.email, row.name as string]));
}

export type ReviewIntake = {
  flags: FeatureFlags;
  releasesOn: boolean;
  checklistOn: boolean;
  coreOn: boolean;
  ocrOn: boolean;
  bulkOn: boolean;
  rejectedAutoDelete: boolean;
  assets: Asset[];
  facilities: Facility[];
  kits: { id: string; name: string }[];
  memberships: Record<string, CoreMembership>;
  releasesByAsset: Record<string, LinkedReleaseView[]>;
  privacyByAsset: Record<string, PrivacyState>;
  phiByAsset: Record<string, PhiAssetView>;
  /** Who made each file (shown and edited on each Review row). */
  creatorsByAsset: Record<string, AssetCreator[]>;
  releaseOptions: ReleaseOption[];
  today: string;
};

type ReviewSettings = Pick<
  ReviewIntake,
  "flags" | "releasesOn" | "checklistOn" | "coreOn" | "ocrOn" | "bulkOn" | "rejectedAutoDelete"
>;

function reviewSettings(flags: FeatureFlags): ReviewSettings {
  return {
    flags,
    releasesOn: photoReleasesEnabled(flags),
    checklistOn: checklistRequiredOnApprove(flags),
    coreOn: coreAssetsEnabled(flags),
    ocrOn: ocrPhiEnabled(flags),
    bulkOn: bulkActionsEnabled(flags),
    rejectedAutoDelete: rejectedAutoDeleteEnabled(flags),
  };
}

/** What each Review row shows beside the file (Branding, releases, checklist, PHI, Creators). */
export type ReviewRowExtras = Pick<
  ReviewIntake,
  "memberships" | "releasesByAsset" | "privacyByAsset" | "phiByAsset" | "creatorsByAsset"
>;

/** Uploader display names on the files (Review titles say names, not emails). */
async function withUploaderNames(listed: Asset[]): Promise<Asset[]> {
  const names = await uploaderNames(listed);
  return listed.map((asset) => {
    const email = uploaderEmail(asset.uploaded_by);
    const name = email ? names.get(email) : undefined;
    return name ? { ...asset, uploader_name: name } : asset;
  });
}

/** The row details for these files only (a batch), in a few queries. */
export async function reviewRowExtras(
  assets: readonly Asset[],
  settings: Pick<ReviewSettings, "coreOn" | "releasesOn" | "ocrOn">,
): Promise<ReviewRowExtras> {
  const ids = assets.map((asset) => asset.id);
  const [memberships, releaseMap, privacyByAsset, phiByAsset, creators] = await Promise.all([
    settings.coreOn ? coreMembershipsForAssets(ids) : Promise.resolve({}),
    settings.releasesOn ? listAssetReleases(ids) : Promise.resolve({} as Record<string, LinkedRelease[]>),
    settings.releasesOn ? listPrivacyState(ids) : Promise.resolve({} as Record<string, PrivacyState>),
    settings.ocrOn ? phiViewsForAssets(ids) : Promise.resolve({}),
    listAssetCreators(ids),
  ]);
  const releasesByAsset = Object.fromEntries(
    Object.entries(releaseMap).map(([id, list]) => [id, list.map((release) => toLinkedReleaseView(release, true))]),
  );
  return { memberships, releasesByAsset, privacyByAsset, phiByAsset, creatorsByAsset: Object.fromEntries(creators) };
}

/** Pending and sent-back files for the Review list (the whole queue, newest change first, up to 200). */
export async function loadReviewIntake(source?: AssetSource): Promise<ReviewIntake> {
  const flags = await getFeatureFlags();
  const settings = reviewSettings(flags);
  await Promise.all([enforceAssetExpiry(), enforceReleaseRestrictions()]);
  const [listed, facilities, kits, linkable] = await Promise.all([
    listAssets({ status: ["pending", "rejected"], source, includeAiTags: true, sort: "updated", limit: 200 }),
    listFacilities(),
    settings.coreOn ? listCoreKitOptions() : Promise.resolve([]),
    settings.releasesOn ? listLinkableReleases() : Promise.resolve([]),
  ]);
  const assets = await withUploaderNames(listed);
  const extras = await reviewRowExtras(assets, settings);
  return {
    ...settings,
    assets,
    facilities,
    kits,
    ...extras,
    releaseOptions: linkable.map(toReleaseOption),
    today: utcToday(),
  };
}

/** Most files of one upload or person read to group by time (older uploads with no batch id). */
const CLUSTER_READ_MAX = 500;

export type ReviewGroupSummary = { sources: string[]; pending: number; rejected: number; latest: string | null };

export type ReviewGroupBatch = {
  /** This batch's files, oldest first (the order the page shows them). */
  assets: Asset[];
  total: number;
  offset: number;
  hasMore: boolean;
  summary: ReviewGroupSummary;
};

function summaryOf(assets: readonly Asset[]): ReviewGroupSummary {
  const latest = assets.reduce<string | null>((max, asset) => (!max || asset.created_at > max ? asset.created_at : max), null);
  return {
    sources: [...new Set(assets.map((asset) => asset.source))],
    pending: assets.filter((asset) => asset.status !== "rejected").length,
    rejected: assets.filter((asset) => asset.status === "rejected").length,
    latest,
  };
}

function scopeFilter(scope: ReviewGroupScope): AssetListFilter {
  if (scope.kind === "batch") return { uploadBatchId: scope.batchId };
  if (scope.kind === "link") return { uploadLinkId: scope.linkId };
  if (scope.kind === "person") return { noUploadLink: true, uploaderKey: scope.uploader };
  return {
    uploaderKey: scope.uploader,
    source: ASSET_SOURCES.find((item) => item === scope.source),
    ...(scope.linkId ? { uploadLinkId: scope.linkId } : { noUploadLink: true }),
  };
}

/**
 * One Review upload or person, a screen at a time: only that group's files are read (its batch
 * id, link, or uploader; lib/screen-batches-rules.ts `reviewGroupScope`), oldest first, and the
 * read-time expiry and release checks run on the files of this batch. Older uploads grouped by
 * time read their uploader's files (up to 500) and are cut in memory. A key that is not a group
 * key reads the whole queue, as before. null when the group has no file waiting.
 */
export async function loadReviewGroupBatch(
  input: { source?: AssetSource; mode: ReviewGroupMode; key: string },
  window: { offset: number; limit: number },
): Promise<ReviewGroupBatch | null> {
  const scope = reviewGroupScope(input.key);
  const sql = scope && scope.kind !== "cluster";
  const base: AssetListFilter = { status: ["pending", "rejected"], source: input.source, ...(scope ? scopeFilter(scope) : {}) };
  if (scope?.kind === "cluster" && input.source && scope.source !== input.source) return null;

  const read = async (): Promise<ReviewGroupBatch | null> => {
    if (sql) {
      const [listed, total, summary] = await Promise.all([
        listAssets({ ...base, includeAiTags: true, sort: "created_asc", limit: window.limit, offset: window.offset }),
        countAssets(base),
        groupSummary(base),
      ]);
      if (total === 0) return null;
      return { assets: listed, total, offset: window.offset, hasMore: window.offset + listed.length < total, summary };
    }
    const listed = scope
      ? await listAssets({ ...base, includeAiTags: true, sort: "created_asc", limit: CLUSTER_READ_MAX })
      : await listAssets({ status: ["pending", "rejected"], source: input.source, includeAiTags: true, sort: "updated", limit: 200 });
    const group = groupReviewAssets(listed, input.mode).find((item) => item.key === input.key);
    if (!group) return null;
    const slice = group.assets.slice(window.offset, window.offset + window.limit);
    return {
      assets: slice,
      total: group.assets.length,
      offset: window.offset,
      hasMore: window.offset + slice.length < group.assets.length,
      summary: summaryOf(group.assets),
    };
  };

  let batch = await read();
  if (!batch || batch.assets.length === 0) return batch;
  // A file in this batch whose date passed or whose release ended is no longer waiting for review.
  const ids = batch.assets.map((asset) => asset.id);
  const [expired, restricted] = await Promise.all([enforceAssetExpiry({ assetIds: ids }), enforceReleaseRestrictions({ assetIds: ids })]);
  if (expired.expired.length > 0 || restricted.restricted.length > 0) batch = await read();
  if (!batch) return null;
  return { ...batch, assets: await withUploaderNames(batch.assets) };
}

async function groupSummary(filter: AssetListFilter): Promise<ReviewGroupSummary> {
  const built = buildAssetListFilter(filter);
  const { rows } = await db().query<{ sources: string[] | null; pending: number; rejected: number; latest: string | null }>(
    `select array_agg(distinct a.source::text) as sources,
            count(*) filter (where a.status <> 'rejected')::int as pending,
            count(*) filter (where a.status = 'rejected')::int as rejected,
            max(a.created_at)::text as latest
       from asset_library.assets a
       ${built.where}`,
    built.params,
  );
  const row = rows[0];
  return { sources: row?.sources ?? [], pending: row?.pending ?? 0, rejected: row?.rejected ?? 0, latest: row?.latest ?? null };
}

/** The Review page's own settings and pick lists (facilities, kits, releases) for a single group. */
export async function loadReviewPageSettings(): Promise<
  ReviewSettings & Pick<ReviewIntake, "facilities" | "kits" | "releaseOptions" | "today">
> {
  const flags = await getFeatureFlags();
  const settings = reviewSettings(flags);
  const [facilities, kits, linkable] = await Promise.all([
    listFacilities(),
    settings.coreOn ? listCoreKitOptions() : Promise.resolve([]),
    settings.releasesOn ? listLinkableReleases() : Promise.resolve([]),
  ]);
  return { ...settings, facilities, kits, releaseOptions: linkable.map(toReleaseOption), today: utcToday() };
}

/** Settings flags only (the batch route needs them for the row details). */
export async function loadReviewSettings(): Promise<ReviewSettings> {
  return reviewSettings(await getFeatureFlags());
}
