import "server-only";

import { can, type Access } from "./access-grant-rules";
import { getAssetForDownload, isUuid } from "./assets";
import { slugFromName, type DownloadPresetSpec } from "./download-presets";
import { staffDeliveryUrl } from "./media-warm-plan";
import { mediaDelivery } from "./media-delivery";
import { getActivePresetBySlug } from "./download-presets-db";
import { getPersonalDownloadSize } from "./user-download-sizes";
import { parseOneOffDownload } from "./download-sizes";
import { prepareDownloadCrop } from "./cloudinary-dimensions";
import { enforceAssetExpiry, getExpiryBypassRole } from "./asset-expiry";
import { staffDownloadAllowed } from "./asset-expiry-rules";
import { assetExpiryEnabled, getFeatureFlags } from "./feature-flags";
import { enforceReleaseRestrictions } from "./photo-releases";
import { parsePurgedAt, purgedLabel } from "./rejected-purge";
import { originalDownloadUrl, originalRefFromRow } from "./originals";
import { VIEW_ONLY_ERROR, viewOnlyForPerson } from "./view-only-rules";

/**
 * One staff download decision, shared by `GET /api/assets/[id]/download` and the AI connector's
 * download links, so both apply the same rules: photo-release and expiry checks first, then
 * restricted (unless the expiry bypass role applies), archived, pending/rejected (approvers
 * only), purged, files the person only sees watermarked (view only, Oct 29, 2026, item 1), PDF and
 * storage-only files (Original only), shared sizes, personal sizes, one-off sizes, and crops. The
 * caller decides the response and logs the download.
 */
export type StaffDownloadInput = {
  assetId: string;
  /** Shared size slug. Missing means `original`. */
  preset?: string | null;
  /** Personal size id owned by this person. */
  sizeId?: string | null;
  /** One-off size. Null when none of w, h, fit, or fmt was sent. */
  custom?: { w: string | null; h: string | null; fit: string | null; fmt: string | null } | null;
  crop?: string | null;
  /** `?preview=240|1200`: the same picture without the attachment flag. The caller checks the width. */
  previewWidth?: number | null;
};

export type StaffDownloadResult =
  | {
      ok: true;
      /** Signed URL to redirect to. */
      url: string;
      kind: "original" | "derivative" | "preview";
      /** Null for previews (not logged as downloads). */
      log: { assetId: string; presetId: string | null; note: string | null } | null;
      filename: string;
      presetName: string;
    }
  | { ok: false; status: number; error: string };

