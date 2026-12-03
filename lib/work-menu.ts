import "server-only";
import { can, type Access } from "./access-grant-rules";
import { countNewAssetRequests } from "./asset-requests";
import { assetRequestsEnabled, type FeatureFlags } from "./feature-flags";
import { countAssetsAwaitingReview } from "./review-count";
import { workMenuGroups, workShortcuts, type WorkLink } from "./work-menu-rules";

/**
 * The common work shortcuts for Admin and Settings (redesign mix), with the same counts the header
 * shows. Counts are read only for queues the person can open.
 */
export async function loadWorkShortcuts(access: Access, flags: FeatureFlags, currentHref?: string): Promise<WorkLink[]> {
  const [review, requests] = await Promise.all([
    can(access, "review_queue") ? countAssetsAwaitingReview() : Promise.resolve(0),
    assetRequestsEnabled(flags) && can(access, "requests") ? countNewAssetRequests() : Promise.resolve(0),
  ]);
  return workShortcuts(workMenuGroups(access, flags, { review, requests }), currentHref);
}
