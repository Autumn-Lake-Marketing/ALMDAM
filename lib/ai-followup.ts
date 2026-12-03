import "server-only";

import { createHash } from "node:crypto";
import { analyzeAsset } from "./ai-analysis";
import { embedAssetIds } from "./embeddings";
import { dedupeKey } from "./notification-rules";
import { notify } from "./notifications";
import { isMissingRelation } from "./pg-errors";

/** One notice per batch. Ids and the review link only. */
export async function notifyApprovedPhi(assetIds: readonly string[]): Promise<void> {
  const ids = [...new Set(assetIds.filter(Boolean))].sort();
  if (ids.length === 0) return;
  const n = ids.length;
  const title = `${n} approved asset${n === 1 ? "" : "s"} flagged for PHI review`;
  const digest = createHash("sha256").update(ids.join(",")).digest("hex").slice(0, 16);
  try {
    await notify({
      kind: "phi_flagged",
      recipients: { capability: "review_queue" },
      title,
      linkPath: "/review?tab=phi",
      entity: { type: "asset", id: ids[0] },
      dedupeKey: dedupeKey("phi_flagged", [digest]),
    });
  } catch (error) {
    console.error("[notifications]", error instanceof Error ? error.name : "failed");
  }
}

/** After tagging settles. Analysis and embedding failures stay off the upload response. */
export async function runAfterUpload(assetIds: readonly string[]): Promise<void> {
  const flagged: string[] = [];
  for (const id of assetIds) {
    try {
      const outcome = await analyzeAsset(id);
      if (outcome.newlyApprovedReview) flagged.push(id);
    } catch (error) {
      if (!isMissingRelation(error)) console.warn(`[ai] ${id}: other`);
    }
  }
  await notifyApprovedPhi(flagged);
  try {
    await embedAssetIds(assetIds);
  } catch (error) {
    if (!isMissingRelation(error)) console.warn(`[ai] embed: other`);
  }
}
