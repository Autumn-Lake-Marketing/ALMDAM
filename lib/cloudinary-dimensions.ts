import { rememberAssetPixels } from "./assets";
import { deliveryAspect, parseCropRectangle, type PixelCrop } from "./download-crop";
import { lookupR2ImageSizes } from "./r2-dimensions";

export type CloudinaryImageSize = {
  width: number;
  height: number;
  hasAlpha: boolean | null;
};

/**
 * Pixel sizes by asset id, read from the R2 original with Sharp (lib/r2-dimensions.ts). Cloudinary's
 * Admin API is no longer asked (Cloudinary removal, Nov 2026); a file whose original is not in R2
 * stays without a size. (The file name is historical.)
 */
export async function lookupImageSizes(
  rows: readonly { id: string; publicId: string }[],
): Promise<{ ok: true; byId: Map<string, CloudinaryImageSize> } | { ok: false; reason: "unconfigured" | "failed" }> {
  const byId = new Map<string, CloudinaryImageSize>();
  if (rows.length === 0) return { ok: true, byId };
  for (const [id, size] of await lookupR2ImageSizes(rows.map((row) => row.id))) byId.set(id, size);
  return { ok: true, byId };
}

/** Read width and height when the row does not have them yet, then save them. */
export async function ensureStoredPixelSize(asset: {
  id: string;
  publicId: string;
  width: number | null;
  height: number | null;
  mime: string;
}): Promise<{ width: number; height: number } | { missing: true; reason: "unconfigured" | "failed" | "unknown" }> {
  if (asset.width && asset.height && asset.width > 0 && asset.height > 0) {
    return { width: asset.width, height: asset.height };
  }
  const mime = asset.mime.toLowerCase().split(";")[0]?.trim() ?? "";
  if (!mime.startsWith("image/") || mime === "image/svg+xml") return { missing: true, reason: "unknown" };
  const looked = await lookupImageSizes([{ id: asset.id, publicId: asset.publicId }]);
  if (!looked.ok) return { missing: true, reason: looked.reason };
  const size = looked.byId.get(asset.id);
  if (!size) return { missing: true, reason: "unknown" };
  await rememberAssetPixels(asset.id, size.width, size.height, size.hasAlpha);
  return { width: size.width, height: size.height };
}

/** Validate an optional crop. Missing pixels are filled in before the check. */
export async function prepareDownloadCrop(
  asset: { id: string; publicId: string; width: number | null; height: number | null; mime: string },
  preset: { format: string; crop_aspect?: string | null; transform?: string | null },
  raw: unknown,
): Promise<
  { ok: true; crop: PixelCrop | null; width: number | null; height: number | null } | { ok: false; error: string; status: number }
> {
  const aspect = deliveryAspect(preset);
  const asked = raw != null && raw !== "";
  let width = asset.width;
  let height = asset.height;
  if (asked && (width == null || height == null || width < 1 || height < 1)) {
    const filled = await ensureStoredPixelSize(asset);
    if ("missing" in filled) {
      if (filled.reason === "unconfigured") {
        return { ok: false, error: "The photo size could not be read.", status: 503 };
      }
      if (filled.reason === "failed") {
        return { ok: false, error: "The photo size could not be read.", status: 502 };
      }
      width = null;
      height = null;
    } else {
      width = filled.width;
      height = filled.height;
    }
  }
  const parsed = parseCropRectangle(raw, { width, height }, aspect);
  if (!parsed.ok) return { ok: false, error: parsed.error, status: 400 };
  return { ok: true, crop: parsed.crop, width, height };
}
