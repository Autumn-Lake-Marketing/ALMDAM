/** How to auto-tag one library file. Pure: no Cloudinary or database I/O. */

export const CORE_UPLOADED_BY = "core-folder-import";

/** Temporary Cloudinary folder. Renditions are deleted after tags are read. */
export const AI_TAG_PREVIEW_FOLDER = "ai-tag-previews";

/** Long edge for PDF page 1 and SVG rasters sent to the tagging engines. */
export const AI_TAG_RENDITION_WIDTH = 1600;

export type TagSource = "original" | "rendition" | "skip";

export type TagSourceInput = {
  mimeType?: string | null;
  mime_type?: string | null;
  uploadedBy?: string | null;
  uploaded_by?: string | null;
};

function mimeBase(mime: string): string {
  return mime.toLowerCase().split(";")[0].trim();
}

export function isCoreAsset(asset: TagSourceInput): boolean {
  const uploadedBy = asset.uploadedBy ?? asset.uploaded_by ?? null;
  return uploadedBy === CORE_UPLOADED_BY;
}

type CoreVariantInput = TagSourceInput & {
  coreKitId?: string | null;
  core_kit_id?: string | null;
};

/** Core folder import or a row in core_kit_variants. Tagging still uses isCoreAsset. */
export function isCoreVariant(asset: CoreVariantInput): boolean {
  return isCoreAsset(asset) || Boolean(asset.coreKitId || asset.core_kit_id);
}

/** SQL boolean. The asset alias must be `a`. */
export const CORE_VARIANT_SQL = `(a.uploaded_by = '${CORE_UPLOADED_BY}' or exists (
  select 1 from asset_library.core_kit_variants v where v.asset_id = a.id
))`;

export function isSvgMime(mime: string): boolean {
  const base = mimeBase(mime);
  return base === "image/svg+xml" || base === "image/svg";
}

export function isPdfMime(mime: string): boolean {
  return mimeBase(mime) === "application/pdf";
}

/** Raster images the tagging engines can read directly. SVG is not raster. */
export function isRasterImageMime(mime: string): boolean {
  const base = mimeBase(mime);
  return base.startsWith("image/") && !isSvgMime(base);
}

/**
 * Core kit variants and unsupported types are `skip`.
 * PDFs (page 1) and SVGs are `rendition`. Other rasters are `original`.
 */
export function resolveTagSource(asset: TagSourceInput): TagSource {
  if (isCoreAsset(asset)) return "skip";
  const mime = asset.mimeType ?? asset.mime_type ?? "";
  if (isRasterImageMime(mime)) return "original";
  if (isPdfMime(mime) || isSvgMime(mime)) return "rendition";
  return "skip";
}

/** Cloudinary transformation for a temporary raster. Null when this mime is not a rendition. */
export function renditionTransform(mime: string): string | null {
  const width = `w_${AI_TAG_RENDITION_WIDTH}`;
  if (isPdfMime(mime)) return `pg_1,c_limit,${width},f_jpg`;
  if (isSvgMime(mime)) return `c_limit,${width},f_png`;
  return null;
}

/** Delivery URL of the raster the tagging upload fetches. Null when it cannot be built. */
export function renditionDeliveryUrl(cloudinaryUrl: string, mime: string): string | null {
  const transform = renditionTransform(mime);
  if (!transform || !cloudinaryUrl.includes("/upload/")) return null;
  return cloudinaryUrl.replace("/upload/", `/upload/${transform}/`);
}
