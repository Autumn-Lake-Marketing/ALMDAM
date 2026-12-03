/**
 * Every picture the live routes ask the image engine for, for one file: the chains the warm-up
 * (lib/media-warm-run.ts) makes ahead of time so a first view, download, share page, or Branding
 * download reads a stored copy instead of waiting for it to be drawn. Pure: built only from the
 * builders the pages and routes call, so each chain parses to the same job, and the same R2 key
 * (`derived/<source hash>/<sha256(job + ENGINE_VERSION)>.<ext>`), as the live request.
 *
 * - Display, clean: grid, large grid, detail, full, Branding thumbnail, Review size
 *   (`buildMediaUrls`, what Approvers and anyone who sees the file clean get).
 * - Display, marked: the same six sizes of the protected mark (`presentMediaForRole("guest")`:
 *   guests, and restricted, expired, or unapproved files below Approver).
 * - PDF pages 1 to 24 (`pdfPagesForClient`'s first window), clean and marked.
 * - Download sizes: every active shared size for the type, as staff download builds it
 *   (`staffDeliveryUrl`), and the size dialog's 240 and 1200 px previews.
 * - Share links: the share page's preview for each distinct live link setting (watermarked or
 *   full), and every size for Full links (`shareAssetDelivery`).
 * - Embeds: the size each live embed of this file serves.
 * - Branding kit files: the brand-template logo chains and the 8-bit palette copy.
 *
 * Branding downloads made from bytes (recoloured swatches) are warmed per kit by calling the real
 * generator (lib/media-warm-run.ts `warmKit`), not from here.
 */

import { cloudinaryTransform, protectedPreviewUrl, derivativeUrl } from "./cloudinary";
import { logoPngUrl } from "./brand-template-logo-url";
import { buildDownloadUrl, parseCloudinaryDelivery, presetsForMime, titleFromFilename, type DownloadPresetSpec } from "./download-presets";
import { embedRendersPdfPage } from "./embed-rules";
import { presentMediaForRole } from "./guest-preview";
import { buildMediaUrls, type MediaVariant } from "./media";
import { pdfPageTransforms, PDF_PAGE_WINDOW } from "./pdf-pages-rules";
import { shareAssetDelivery, SHARE_PREVIEW_PRESET, type ShareWatermark } from "./share-delivery";
import { CORE_PALETTE_TRANSFORM } from "./media-warm-rules";
import type { LibraryShareMode } from "./library-share";

export type WarmAsset = {
  id: string;
  cloudinary_public_id: string;
  /** The transform-key URL (`r2/<slot>` files included). For a storage-only file the engine draws, its stand-in. */
  cloudinary_url: string;
  filename: string;
  mime_type: string;
  width: number | null;
  height: number | null;
  has_alpha: boolean | null;
  tags: readonly string[];
  ai_tag_names: readonly string[];
};

export type WarmShareSetting = { accessMode: LibraryShareMode; watermark: ShareWatermark | null };

export type WarmContext = {
  /** Active shared download sizes (Original included; it is skipped). */
  presets: readonly DownloadPresetSpec[];
  /** Distinct settings of live share links (one entry per distinct watermark and mode). */
  shares: readonly WarmShareSetting[];
  /** Sizes live embeds of this file serve. */
  embedPresets: readonly DownloadPresetSpec[];
  /** PDF page count when known (only pages 2 to the first viewer window are added). */
  pdfPages: number | null;
  /** The file is in a Branding kit. */
  brandingKit: boolean;
  /** Brand-template logo chains for this file (lib/brand-template-logos.ts `brandTemplateWarmChains`). */
  brandingChains?: readonly string[];
  /** Only Original downloads (a storage-only file): no download sizes or Full-link sizes. */
  originalOnly?: boolean;
  /** CLOUDINARY_CLOUD_NAME or a stand-in: only part of the transform-key string. */
  cloudFallback: string;
};

export type WarmItem = { name: string; url: string };

/** The size dialog's previews (`GET /api/assets/[id]/download?preview=240|1200`). */
export const WARM_PREVIEW_WIDTHS = [240, 1200] as const;

const VARIANTS: readonly MediaVariant[] = ["grid", "gridLarge", "detail", "full", "core", "review"];

/**
 * The staff download URL for one size, exactly as `resolveStaffDownload` builds it (lib/staff-download.ts
 * calls this too), so the warmed key is the key a download reads.
 */
export function staffDeliveryUrl(
  asset: WarmAsset,
  preset: DownloadPresetSpec,
  options: { cloudFallback: string; width?: number | null; height?: number | null; crop?: Parameters<typeof buildDownloadUrl>[0]["crop"]; previewWidth?: number | null },
): string | null {
  const delivery = parseCloudinaryDelivery(asset.cloudinary_url);
  const cloudName = delivery?.cloudName || options.cloudFallback;
  const resourceType = delivery?.resourceType || (asset.mime_type.startsWith("video/") ? "video" : "image");
  return buildDownloadUrl({
    publicId: asset.cloudinary_public_id,
    resourceType,
    mime: asset.mime_type,
    title: titleFromFilename(asset.filename),
    filename: asset.filename,
    tags: [...asset.tags, ...asset.ai_tag_names],
    width: options.width ?? asset.width,
    height: options.height ?? asset.height,
    crop: options.crop ?? null,
    transparent: asset.has_alpha,
    preset,
    cloudName,
    sourceExtension: delivery?.extension ?? null,
    ...(options.previewWidth != null ? { attachment: false, displayWidth: options.previewWidth } : {}),
  });
}

