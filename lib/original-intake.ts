import "server-only";
import { randomUUID } from "node:crypto";
import type { StoredOriginal } from "./assets";
import { engineOnlyDeliveryUrl, engineOnlyExtension, engineOnlyPublicId, storageOnlyPublicId, videoOnlyDeliveryUrl } from "./large-upload";
import { engineDraws, type IntakeState } from "./original-intake-rules";
import { r2OriginalsActive } from "./originals";
import { putOriginalObject, R2_NOT_CONFIGURED } from "./r2";
import { isVideoMime, videoExtension } from "./video-media-rules";
import { r2ObjectKey } from "./r2-plan";

/**
 * Server side of "every new file keeps its original in R2, and only there"
 * (lib/original-intake-rules.ts): the state for this request, a server-made original written to
 * R2 (Dropbox and Core imports, AI uploads), and the identity a new file gets. Nothing here calls
 * Cloudinary (Cloudinary removal, Nov 2026).
 */

export async function intakeState(): Promise<IntakeState> {
  return { r2Originals: await r2OriginalsActive() };
}

export { engineDraws };

/**
 * Write `bytes` as a new R2 original under the slot (the asset or version id the row will get).
 * Null when R2 originals are not active, so callers can always call it.
 */
export async function storeOriginalBytes(
  state: IntakeState,
  input: { slotId: string; bytes: Buffer; mime: string; width?: number | null; height?: number | null },
): Promise<StoredOriginal | null> {
  if (!state.r2Originals) return null;
  const key = r2ObjectKey(input.slotId, randomUUID());
  await putOriginalObject(key, input.bytes, input.mime || "application/octet-stream");
  return { storage: "r2", path: key, bytes: input.bytes.length, width: input.width ?? null, height: input.height ?? null };
}

/** `cloudinary_public_id` and `cloudinary_url` for a file the engine draws from R2 (`r2/<slot>`). */
export function engineOnlyIdentity(input: { slotId: string; filename: string; mime: string }): {
  publicId: string;
  url: string;
} {
  const publicId = engineOnlyPublicId(input.slotId);
  const url = engineOnlyDeliveryUrl(
    publicId,
    engineOnlyExtension(input.filename, input.mime),
    process.env.CLOUDINARY_CLOUD_NAME || "almdam",
  );
  return { publicId, url };
}

/**
 * The identity of a new R2 file: `r2/<slot>` (with a transform-key URL the engine reads) when the
 * engine draws it; a video gets `r2/<slot>` with a `video/upload` URL (played from R2, pictures
 * from its poster frame; any size, part C); anything else is `storage-only/<slot>` with no URL
 * (file-type card, Original only). The column names keep "cloudinary" because they are the
 * transform keys; no Cloudinary file exists.
 */
export function intakeIdentity(input: { slotId: string; filename: string; mime: string; size: number | null }): {
  publicId: string;
  url: string;
} {
  if (isVideoMime(input.mime)) {
    const publicId = engineOnlyPublicId(input.slotId);
    return {
      publicId,
      url: videoOnlyDeliveryUrl(publicId, videoExtension(input.filename, input.mime), process.env.CLOUDINARY_CLOUD_NAME || "almdam"),
    };
  }
  if (engineDraws({ mime: input.mime, size: input.size })) return engineOnlyIdentity(input);
  return { publicId: storageOnlyPublicId(input.slotId), url: "" };
}

/**
 * Pixel size and transparency from the bytes (Sharp; loaded only when needed). `complete: false`
 * when `bytes` is only the start of the file.
 */
export async function probeOriginal(bytes: Buffer, mime: string, options: { complete?: boolean } = {}) {
  const { probePixels } = await import("./original-probe");
  return probePixels(bytes, mime, options);
}

export type IntakeResult = {
  cloudinaryPublicId: string;
  cloudinaryUrl: string;
  width: number | null;
  height: number | null;
  hasAlpha: boolean | null;
  /** Pass to insertAsset / addAssetVersion. */
  original: StoredOriginal;
};

/**
 * One file the server already holds in memory (Dropbox and Core imports, AI app uploads): the
 * original goes to R2 and the file gets its identity from {@link intakeIdentity}. Refuses with a
 * plain message when R2 is not set up.
 */
export async function intakeBuffer(
  state: IntakeState,
  input: { slotId: string; bytes: Buffer; mime: string; filename: string },
): Promise<IntakeResult> {
  const original = await storeOriginalBytes(state, { slotId: input.slotId, bytes: input.bytes, mime: input.mime });
  if (!original) throw new Error(R2_NOT_CONFIGURED);
  const pixels = await probeOriginal(input.bytes, input.mime);
  const identity = intakeIdentity({ slotId: input.slotId, filename: input.filename, mime: input.mime, size: input.bytes.length });
  return {
    cloudinaryPublicId: identity.publicId,
    cloudinaryUrl: identity.url,
    width: pixels?.width ?? null,
    height: pixels?.height ?? null,
    hasAlpha: pixels?.hasAlpha ?? null,
    original: { ...original, width: pixels?.width ?? null, height: pixels?.height ?? null },
  };
}
