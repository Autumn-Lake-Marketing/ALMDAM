import "server-only";
import { db } from "./db";
import { isUuid } from "./assets";
import { parseCloudinaryChain, parseDeliveryParts } from "./image-ops";
import { getMediaBackendState } from "./media-delivery";
import { engineCanRead, ensureDerivedStored, loadEngineSource, logEngineFailure, publicIdCandidates } from "./media-engine-server";
import { WARM_MAX_FILES, warmUrlsFor } from "./media-warm-rules";

/**
 * With the image engine on, makes the grid and file-page pictures of new files and keeps them in
 * R2 (lib/media-warm-rules.ts), so their first view is a stored picture. Runs after the upload
 * answered (`after()`). Any failure is logged and skipped: the picture is then made on first view,
 * as before. With the engine off nothing runs.
 */
export async function warmEngineSizes(assetIds: readonly string[]): Promise<{ made: number }> {
  const ids = [...new Set(assetIds.filter(isUuid))].slice(0, WARM_MAX_FILES);
  if (ids.length === 0) return { made: 0 };
  const state = await getMediaBackendState();
  if (state.backend !== "r2") return { made: 0 };
  const { rows } = await db().query<{
    id: string;
    cloudinary_url: string | null;
    mime_type: string;
    filename: string;
    width: number | null;
    height: number | null;
    in_kit: boolean;
  }>(
    `select a.id::text as id, v.cloudinary_url, v.mime_type, a.filename,
            coalesce((to_jsonb(v)->>'original_width')::int, v.width) as width,
            coalesce((to_jsonb(v)->>'original_height')::int, v.height) as height,
            exists (select 1 from asset_library.core_kit_variants k where k.asset_id = a.id) as in_kit
       from asset_library.assets a
       join asset_library.asset_versions v on v.id = a.current_version_id
      where a.id = any($1::uuid[])`,
    [ids],
  );
  let made = 0;
  for (const row of rows) {
    const urls = warmUrlsFor({ cloudinaryUrl: row.cloudinary_url ?? "", mime: row.mime_type, filename: row.filename, width: row.width, height: row.height, brandingKit: row.in_kit });
    for (const url of urls) {
      try {
        const parts = parseDeliveryParts(url);
        if (!parts) continue;
        const source = await loadEngineSource(row.id, publicIdCandidates(parts));
        if (!source || !engineCanRead(source)) break;
        const job = parseCloudinaryChain(parts.chain, { mime: source.mime, extension: parts.extension });
        if (!job) continue;
        const stored = await ensureDerivedStored(source, job);
        if (stored.cache === "miss") made += 1;
      } catch (error) {
        logEngineFailure("warm", row.id, error);
      }
    }
  }
  return { made };
}
