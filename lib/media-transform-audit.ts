/**
 * Every kind of Cloudinary transform ALMDAM asks for, built by the real builders (not copied
 * strings), so the engine tests and the bench cover exactly what the app sends. Pure. Add a row here when a new builder or chain appears.
 */

import { CLOUDINARY_CORE_THUMB, CLOUDINARY_DETAIL, CLOUDINARY_FULL, CLOUDINARY_GRID, CLOUDINARY_REVIEW, derivativeUrl, protectedPreviewUrl } from "./cloudinary";
import { cloudinaryDownloadTransform, type DownloadSize } from "./core-download";
import { buildDownloadUrl, buildSizePreviewUrl, type DownloadPresetSpec } from "./download-presets";
import { BUILTIN_DOWNLOAD_SIZES } from "./download-sizes";
import { guestPreviewUrl } from "./guest-preview";
import { logoPngUrl, logoRasterChain } from "./brand-template-logo-url";
import { buildShareDeliveryUrl } from "./share-delivery";

export type AuditedTransform = {
  /** Short name for reports. */
  name: string;
  /** Where the app builds it. */
  where: string;
  /** Unsigned delivery URL, as the builder returns it. */
  url: string;
  /** Stored file type the URL is built for. */
  mime: string;
};

export const AUDIT_CLOUD = "democloud";

export function auditSourceUrl(publicId: string, ext: string): string {
  return `https://res.cloudinary.com/${AUDIT_CLOUD}/image/upload/v1700000000/${publicId}.${ext}`;
}

const PHOTO = { publicId: "asset-library/audit/photo", ext: "jpg", mime: "image/jpeg" };
const LOGO = { publicId: "asset-library/audit/logo", ext: "png", mime: "image/png" };
const PDF = { publicId: "asset-library/audit/flyer", ext: "pdf", mime: "application/pdf" };
const SVG = { publicId: "asset-library/audit/mark", ext: "svg", mime: "image/svg+xml" };

type Source = typeof PHOTO;

function download(source: Source, preset: DownloadPresetSpec, extra?: Partial<Parameters<typeof buildDownloadUrl>[0]>): string | null {
  return buildDownloadUrl({
    publicId: source.publicId,
    resourceType: "image",
    mime: source.mime,
    title: "Audit file",
    filename: `audit.${source.ext}`,
    preset,
    cloudName: AUDIT_CLOUD,
    sourceExtension: source.ext,
    ...extra,
  });
}