export async function resolveStaffDownload(
  user: Access & { email: string },
  input: StaffDownloadInput,
): Promise<StaffDownloadResult> {
  const id = input.assetId;
  if (!isUuid(id)) return { ok: false, status: 404, error: "Not found" };
  const sizeId = input.sizeId?.trim() ?? "";
  const slug = input.preset?.trim().toLowerCase() || "original";
  const custom = input.custom ?? null;
  const previewWidth = input.previewWidth ?? null;

  const flagsPromise = getFeatureFlags();
  await Promise.all([enforceAssetExpiry({ assetIds: [id] }), enforceReleaseRestrictions({ assetIds: [id] })]);
  const [asset, flags, bypassRole] = await Promise.all([
    getAssetForDownload(id),
    flagsPromise,
    getExpiryBypassRole(),
  ]);
  if (!asset) return { ok: false, status: 404, error: "Not found" };
  if (parsePurgedAt(asset.purged_at)) {
    return { ok: false, status: 404, error: `${purgedLabel(asset.status)}.` };
  }

  if (
    asset.status === "restricted" &&
    !staffDownloadAllowed({
      status: asset.status,
      restrictionReason: asset.restriction_reason,
      role: user.role,
      bypassRole,
      expiryEnabled: assetExpiryEnabled(flags),
    })
  ) {
    return { ok: false, status: 403, error: "Downloads are off for restricted assets." };
  }
  if (asset.status === "archived") {
    return { ok: false, status: 403, error: "Downloads are off for archived assets." };
  }
  // Files waiting for review download only with the Review queue (Approvers and Admins). Someone asked
  // to review one file opens it on its page but does not download it.
  if ((asset.status === "pending" || asset.status === "rejected") && !can(user, "review_queue")) {
    return { ok: false, status: 404, error: "Not found" };
  }
  // Watermarked means view only: no size, preview, or original of a file this person only sees
  // with a watermark (Oct 29, 2026, item 1).
  if (viewOnlyForPerson(asset, user, id)) {
    return { ok: false, status: 403, error: VIEW_ONLY_ERROR };
  }

  let preset: DownloadPresetSpec;
  let presetId: string | null = null;
  let note: string | null = null;
  if (custom && !sizeId) {
    const parsed = parseOneOffDownload(custom);
    if (!parsed.ok) return { ok: false, status: 400, error: parsed.error };
    if (asset.mime_type.split(";")[0]?.trim() === "application/pdf") {
      return { ok: false, status: 400, error: "PDF files can only be downloaded as Original." };
    }
    preset = {
      name: "Custom size",
      slug: "custom",
      format: parsed.value.format,
      max_width: parsed.value.width,
      max_height: parsed.value.height,
      quality: null,
      crop_aspect: null,
      transform: parsed.value.transform,
    };
    note = parsed.value.note;
  } else if (sizeId) {
    if (!isUuid(sizeId)) return { ok: false, status: 404, error: "Unknown download size." };
    const personal = await getPersonalDownloadSize(sizeId, user.email);
    if (!personal) return { ok: false, status: 404, error: "Unknown download size." };
    preset = {
      name: personal.name,
      slug: slugFromName(personal.name) || "custom",
      format: personal.format,
      max_width: personal.max_width,
      max_height: personal.max_height,
      quality: null,
      crop_aspect: personal.crop_aspect,
      transform: personal.transform,
    };
  } else {
    const shared = await getActivePresetBySlug(slug);
    if (!shared) return { ok: false, status: 404, error: "Unknown download size." };
    if (asset.mime_type.split(";")[0]?.trim() === "application/pdf" && shared.format !== "original") {
      return { ok: false, status: 400, error: "PDF files can only be downloaded as Original." };
    }
    preset = shared;
    presetId = shared.id;
  }

  // Files over the Cloudinary limit: Original is the stored copy (a short-lived presigned R2
  // link, or a 60-second Supabase link for older rows). A file kept only in storage has no
  // other sizes.
  const storedOriginal = originalRefFromRow(asset);
  const media = await mediaDelivery({ rows: [asset] });
  const storageOnly = media.originalOnly(asset);
  if (storageOnly && (preset.format !== "original" || previewWidth != null)) {
    return { ok: false, status: 400, error: "This file can only be downloaded as Original." };
  }
  if (storedOriginal && preset.format === "original" && previewWidth == null) {
    let signed: string;
    try {
      signed = await originalDownloadUrl(storedOriginal, asset.filename);
    } catch (error) {
      console.error("[download]", asset.id, error instanceof Error ? error.message : "original link failed");
      return { ok: false, status: 503, error: "Could not open the original. Try again." };
    }
    return {
      ok: true,
      url: signed,
      kind: "original",
      log: { assetId: asset.id, presetId, note },
      filename: asset.filename,
      presetName: preset.name,
    };
  }

  const prepared = await prepareDownloadCrop(
    {
      id: asset.id,
      publicId: asset.cloudinary_public_id,
      width: asset.width,
      height: asset.height,
      mime: asset.mime_type,
    },
    preset,
    input.crop ?? null,
  );
  if (!prepared.ok) return { ok: false, status: prepared.status, error: prepared.error };

  // The same builder the warm-up uses (lib/media-warm-plan.ts), so a warmed size is this key.
  const url = staffDeliveryUrl(asset, preset, {
    cloudFallback: process.env.CLOUDINARY_CLOUD_NAME || "",
    width: prepared.width ?? asset.width,
    height: prepared.height ?? asset.height,
    crop: prepared.crop,
    previewWidth,
  });
  if (!url) {
    console.error("[download]", asset.id, "could not build a download", slug || "custom");
    return { ok: false, status: 400, error: "Could not build a download for this file." };
  }

  // A signed /api/media link from the image engine, relative: callers resolve it against the
  // request URL before redirecting. "" when the engine cannot make this size (no other backend).
  const ref = { assetId: asset.id, mime: asset.mime_type };
  const noSize = { ok: false as const, status: 400 as const, error: "This file can only be downloaded as Original." };
  if (previewWidth != null) {
    const previewUrl = media.url(url, ref, { audience: { kind: "link" }, lifetime: "view" });
    if (!previewUrl) return noSize;
    return { ok: true, url: previewUrl, kind: "preview", log: null, filename: asset.filename, presetName: preset.name };
  }
  const target = media.url(url, ref, { audience: { kind: "link" } });
  if (!target) return noSize;
  return {
    ok: true,
    url: target,
    kind: "derivative",
    log: { assetId: asset.id, presetId, note },
    filename: asset.filename,
    presetName: preset.name,
  };
}
