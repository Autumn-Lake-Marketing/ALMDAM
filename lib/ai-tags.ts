import "server-only";
import { after } from "next/server";
import { isUuid, type AiTag } from "./assets";
import { db } from "./db";

export {
  AI_TAG_CATEGORIZATION,
  AI_TAG_DENYLIST,
  AI_TAG_ENGINES,
  AI_TAG_MAX,
  AI_TAG_MIN_CONFIDENCE,
  mergeAiTags,
  parseCategorizationTags,
  parseEngineTags,
} from "./ai-tag-rules";

export { isCoreAsset, renditionDeliveryUrl, renditionTransform, resolveTagSource } from "./ai-tag-source";

export type { AiTag };

export type AiTagJob = {
  assetId: string;
  cloudinaryPublicId: string;
  mimeType: string;
  cloudinaryUrl?: string;
  uploadedBy?: string | null;
};

function warnTag(assetId: string, reason: string): void {
  console.warn(`[ai-tags] ${assetId}: ${reason}`);
}

function failureReason(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * After the upload response, run the app's own image reading and embeddings. Cloudinary
 * categorization add-ons are not requested; the reading's keywords become the file's AI tags.
 */
export function scheduleAiTagging(jobs: AiTagJob[]): void {
  const candidates = jobs.filter((job) => isUuid(job.assetId));
  if (candidates.length === 0) return;
  // With the image engine on, the grid and file-page pictures are made now, beside the reading,
  // so the first view does not wait for them (lib/media-warm.ts; nothing runs with it off).
  after(async () => {
    try {
      const { warmEngineSizes } = await import("./media-warm");
      await warmEngineSizes(candidates.map((job) => job.assetId));
    } catch (error) {
      warnTag(candidates[0]?.assetId ?? "warm", failureReason(error));
    }
  });
  // Videos: queue the 720p preview and poster for the video worker and start it
  // (lib/video-previews.ts; nothing happens for other files or before the migration).
  after(async () => {
    try {
      const { queueVideoPreviews } = await import("./video-previews");
      if ((await queueVideoPreviews(candidates.map((job) => job.assetId))) > 0) {
        const { dispatchVideoWorker } = await import("./video-dispatch");
        await dispatchVideoWorker();
      }
    } catch (error) {
      warnTag(candidates[0]?.assetId ?? "video", failureReason(error));
    }
  });
  after(async () => {
    try {
      const { runAfterUpload } = await import("./ai-followup");
      await runAfterUpload(candidates.map((job) => job.assetId));
    } catch (error) {
      warnTag(candidates[0]?.assetId ?? "schedule", failureReason(error));
    }
  });
}

/** Removes one AI tag from a file and remembers it, so the next image reading leaves it off. */
export async function removeAiTag(assetId: string, name: string, removedBy: string | null = null): Promise<boolean> {
  if (!isUuid(assetId)) return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  const { rowCount } = await db().query(
    `delete from asset_library.asset_ai_tags aat
      using asset_library.ai_tags t
      where aat.ai_tag_id = t.id
        and aat.asset_id = $1::uuid
        and lower(t.name) = lower($2)`,
    [assetId, trimmed],
  );
  const removed = (rowCount ?? 0) > 0;
  if (removed) {
    const { rememberAiTagRemoval } = await import("./ai-tag-sync");
    await rememberAiTagRemoval(assetId, trimmed, removedBy);
  }
  return removed;
}
