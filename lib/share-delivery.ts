/**
 * Public share delivery URLs. Composes `buildDownloadUrl`; does not change it.
 * Expiry is enforced on the share row and is never part of the URL.
 */

import {
  buildDownloadUrl,
  isOriginalOnlyMime,
  parseCloudinaryDelivery,
  titleFromFilename,
  type DownloadPresetSpec,
} from "./download-presets";
import { sanitizeWatermarkText, type LibraryShareMode, type WatermarkPosition } from "./library-share";
import { protectedMarkChain } from "./cloudinary";
import {
  DEFAULT_WATERMARK_TEXT,
  isWatermarkStyle,
  readableMarkLayer,
  type WatermarkStyle,
} from "./watermark-mark";

export type ShareWatermark = {
  enabled: boolean;
  text: string | null;
  position: WatermarkPosition | null;
  style?: WatermarkStyle | null;
};

/**
 * Watermarked delivery always carries a mark. A stored row with the mark
 * turned off is treated as a corner "Autumn Lake" mark. No data rewrite.
 */
export function resolvedShareWatermark(
  mode: LibraryShareMode,
  watermark: ShareWatermark | null | undefined,
): { text: string; position: WatermarkPosition; style: WatermarkStyle } | null {
  if (mode !== "watermarked") return null;
  const stored = sanitizeWatermarkText(watermark?.text ?? "");
  const forcedCorner = watermark?.enabled === false;
  const style = watermark?.style;
  return {
    text: stored || DEFAULT_WATERMARK_TEXT,
    position: watermark?.position ?? "se",
    style: forcedCorner ? "corner" : style && isWatermarkStyle(style) ? style : "corner",
  };
}

/** One Cloudinary path component. Readable on white and on dark images. */
export function watermarkLayer(
  text: string,
  position: WatermarkPosition,
  style: WatermarkStyle = "corner",
): string | null {
  // The same strong mark as restricted and guest previews (Oct 27, 2026, item 9).
  if (style === "tiled") return protectedMarkChain();
  return readableMarkLayer(text, style, position);
}

/** Original on a watermarked link becomes a jpg derivative. The stored file is not delivered. */
function presetForShare(preset: DownloadPresetSpec, mode: LibraryShareMode): DownloadPresetSpec {
  if (mode !== "watermarked" || preset.format !== "original") return preset;
  return {
    ...preset,
    slug: "watermarked",
    format: "jpg",
    max_width: preset.max_width ?? 1600,
    quality: preset.quality ?? 80,
    crop_aspect: null,
  };
}

function applyShareLayers(url: string, overlay: string | null, attachment: boolean): string {
  const marker = "/fl_attachment:";
  const at = url.indexOf(marker);
  if (at < 0) return url;
  const after = url.indexOf("/", at + marker.length);
  if (after < 0) return url;
  const prefix = url.slice(0, at);
  const attachmentPart = url.slice(at + 1, after);
  const suffix = url.slice(after);
  const parts = [prefix];
  if (overlay) parts.push(overlay);
  if (attachment) parts.push(attachmentPart);
  if (!overlay && !attachment) return `${prefix}${suffix}`;
  return `${parts.join("/")}${suffix}`;
}

export function buildShareDeliveryUrl(input: {
  publicId: string;
  resourceType: string;
  mime: string;
  title: string;
  filename?: string | null;
  preset: DownloadPresetSpec;
  cloudName: string;
  sourceExtension?: string | null;
  accessMode: LibraryShareMode;
  watermark?: ShareWatermark | null;
  /** False drops `fl_attachment` so a browser can render the image. Default true. */
  attachment?: boolean;
}): string | null {
  const mode = input.accessMode;
  const preset = presetForShare(input.preset, mode);
  const rasterize = mode === "watermarked" && isOriginalOnlyMime(input.mime);
  const url = buildDownloadUrl({
    publicId: input.publicId,
    resourceType: input.resourceType,
    mime: rasterize ? "image/jpeg" : input.mime,
    title: input.title,
    filename: input.filename,
    preset,
    cloudName: input.cloudName,
    sourceExtension: rasterize ? "jpg" : input.sourceExtension,
  });
  if (!url) return null;

  const mark = resolvedShareWatermark(mode, input.watermark);
  const overlay = mark ? watermarkLayer(mark.text, mark.position, mark.style) : null;
  return applyShareLayers(url, overlay, input.attachment !== false);
}

/** The picture a share page (/s) shows for each file (also warmed ahead of time, lib/media-warm-plan.ts). */
export const SHARE_PREVIEW_PRESET: DownloadPresetSpec = {
  name: "Preview",
  slug: "preview",
  format: "jpg",
  max_width: 1200,
  max_height: null,
  quality: 75,
  crop_aspect: null,
};

export function shareAssetDelivery(input: {
  publicId: string;
  cloudinaryUrl: string;
  mime: string;
  filename: string;
  preset: DownloadPresetSpec;
  cloudNameFallback: string;
  accessMode: LibraryShareMode;
  watermark?: ShareWatermark | null;
  attachment?: boolean;
}): string | null {
  const delivery = parseCloudinaryDelivery(input.cloudinaryUrl);
  return buildShareDeliveryUrl({
    publicId: input.publicId,
    resourceType: delivery?.resourceType || (input.mime.startsWith("video/") ? "video" : "image"),
    mime: input.mime,
    title: titleFromFilename(input.filename),
    filename: input.filename,
    preset: input.preset,
    cloudName: delivery?.cloudName || input.cloudNameFallback,
    sourceExtension: delivery?.extension ?? null,
    accessMode: input.accessMode,
    watermark: input.watermark,
    attachment: input.attachment,
  });
}
