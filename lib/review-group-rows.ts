import "server-only";

import type { SessionUser } from "@/lib/auth";
import type { Asset } from "@/lib/assets";
import { pictureRole } from "@/lib/access-grant-rules";
import { presentForClient } from "@/lib/media-server";
import { mediaDelivery, mediaIdsOf } from "@/lib/media-delivery";
import { reviewAiNotes } from "@/lib/ai-analysis";
import { reviewAsksForAssets } from "@/lib/review-requests";
import { reviewRowExtras, type ReviewIntake, type ReviewRowExtras } from "@/lib/review-intake";
import type { ReviewAiNote } from "@/lib/ai-tag-sync-rules";
import type { ReviewAskView } from "@/lib/review-request-rules";
import type { WithMedia } from "@/lib/media";

/** One batch of Review rows as the page and `GET /api/review/group` send them. */
export type ReviewRowsBatch = ReviewRowExtras & {
  assets: WithMedia<Asset>[];
  aiNotes: Record<string, ReviewAiNote>;
  asksByAsset: Record<string, ReviewAskView[]>;
};

/**
 * Pictures, row details, AI notes (the description only for "See AI descriptions"), and review
 * requests for these files only: the work of one screen of rows.
 */
export async function reviewRowsFor(
  assets: Asset[],
  user: SessionUser,
  settings: Pick<ReviewIntake, "coreOn" | "releasesOn" | "ocrOn">,
): Promise<ReviewRowsBatch> {
  const [media, extras, aiNotes, asksByAsset] = await Promise.all([
    mediaDelivery({ assetIds: mediaIdsOf(assets) }),
    reviewRowExtras(assets, settings),
    reviewAiNotes(assets, user),
    reviewAsksForAssets(assets.map((asset) => asset.id), user),
  ]);
  return {
    assets: assets.map((asset) => presentForClient(pictureRole(user), asset, media)),
    ...extras,
    aiNotes,
    asksByAsset,
  };
}