export function planWarmItems(asset: WarmAsset, ctx: WarmContext): WarmItem[] {
  const out: WarmItem[] = [];
  const seen = new Set<string>();
  const add = (name: string, url: string | null | undefined) => {
    if (!url || !url.includes("/upload/") || seen.has(url)) return;
    seen.add(url);
    out.push({ name, url });
  };
  if (!asset.cloudinary_url || !asset.cloudinary_url.includes("/upload/")) return out;
  const mime = asset.mime_type.toLowerCase();
  if (mime.startsWith("video/")) return out;
  const identity = (url: string) => url;

  // Display: clean, and the protected mark (the same for every role that gets it).
  const clean = buildMediaUrls({ url: asset.cloudinary_url, mime: asset.mime_type, filename: asset.filename, clean: true }, identity);
  for (const variant of VARIANTS) add(`display ${variant}`, clean[variant]);
  const marked = presentMediaForRole("guest", { ...asset });
  if (marked.cloudinary_url !== asset.cloudinary_url) {
    // The bare mark itself: what a share page and a marked file's `cloudinary_url` load.
    add("marked", marked.cloudinary_url);
    const urls = buildMediaUrls({ url: marked.cloudinary_url, mime: marked.mime_type, filename: asset.filename, clean: false }, identity);
    for (const variant of VARIANTS) add(`marked ${variant}`, urls[variant]);
  }

  // PDF pages as the pager and the reader load them (page 1 too: its `pg_1` key differs from the
  // display sizes), up to the viewer's first window.
  if (mime === "application/pdf" && ctx.pdfPages && ctx.pdfPages >= 1) {
    for (let page = 1; page <= Math.min(ctx.pdfPages, PDF_PAGE_WINDOW); page++) {
      const sizes = pdfPageTransforms(page);
      add(`pdf page ${page} detail`, derivativeUrl(asset.cloudinary_url, asset.mime_type, sizes.detail, asset.filename));
      add(`pdf page ${page} full`, derivativeUrl(asset.cloudinary_url, asset.mime_type, sizes.full, asset.filename));
      add(`pdf page ${page} marked`, protectedPreviewUrl(asset.cloudinary_url, asset.mime_type, { assetId: asset.id, page }));
    }
  }

  // Download sizes, and the size dialog's previews of each (none for an Original-only file).
  const sizes = ctx.originalOnly ? [] : presetsForMime(ctx.presets, asset.mime_type).filter((preset) => preset.format !== "original");
  for (const preset of sizes) {
    add(`size ${preset.slug}`, staffDeliveryUrl(asset, preset, { cloudFallback: ctx.cloudFallback }));
    for (const width of WARM_PREVIEW_WIDTHS) {
      add(`size ${preset.slug} preview ${width}`, staffDeliveryUrl(asset, preset, { cloudFallback: ctx.cloudFallback, previewWidth: width }));
    }
  }
  for (const preset of ctx.originalOnly ? [] : [...ctx.presets].filter((p) => p.format === "original")) {
    for (const width of WARM_PREVIEW_WIDTHS) {
      add(`size ${preset.slug} preview ${width}`, staffDeliveryUrl(asset, preset, { cloudFallback: ctx.cloudFallback, previewWidth: width }));
    }
  }

  // Share links: the page's preview per distinct setting; Full links also hand out every size.
  for (const share of ctx.shares) {
    const label = `${share.accessMode}${share.watermark?.enabled ? ` ${share.watermark.style ?? "corner"} ${share.watermark.position ?? "se"}` : ""}`;
    const base = {
      publicId: asset.cloudinary_public_id,
      cloudinaryUrl: asset.cloudinary_url,
      mime: asset.mime_type,
      filename: asset.filename,
      cloudNameFallback: ctx.cloudFallback,
      accessMode: share.accessMode,
      watermark: share.watermark,
    };
    add(`share ${label} preview`, shareAssetDelivery({ ...base, preset: SHARE_PREVIEW_PRESET, attachment: false }));
    if (share.accessMode === "full") {
      for (const preset of sizes) add(`share full ${preset.slug}`, shareAssetDelivery({ ...base, preset }));
    }
  }

  // Embeds: what /e/<token> fetches (no attachment, no pixel size).
  for (const preset of ctx.embedPresets) {
    const delivery = parseCloudinaryDelivery(asset.cloudinary_url);
    add(
      `embed ${preset.slug}`,
      buildDownloadUrl({
        publicId: asset.cloudinary_public_id,
        resourceType: delivery?.resourceType || "image",
        mime: asset.mime_type,
        title: titleFromFilename(asset.filename),
        filename: asset.filename,
        tags: [...asset.tags, ...asset.ai_tag_names],
        preset,
        cloudName: delivery?.cloudName || ctx.cloudFallback,
        sourceExtension: delivery?.extension ?? null,
        attachment: false,
        // The same first-page rule /e/<token> uses for a PDF with a sized preset.
        pdfFirstPage: embedRendersPdfPage(asset.mime_type, preset.format),
      }),
    );
  }

  // Branding kit files: the brand-template logo chains and the palette copy Branding recolours from.
  if (ctx.brandingKit && mime.startsWith("image/")) {
    for (const [i, chain] of (ctx.brandingChains ?? []).entries()) add(`brand template ${i + 1}`, logoPngUrl(asset.cloudinary_url, chain));
    if (mime === "image/png") add("branding palette", cloudinaryTransform(asset.cloudinary_url, CORE_PALETTE_TRANSFORM));
  }
  return out;
}
