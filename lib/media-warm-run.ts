import "server-only";
import { getAssetForDownload } from "./assets";
import { brandTemplateWarmChains } from "./brand-template-logos";
import { buildCoreDownloadChecked, DownloadError } from "./core-generate";
import { LONG_EDGE_CORE_SIZES, type DownloadSize } from "./core-download";
import { enforceCoreKitRestrictions, getCoreKitDetail } from "./core-kits";
import { pickMonoMaster } from "./core-recolor";
import { isCoreVariantDownloadable } from "./core-variant-rules";
import { db } from "./db";
import { getActivePresetBySlug, listActiveDownloadPresets } from "./download-presets-db";
import type { DownloadPresetSpec } from "./download-presets";
import { isRasterImage } from "./core-cover";
import { engineMime, parseCloudinaryChain, parseDeliveryParts } from "./image-ops";
import { mediaDelivery } from "./media-delivery";
import { countDerivedWrites, engineCanRead, ensureDerivedFromOriginal, loadEngineSource, logEngineFailure, publicIdCandidates, readEngineOriginal } from "./media-engine-server";
import { planWarmItems, type WarmShareSetting } from "./media-warm-plan";
import { pdfPageCountFor } from "./pdf-source";
import { FileDeletedError } from "./live-write";
import { isMissingRelation } from "./pg-errors";
import { parsePurgedAt } from "./rejected-purge";
import { BRAND_SWATCHES } from "./svg-tint";
import type { LibraryShareMode } from "./library-share";

/**
 * Makes every size of one file (or the swatch downloads of one Branding kit) with the image engine
 * and keeps them in R2 under the keys the live routes read (lib/media-warm-plan.ts). A size already
 * in R2 is left alone, so running it again only fills what is missing. Never touches the original
 * and never logs a key, URL, or file name.
 */

export type WarmOutcome = {
  /** Every planned size was looked at (false: the time ran out first; call again). */
  complete: boolean;
  jobs: number;
  written: number;
  existed: number;
  failed: number;
  /** Short code when the file was not warmed at all. */
  reason?: "not_found" | "deleted" | "not_in_r2" | "not_drawable" | "no_kit";
};

const EMPTY: Omit<WarmOutcome, "reason"> = { complete: true, jobs: 0, written: 0, existed: 0, failed: 0 };

