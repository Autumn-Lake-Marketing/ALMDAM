import "server-only";

import { cloudinaryTransform } from "./cloudinary";
import { fetchMedia } from "./media-fetch";
import { mediaDelivery } from "./media-delivery";
import {
  VISION_MAX_BYTES,
  VISION_QUALITIES,
  visionBackdrop,
  visionChain,
  visionEdges,
  visionKind,
  type VisionKind,
} from "./mcp-vision-rules";

/**
 * The small picture view_asset sends an AI app (rules: lib/mcp-vision-rules.ts). The source is a
 * capped derivative (Cloudinary, or the image engine for files in R2), never the stored original;
 * the server then decodes it and writes a fresh JPEG within the size cap, with no metadata
 * (camera, GPS, or anything else embedded in the file).
 */

export type VisionPicture = { kind: VisionKind; data: Buffer; width: number; height: number };

export type VisionResult = { ok: true; picture: VisionPicture } | { ok: false; reason: string };

/** Alpha-weighted mean brightness of the visible pixels (0 to 1), or null when nothing is visible. */
async function visibleLuminance(bytes: Buffer): Promise<number | null> {
  const sharp = (await import("sharp")).default;
  const { data, info } = await sharp(bytes, { failOn: "none" })
    .resize(64, 64, { fit: "inside" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  let weight = 0;
  let sum = 0;
  for (let i = 0; i < data.length; i += info.channels) {
    const alpha = data[i + 3] / 255;
    if (alpha === 0) continue;
    weight += alpha;
    sum += alpha * ((0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]) / 255);
  }
  return weight > 0 ? sum / weight : null;
}

/**
 * Any decodable picture → a JPEG no wider or taller than the cap (never enlarged) and no bigger
 * than `maxBytes` (VISION_MAX_BYTES; tests pass a smaller one). See-through areas are flattened onto white, or dark grey for light art.
 */
export async function encodeVisionJpeg(
  bytes: Buffer,
  maxBytes: number = VISION_MAX_BYTES,
): Promise<{ data: Buffer; width: number; height: number }> {
  const sharp = (await import("sharp")).default;
  const options = { failOn: "none" as const, limitInputPixels: 100_000_000 };
  const meta = await sharp(bytes, options).metadata();
  const background = visionBackdrop(meta.hasAlpha ? await visibleLuminance(bytes) : null);
  for (const edge of visionEdges()) {
    for (const quality of VISION_QUALITIES) {
      const { data, info } = await sharp(bytes, options)
        .rotate()
        .resize({ width: edge, height: edge, fit: "inside", withoutEnlargement: true })
        .flatten({ background })
        .jpeg({ quality, mozjpeg: true })
        .toBuffer({ resolveWithObject: true });
      if (data.length <= maxBytes) return { data, width: info.width, height: info.height };
    }
  }
  throw new Error("vision picture over the size cap");
}

/** The capped derivative URL for one file, or null when the file has no picture to make. */
export function visionSourceUrl(source: string, mime: string, filename: string): string | null {
  const chain = visionChain(mime, filename);
  if (!chain || !source.includes("/upload/")) return null;
  const url = cloudinaryTransform(source, chain);
  return mime.toLowerCase().startsWith("video/") ? url.replace(/\.[a-z0-9]+$/i, ".jpg") : url;
}

/** Makes the picture for a file the caller may see clean (check visionRefusal first). */
export async function makeVisionPicture(file: {
  id: string;
  cloudinary_url: string;
  cloudinary_public_id: string;
  mime_type: string;
  filename: string;
}): Promise<VisionResult> {
  const kind = visionKind(file.mime_type, file.filename);
  if (!kind) return { ok: false, reason: "This kind of file has no picture. Its details are below." };
  const media = await mediaDelivery({ assetIds: [file.id] });
  const source = file.cloudinary_url || media.storageOnlySource(file) || "";
  const url = visionSourceUrl(source, file.mime_type, file.filename);
  if (!url) return { ok: false, reason: "ALMDAM has no preview of this file yet. Its details are below." };
  const response = await fetchMedia(media, url, { assetId: file.id, mime: file.mime_type }, { signal: AbortSignal.timeout(20_000) });
  if (!response.ok) return { ok: false, reason: "ALMDAM could not make the picture right now. Try again in a moment." };
  const fetched = Buffer.from(await response.arrayBuffer());
  try {
    const encoded = await encodeVisionJpeg(fetched);
    return { ok: true, picture: { kind, ...encoded } };
  } catch {
    return { ok: false, reason: "ALMDAM could not read this file's preview." };
  }
}