/** The whole list. Rows whose builder refuses a source (null) are left out. */
export function auditedTransforms(): AuditedTransform[] {
  const rows: AuditedTransform[] = [];
  const add = (name: string, where: string, url: string | null, mime: string) => {
    if (url) rows.push({ name, where, url, mime });
  };

  // Display variants (lib/media.ts → derivativeUrl).
  for (const source of [PHOTO, LOGO, PDF, SVG]) {
    const base = auditSourceUrl(source.publicId, source.ext);
    const variants = { grid: CLOUDINARY_GRID, detail: CLOUDINARY_DETAIL, full: CLOUDINARY_FULL, core: CLOUDINARY_CORE_THUMB, review: CLOUDINARY_REVIEW };
    for (const [name, transform] of Object.entries(variants)) {
      add(`${name} (${source.ext})`, "lib/media.ts buildMediaUrls", derivativeUrl(base, source.mime, transform, `audit.${source.ext}`), source.mime);
    }
    // Guest text mark and restricted tiled mark, then the grid variant on top (presentForClient order).
    // Since Oct 26, 2026 (item 8) guests see the tiled mark too; the text mark stays listed because
    // the engine still draws l_text layers (share-link watermarks) and these rows check that.
    const guest = guestPreviewUrl(base, source.mime);
    add(`guest mark + grid (${source.ext})`, "lib/guest-preview.ts", guest && derivativeUrl(guest, "image/jpeg", CLOUDINARY_GRID), source.mime);
    const tiled = protectedPreviewUrl(base, source.mime, { assetId: "00000000-0000-4000-8000-000000000001" });
    add(`restricted tiled mark + detail (${source.ext})`, "lib/cloudinary.ts protectedPreviewUrl", tiled && derivativeUrl(tiled, "image/jpeg", CLOUDINARY_DETAIL), source.mime);
  }

  // Download sizes (built-in rows with their stored chains), photo and logo.
  for (const size of BUILTIN_DOWNLOAD_SIZES) {
    add(`download ${size.slug} (photo)`, "lib/download-presets.ts buildDownloadUrl", download(PHOTO, size), PHOTO.mime);
    add(`download ${size.slug} (logo png)`, "lib/download-presets.ts buildDownloadUrl", download(LOGO, size, { transparent: true }), LOGO.mime);
  }
  // Composed sizes (shared presets without a stored chain), a one-off size, an explicit crop, and the sizes-dialog preview.
  const composed: DownloadPresetSpec = { name: "Web large", slug: "web-large", format: "jpg", max_width: 1600, max_height: null, quality: 80, crop_aspect: null };
  const square: DownloadPresetSpec = { name: "Social square", slug: "social-square", format: "jpg", max_width: 1080, max_height: 1080, quality: 85, crop_aspect: "1:1" };
  add("download composed web-large", "lib/download-presets.ts buildDownloadUrl", download(PHOTO, composed), PHOTO.mime);
  add("download composed social-square (photo)", "lib/download-presets.ts buildDownloadUrl", download(PHOTO, square), PHOTO.mime);
  add("download composed social-square (logo)", "lib/download-presets.ts buildDownloadUrl", download(LOGO, square, { transparent: true }), LOGO.mime);
  add("download webp one-off", "lib/download-sizes.ts parseOneOffDownload", download(PHOTO, { ...composed, slug: "custom", format: "webp", transform: "c_limit,w_900,h_900/f_webp/cs_srgb" }), PHOTO.mime);
  add(
    "download explicit crop",
    "lib/download-crop.ts placeExplicitCrop",
    download(PHOTO, square, { width: 4000, height: 3000, crop: { x: 500, y: 200, w: 2400, h: 2400 } }),
    PHOTO.mime,
  );
  add("sizes dialog preview 240", "lib/download-presets.ts buildSizePreviewUrl", buildSizePreviewUrl({
    publicId: PHOTO.publicId, resourceType: "image", mime: PHOTO.mime, title: "Audit file", preset: square, cloudName: AUDIT_CLOUD, sourceExtension: "jpg",
  }, 240), PHOTO.mime);
  add("svg square raster", "lib/download-presets.ts buildDownloadUrl", download(SVG, square), SVG.mime);

  // Share links: watermarked corner, cover, tiled; full delivery; watermarked Original.
  const original: DownloadPresetSpec = { name: "Original", slug: "original", format: "original", max_width: null, max_height: null, quality: null, crop_aspect: null };
  for (const style of ["corner", "cover", "tiled"] as const) {
    add(`share watermark ${style}`, "lib/share-delivery.ts buildShareDeliveryUrl", buildShareDeliveryUrl({
      publicId: PHOTO.publicId, resourceType: "image", mime: PHOTO.mime, title: "Audit file", preset: composed, cloudName: AUDIT_CLOUD,
      sourceExtension: "jpg", accessMode: "watermarked", watermark: { enabled: true, text: "Autumn Lake", position: "se", style },
    }), PHOTO.mime);
  }
  add("share watermarked original", "lib/share-delivery.ts buildShareDeliveryUrl", buildShareDeliveryUrl({
    publicId: PHOTO.publicId, resourceType: "image", mime: PHOTO.mime, title: "Audit file", preset: original, cloudName: AUDIT_CLOUD,
    sourceExtension: "jpg", accessMode: "watermarked", watermark: { enabled: true, text: "Autumn Lake", position: "nw", style: "corner" },
  }), PHOTO.mime);
  add("share watermarked pdf preview", "lib/share-delivery.ts buildShareDeliveryUrl", buildShareDeliveryUrl({
    publicId: PDF.publicId, resourceType: "image", mime: PDF.mime, title: "Audit file", preset: original, cloudName: AUDIT_CLOUD,
    sourceExtension: "pdf", accessMode: "watermarked", watermark: { enabled: true, text: "Autumn Lake", position: "sw", style: "corner" }, attachment: false,
  }), PDF.mime);

  // Brand templates (trim, crop, colorize, scale, 8-bit RGBA PNG).
  const logoBase = auditSourceUrl(LOGO.publicId, LOGO.ext);
  add("brand print trimmed + tint", "lib/brand-template-logo-url.ts", logoPngUrl(logoBase, logoRasterChain({ edge: 3000, tint: "f36329", scaleHeight: null, trim: true })), LOGO.mime);
  add("brand print untrimmed", "lib/brand-template-logo-url.ts", logoPngUrl(logoBase, logoRasterChain({ edge: 3000, tint: null, scaleHeight: null, trim: false })), LOGO.mime);
  add("brand svg measure", "lib/brand-template-logo-url.ts", logoPngUrl(auditSourceUrl(SVG.publicId, SVG.ext), logoRasterChain({ edge: 1600, tint: null, scaleHeight: null, trim: false })), SVG.mime);
  add(
    "brand email crop + scale",
    "lib/brand-template-logo-url.ts",
    logoPngUrl(logoBase, logoRasterChain({ edge: 800, tint: null, scaleHeight: 208, trim: true, crop: { x: 10, y: 20, width: 600, height: 240 } })),
    LOGO.mime,
  );

  // Core kit downloads (lib/core-download.ts cloudinaryDownloadTransform) and the mono 8-bit palette master.
  const coreSizes: [string, DownloadSize][] = [
    ["original png", { kind: "original" }],
    ["preset app icon", { kind: "preset", id: "app_icon" }],
    ["unnamed 640", { kind: "unnamed", longEdge: 640 }],
    ["freeform 1200", { kind: "freeform", width: 1200 }],
    ["simple medium", { kind: "simple", id: "medium" }],
    ["custom 2400 wide at 300 dpi", { kind: "custom", axis: "width", px: 2400, dpi: 300 }],
    ["limit 1000x400", { kind: "limit", maxWidth: 1000, maxHeight: 400 }],
  ];
  for (const [name, size] of coreSizes) {
    for (const format of ["png", "jpeg"] as const) {
      const chain = cloudinaryDownloadTransform(size, format);
      add(`core ${name} ${format}`, "lib/core-download.ts cloudinaryDownloadTransform", logoBase.replace("/upload/", `/upload/${chain}/`), LOGO.mime);
    }
  }
  add("core mono 8-bit palette", "lib/core-generate.ts recoloredMonoPng", logoBase.replace("/upload/", "/upload/fl_png8,f_png/"), LOGO.mime);
  return rows;
}