/** Distinct settings of live share links that hold this file (`/s` links; file links included). */
async function shareSettingsFor(assetId: string): Promise<WarmShareSetting[]> {
  try {
    const { rows } = await db().query<{
      access_mode: LibraryShareMode;
      watermark_enabled: boolean;
      watermark_text: string | null;
      watermark_position: string | null;
      watermark_style: string | null;
    }>(
      `select distinct l.access_mode, l.watermark_enabled, l.watermark_text, l.watermark_position,
              (to_jsonb(l)->>'watermark_style') as watermark_style
         from asset_library.library_share_links l
         join asset_library.collection_assets ca on ca.collection_id = l.collection_id
        where ca.asset_id = $1::uuid
          and l.active = true
          and (l.expires_at is null or l.expires_at > now())`,
      [assetId],
    );
    return rows.map((row) => ({
      accessMode: row.access_mode,
      watermark:
        row.access_mode === "watermarked"
          ? {
              enabled: row.watermark_enabled,
              text: row.watermark_text,
              position: row.watermark_position,
              style: row.watermark_style,
            }
          : null,
    })) as WarmShareSetting[];
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

async function embedPresetsFor(assetId: string): Promise<DownloadPresetSpec[]> {
  try {
    const { rows } = await db().query<{ preset_slug: string }>(
      `select distinct preset_slug from asset_library.embed_links where asset_id = $1::uuid and revoked_at is null`,
      [assetId],
    );
    const presets = await Promise.all(rows.map((row) => getActivePresetBySlug(row.preset_slug)));
    return presets.filter((preset): preset is NonNullable<typeof preset> => Boolean(preset));
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

async function inBrandingKit(assetId: string): Promise<boolean> {
  const { rows } = await db().query<{ ok: boolean }>(
    `select exists (select 1 from asset_library.core_kit_variants k where k.asset_id = $1::uuid) as ok`,
    [assetId],
  );
  return rows[0]?.ok === true;
}

let presetsCache: { at: number; value: DownloadPresetSpec[] } | null = null;
async function activePresets(): Promise<DownloadPresetSpec[]> {
  if (presetsCache && Date.now() - presetsCache.at < 60_000) return presetsCache.value;
  let value: DownloadPresetSpec[] = [];
  try {
    value = await listActiveDownloadPresets();
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  presetsCache = { at: Date.now(), value };
  return value;
}

/** Every size of one file. Stops starting new sizes at `deadline` (ms since epoch). */
export async function warmFile(assetId: string, deadline: number): Promise<WarmOutcome> {
  const asset = await getAssetForDownload(assetId);
  if (!asset) return { ...EMPTY, reason: "not_found" };
  if (parsePurgedAt(asset.purged_at)) return { ...EMPTY, reason: "deleted" };
  if (!engineMime(asset.mime_type)) return { ...EMPTY, reason: "not_drawable" };
  const media = await mediaDelivery({ rows: [asset] });
  // A storage-only file the engine can draw: the same stand-in URL its pages use.
  const standIn = media.storageOnlySource(asset);
  const base = standIn ? { ...asset, cloudinary_url: standIn } : asset;
  if (!base.cloudinary_url) return { ...EMPTY, reason: "not_drawable" };
  const parts = parseDeliveryParts(base.cloudinary_url);
  if (!parts) return { ...EMPTY, reason: "not_drawable" };
  const source = await loadEngineSource(asset.id, publicIdCandidates(parts));
  if (!source || source.purged) return { ...EMPTY, reason: source?.purged ? "deleted" : "not_found" };
  if (!source.r2Key) return { ...EMPTY, reason: "not_in_r2" };
  if (!engineCanRead(source)) return { ...EMPTY, reason: "not_drawable" };

  const isPdf = asset.mime_type.toLowerCase().split(";")[0]?.trim() === "application/pdf";
  const [presets, shares, embedPresets, brandingKit, pageCount] = await Promise.all([
    activePresets(),
    shareSettingsFor(asset.id),
    embedPresetsFor(asset.id),
    inBrandingKit(asset.id),
    // A failed count is retried later (the file is not saved as done); an unreadable PDF is null.
    isPdf
      ? pdfPageCountFor(asset.id, { strict: true }).then(
          (pages) => ({ pages, failed: false }),
          () => ({ pages: null, failed: true }),
        )
      : Promise.resolve({ pages: null, failed: false }),
  ]);
  const pdfPages = pageCount.pages;
  const items = planWarmItems(
    { ...base, tags: asset.tags, ai_tag_names: asset.ai_tag_names },
    {
      presets,
      shares,
      embedPresets,
      pdfPages,
      brandingKit,
      brandingChains: brandingKit ? brandTemplateWarmChains(asset.mime_type, asset.filename) : [],
      originalOnly: media.originalOnly(asset),
      cloudFallback: process.env.CLOUDINARY_CLOUD_NAME || "almdam",
    },
  );
  const out: WarmOutcome = { complete: true, jobs: items.length, written: 0, existed: 0, failed: 0 };
  // Pages past the first were not planned: count it as a failure so the file is tried again.
  if (pageCount.failed) out.failed++;
  if (items.length === 0) return out;
  // Read once, and only when a size is missing (a second run reads nothing).
  let original: Promise<Buffer> | null = null;
  const readOriginal = () => (original ??= readEngineOriginal(source));
  for (const item of items) {
    if (Date.now() >= deadline) {
      out.complete = false;
      break;
    }
    const itemParts = parseDeliveryParts(item.url);
    const job = itemParts ? parseCloudinaryChain(itemParts.chain, { mime: source.mime, extension: itemParts.extension }) : null;
    if (!job) {
      out.failed++;
      continue;
    }
    try {
      const made = await ensureDerivedFromOriginal(source, job, readOriginal);
      if (made.cache === "hit") out.existed++;
      else out.written++;
    } catch (error) {
      if (error instanceof FileDeletedError) return { ...EMPTY, reason: "deleted" };
      out.failed++;
      logEngineFailure("warm", asset.id, error);
    }
  }
  original = null;
  return out;
}

/** Long-edge sizes the Branding studio offers, plus Original (a swatch's Original is a raster too). */
const KIT_SIZES: DownloadSize[] = [{ kind: "original" }, ...LONG_EDGE_CORE_SIZES.map((edge) => ({ kind: "long" as const, edge }))];

/**
 * A Branding kit's PNG downloads, made by the real generator (lib/core-generate.ts) as a Viewer
 * would ask for them (the files most people see): the four brand colours when the kit has a file
 * a Viewer may download to recolour (the same master SVG or mono file the generator picks), and
 * every raster file a Viewer may download at each long-edge size (its Original is a plain
 * re-encode of the whole file, made on first download instead). The generator keeps each one in
 * R2 (tint sources under `tints/`, sizes under `derived/`); nothing is logged as a download. Every
 * one of those writes passes the delete guard (lib/live-write.ts), so nothing is written for a
 * file once it is deleted. A size is `written` when the engine wrote a copy, else `existed`.
 */
export async function warmKit(kitId: string, deadline: number): Promise<WarmOutcome> {
  await enforceCoreKitRestrictions([kitId]);
  const kit = await getCoreKitDetail(kitId);
  if (!kit) return { ...EMPTY, reason: "no_kit" };
  const visible = kit.variants.filter((file) => isCoreVariantDownloadable("viewer", file));
  const svgMaster = kit.tintable && kit.master_svg_asset_id ? (visible.find((file) => file.id === kit.master_svg_asset_id) ?? null) : null;
  const recolourFrom = svgMaster ?? pickMonoMaster(visible);
  const builds: { variant: Parameters<typeof buildCoreDownloadChecked>[1]; size: DownloadSize }[] = [];
  if (recolourFrom) {
    for (const swatch of BRAND_SWATCHES) {
      for (const size of KIT_SIZES) builds.push({ variant: { type: "swatch", hex: swatch.hex }, size });
    }
  }
  for (const file of visible) {
    if (!isRasterImage(file.mime_type, file.filename)) continue;
    for (const size of KIT_SIZES) {
      if (size.kind !== "original") builds.push({ variant: { type: "uploaded", assetId: file.id }, size });
    }
  }
  const out: WarmOutcome = { complete: true, jobs: builds.length, written: 0, existed: 0, failed: 0 };
  for (const build of builds) {
    if (Date.now() >= deadline) {
      out.complete = false;
      return out;
    }
    try {
      const made = await countDerivedWrites(() => buildCoreDownloadChecked(kitId, build.variant, build.size, "png", "viewer"));
      if (made.writes > 0) out.written++;
      else out.existed++;
    } catch (error) {
      out.failed++;
      // A file deleted mid-build is expected (the next pass leaves it out), not an engine failure.
      const deleted = error instanceof FileDeletedError || (error instanceof DownloadError && error.status === 404);
      if (!deleted) logEngineFailure("warm kit", kitId, error);
    }
  }
  return out;
}
