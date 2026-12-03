// Record asset rows after the browser has uploaded files directly to R2 and/or Cloudinary with
// server-issued signatures. JSON only — no file bytes.

import { randomUUID } from "node:crypto";
import { NextResponse } from "next/server";
import { requireCapability } from "@/lib/auth";
import { actorLabel } from "@/lib/auth-rules";
import { insertAsset, isUuid, parsePixelPair } from "@/lib/assets";
import { scheduleAiTagging, type AiTagJob } from "@/lib/ai-tags";
import { checklistRequiredOnApprove, getFeatureFlag, getFeatureFlags } from "@/lib/feature-flags";
import { uploadLinkRecordStatus } from "@/lib/upload-link-status";
import { mergeRegionIds, parseRegionIds } from "@/lib/region-rules";
import { pendingBatchNotice } from "@/lib/asset-expiry";
import { titleFromFilename } from "@/lib/download-presets";
import { staffExpiry as staffExpiryFor } from "@/lib/upload-defaults";
import { createCoreKit, CoreKitError, kitFromUploadBatch, sanitizeLabel } from "@/lib/core-kits";
import { prefillTags } from "@/lib/embedded-metadata";
import { verifyUploadedAsset, type VerifiedUpload } from "@/lib/upload-register";
import { savePosterFromUpload } from "@/lib/video-previews";
import {
  ACCESS_REQUIRED,
  accessCookieName,
  cookieHeaderValue,
  EMAIL_RE,
  readAccessSession,
} from "@/lib/link-access";
import { fileTooLargeMessage } from "@/lib/large-upload";
import { MAX_ORIGINAL_BYTES, SUPABASE_ORIGINAL_MAX_BYTES } from "@/lib/originals-config";
import {
  formatSubmitter,
  getOpenUploadLinkByToken,
  LINK_GONE_MESSAGE,
  maxFileBytes,
  maxFiles,
  mimeAllowed,
  parseTagList,
} from "@/lib/upload-links";
import {
  resolveUploadSubmitterKey,
  uploadSubmitterCookieName,
  uploadSubmitterCookieOptions,
} from "@/lib/upload-submitter";
import { hashUploadSubmitter, recordUploadSubmitter } from "@/lib/upload-submitter-db";
import { creatorsForLinkUpload, creatorsForUpload, uploaderCreator, withUploaderName, type CreatorDraft } from "@/lib/creator-rules";
import { CreatorError, resolveCreators } from "@/lib/creators";

export const runtime = "nodejs";
// Originals up to 512 MB are streamed back from storage and hashed before the row is written.
export const maxDuration = 300;

type IncomingAsset = {
  id?: unknown;
  cloudinary_public_id?: unknown;
  cloudinary_url?: unknown;
  filename?: unknown;
  mime_type?: unknown;
  file_size_bytes?: unknown;
  content_sha256?: unknown;
  width?: unknown;
  height?: unknown;
  has_alpha?: unknown;
  /** Set when the original went to Storage (over the Cloudinary limit). */
  original_storage_path?: unknown;
  /** "r2" for new uploads; absent or "supabase" for the older Storage path. */
  original_storage?: unknown;
  original_width?: unknown;
  original_height?: unknown;
  /** Hash of the reduced Cloudinary copy, when one was made. */
  cloudinary_sha256?: unknown;
  /** Videos: a poster frame the browser took (small JPEG data URL; lib/video-previews.ts). */
  video_poster?: unknown;
};

export async function POST(request: Request) {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const {
    facility_ids,
    region_ids,
    uploaded_by,
    tags,
    assets,
    upload_link_token,
    submitter_name,
    submitter_email,
    preset_tags,
    core_kit,
    expires_on,
    expiry_action,
    creators: creatorsRaw,
  } = body as {
    facility_ids?: unknown;
    /** Optional regions (Settings → Library → Regions); unknown ids are ignored. */
    region_ids?: unknown;
    uploaded_by?: unknown;
    tags?: unknown;
    assets?: unknown;
    upload_link_token?: unknown;
    submitter_name?: unknown;
    submitter_email?: unknown;
    preset_tags?: unknown;
    core_kit?: unknown;
    expires_on?: unknown;
    expiry_action?: unknown;
    /**
     * "Who made this?". Staff uploads: missing means the uploader. Outside upload links: required
     * when the link's "Require who made this" is on; otherwise blank credits the submitter.
     */
    creators?: unknown;
  };

  if (!Array.isArray(assets) || assets.length === 0) {
    return NextResponse.json({ error: "No assets provided." }, { status: 400 });
  }

  const token =
    typeof upload_link_token === "string" && upload_link_token.trim() ? upload_link_token.trim() : "";
  if (token && !(await getFeatureFlag("public_upload_links_enabled"))) {
    return NextResponse.json({ error: "Uploads are turned off." }, { status: 403 });
  }
  const link = token ? await getOpenUploadLinkByToken(token) : null;
  if (token && !link) {
    return NextResponse.json({ error: LINK_GONE_MESSAGE }, { status: 410 });
  }
  let accessEmail: string | null = null;
  if (link) {
    const access = readAccessSession(
      link,
      cookieHeaderValue(request, accessCookieName(link.token)),
    );
    if (!access.granted) {
      return NextResponse.json({ error: ACCESS_REQUIRED }, { status: 403 });
    }
    accessEmail = access.email;
  }

  let staffEmail: string | null = null;
  // Staff uploads record who made each file: the form's "Who made this?", else the uploader.
  // Outside upload links take typed names (checked below); blank on a link that does not require
  // them leaves `creators` unset, so the database credits the submitter.
  let creators: CreatorDraft[] | undefined;
  if (!link) {
    const auth = await requireCapability("upload");
    if (auth instanceof NextResponse) return auth;
    staffEmail = auth.email;
    const uploader = uploaderCreator(auth, typeof uploaded_by === "string" ? uploaded_by : null, auth.displayName);
    const parsed = creatorsForUpload(creatorsRaw, uploader);
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
    try {
      creators = withUploaderName(await resolveCreators(parsed.creators), uploader);
    } catch (error) {
      if (error instanceof CreatorError) return NextResponse.json({ error: error.message }, { status: 400 });
      throw error;
    }
  }

  let facilityIds = Array.isArray(facility_ids)
    ? facility_ids.map((id) => String(id).trim()).filter((id) => id && id !== "null")
    : [];
  let regionIds = parseRegionIds(region_ids);
  const coreUpload = Boolean(core_kit && typeof core_kit === "object");
  let uploadedBy =
    typeof uploaded_by === "string" && uploaded_by.trim() ? uploaded_by.trim() : null;
  if (staffEmail && !coreUpload) {
    uploadedBy = actorLabel(typeof uploaded_by === "string" ? uploaded_by : "", staffEmail);
  }
  let tagList = String(typeof tags === "string" ? tags : "")
    .split(",")
    .map((t) => t.trim())
    .filter(Boolean);
  let autoTags: string[] = [];
  let source: "manual" | "upload_link" = "manual";
  let status: "pending" | "approved" = "pending";
  let uploadLinkId: string | null = null;
  let linkCap = MAX_ORIGINAL_BYTES;
  let countCap = 50;

  if (link) {
    const name = typeof submitter_name === "string" ? submitter_name : "";
    const email = typeof submitter_email === "string" ? submitter_email : "";
    const emailForRecord = email.trim() || accessEmail || "";
    if (link.require_name && !name.trim()) {
      return NextResponse.json({ error: "Name is required." }, { status: 400 });
    }
    if (link.require_email && !emailForRecord) {
      return NextResponse.json({ error: "Email is required." }, { status: 400 });
    }
    if (emailForRecord && !EMAIL_RE.test(emailForRecord)) {
      return NextResponse.json({ error: "Email looks invalid." }, { status: 400 });
    }
    uploadedBy = formatSubmitter(name, emailForRecord) ?? uploadedBy;
    // "Who made this?" on an outside link: typed names, never linked to an ALMDAM account from here
    // (an admin can confirm a match later). Required only when the link says so; blank otherwise
    // stores no Creator rows and the asset_creators trigger credits the submitter, as before PR #120.
    const parsedCreators = creatorsForLinkUpload(creatorsRaw, link.require_creator);
    if (!parsedCreators.ok) return NextResponse.json({ error: parsedCreators.error }, { status: 400 });
    if (parsedCreators.creators.length > 0) {
      creators = parsedCreators.creators.map((creator) => ({ ...creator, userId: null }));
    }
    const allowedPresets = new Set(link.preset_tags.map((t) => t.toLowerCase()));
    const chosen = parseTagList(preset_tags).filter((t) => allowedPresets.has(t.toLowerCase()));
    const extraTags = parseTagList(tags);
    autoTags = link.auto_tags;
    tagList = parseTagList([...chosen, ...extraTags]);
    facilityIds = [
      ...new Set([...link.facilities.map((f) => f.id), ...facilityIds.filter((id) => isUuid(id))]),
    ];
    // The link's regions always apply, like its facilities; the visitor may add more.
    regionIds = mergeRegionIds(link.regions.map((r) => r.id), regionIds);
    source = "upload_link";
    const flags = await getFeatureFlags();
    status = uploadLinkRecordStatus({
      autoApprove: link.auto_approve,
      checklistRequired: checklistRequiredOnApprove(flags),
    });
    uploadLinkId = link.id;
    linkCap = maxFileBytes(link);
    countCap = maxFiles(link);
  }

  if (assets.length > countCap) {
    return NextResponse.json({ error: `Too many files (max ${countCap}).` }, { status: 400 });
  }

  const staffKit =
    !link && core_kit && typeof core_kit === "object"
      ? (core_kit as {
          name?: unknown;
          description?: unknown;
          variants?: unknown;
          master_svg_asset_id?: unknown;
          tintable?: unknown;
        })
      : null;
  const wantKit = Boolean(link?.core || staffKit);
  if (staffKit) {
    const kitName = typeof staffKit.name === "string" ? staffKit.name.trim() : "";
    if (!kitName) {
      return NextResponse.json({ error: "Branding kit name is required." }, { status: 400 });
    }
  }

  const staffExpiry = staffExpiryFor({
    enabled: !link && (await getFeatureFlag("asset_expiry_enabled")),
    expiresOn: expires_on,
    expiryAction: expiry_action,
  });
  if (!staffExpiry.ok) return NextResponse.json({ error: staffExpiry.error }, { status: 400 });

  const aiJobs: AiTagJob[] = [];
  const recorded: { id: string; filename: string; mime_type: string }[] = [];
  const uploadBatchId = randomUUID();
  for (const raw of assets as IncomingAsset[]) {
    const id = typeof raw.id === "string" ? raw.id : "";
    const publicId = typeof raw.cloudinary_public_id === "string" ? raw.cloudinary_public_id : "";
    const url = typeof raw.cloudinary_url === "string" ? raw.cloudinary_url : "";
    const filename = typeof raw.filename === "string" ? raw.filename : "";
    const mimeType = typeof raw.mime_type === "string" && raw.mime_type ? raw.mime_type : "application/octet-stream";
    const declaredSize = Number(raw.file_size_bytes);
    // R2 originals go up to 100 GB; Cloudinary and Supabase files keep the 200 MB cap.
    const sizeCap = Math.min(
      linkCap,
      raw.original_storage === "r2" ? MAX_ORIGINAL_BYTES : SUPABASE_ORIGINAL_MAX_BYTES,
    );

    const storedOriginal = Boolean(raw.original_storage_path);
    if (!id || !isUuid(id) || !filename || (!storedOriginal && (!url || !publicId || !publicId.includes(id)))) {
      return NextResponse.json({ error: "Invalid asset payload." }, { status: 400 });
    }
    if (!Number.isFinite(declaredSize) || declaredSize < 0 || declaredSize > sizeCap) {
      return NextResponse.json({ error: fileTooLargeMessage(filename, sizeCap) }, { status: 400 });
    }
    if (link && !mimeAllowed(link, mimeType)) {
      return NextResponse.json({ error: `File "${filename}" is not an allowed type.` }, { status: 400 });
    }

    let verified: VerifiedUpload;
    try {
      verified = await verifyUploadedAsset({
        publicId,
        url,
        mimeType,
        clientHex: raw.content_sha256,
        cloudinaryHex: raw.cloudinary_sha256,
        originalPath: raw.original_storage_path,
        originalStorage: raw.original_storage,
        declaredSize,
        originalWidth: raw.original_width,
        originalHeight: raw.original_height,
        maxBytes: sizeCap,
        strictMime: Boolean(link),
        expectedSlot: id,
        filename,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not verify content hash.";
      return NextResponse.json({ error: `File "${filename}": ${message}` }, { status: 400 });
    }

    const { contentSha256, embedded, fileSizeBytes } = verified;
    const assetTags = parseTagList([...autoTags, ...prefillTags(tagList, embedded)]);
    // Pixel size and transparency come from the original on the server (a client's numbers only fill a gap).
    const pixels = parsePixelPair(verified.pixels?.width, verified.pixels?.height) ?? parsePixelPair(raw.width, raw.height);

    await insertAsset({
      id,
      cloudinaryPublicId: verified.cloudinaryPublicId,
      cloudinaryUrl: verified.cloudinaryUrl,
      filename,
      mimeType,
      fileSizeBytes,
      facilityIds,
      regionIds,
      uploadedBy,
      tags: assetTags,
      source,
      status,
      uploadLinkId,
      collectionIds: link?.collections.map((c) => c.id) ?? [],
      contentSha256,
      embeddedMetadata: embedded,
      width: pixels?.width ?? null,
      height: pixels?.height ?? null,
      hasAlpha: verified.pixels?.hasAlpha ?? (raw.has_alpha === true ? true : raw.has_alpha === false ? false : null),
      uploadBatchId,
      expiresAt: staffExpiry.expiresAt,
      expiryAction: staffExpiry.expiryAction,
      reviewNotice: false,
      original: verified.original,
      creators,
    });
    await savePosterFromUpload({ assetId: id, mime: mimeType, original: verified.original, poster: raw.video_poster });
    // A file kept only in Storage has no Cloudinary picture to analyse.
    if (verified.cloudinaryUrl) aiJobs.push({ assetId: id, cloudinaryPublicId: verified.cloudinaryPublicId, mimeType });
    recorded.push({ id, filename, mime_type: mimeType });
  }

  if (status === "pending" && recorded.length > 0) {
    void pendingBatchNotice({
      assetIds: recorded.map((row) => row.id),
      displayTitle: recorded.length === 1 ? titleFromFilename(recorded[0].filename) : null,
    }).catch((error) => console.error("[notifications]", error));
  }

  scheduleAiTagging(aiJobs);

  // Outside upload links: tag these files with this browser's submitter key so the upload page
  // can list only the visitor's own files that need changes. The cookie holds the key; the row
  // holds a keyed hash of it.
  let submitterCookie: { name: string; value: string } | null = null;
  if (link && recorded.length > 0) {
    const cookieName = uploadSubmitterCookieName(link.token);
    const submitter = resolveUploadSubmitterKey(cookieHeaderValue(request, cookieName));
    await recordUploadSubmitter(
      recorded.map((row) => row.id),
      link.id,
      hashUploadSubmitter(submitter.key),
    );
    if (submitter.issued) submitterCookie = { name: cookieName, value: submitter.key };
  }
  const withSubmitterCookie = (res: NextResponse): NextResponse => {
    if (submitterCookie) {
      res.cookies.set(
        submitterCookie.name,
        submitterCookie.value,
        uploadSubmitterCookieOptions(process.env.NODE_ENV === "production"),
      );
    }
    return res;
  };

  let kitId: string | undefined;
  if (wantKit && recorded.length > 0) {
    const variantRows = Array.isArray(staffKit?.variants) ? staffKit.variants : [];
    const labels = new Map<string, string>();
    for (const row of variantRows) {
      if (!row || typeof row !== "object") continue;
      const r = row as { id?: unknown; asset_id?: unknown; label?: unknown };
      const vid = typeof r.id === "string" ? r.id : typeof r.asset_id === "string" ? r.asset_id : "";
      const label = sanitizeLabel(r.label);
      if (vid && label) labels.set(vid, label);
    }
    const kitName =
      (typeof staffKit?.name === "string" && staffKit.name.trim()) ||
      (link ? link.name : "Branding asset");
    const kitDescription =
      typeof staffKit?.description === "string" && staffKit.description.trim()
        ? staffKit.description.trim()
        : null;
    const masterRaw =
      typeof staffKit?.master_svg_asset_id === "string" ? staffKit.master_svg_asset_id.trim() : "";
    const tintable =
      staffKit?.tintable === true ||
      staffKit?.tintable === "true" ||
      Boolean(link?.core);
    try {
      const kit = await createCoreKit(
        kitFromUploadBatch({
          name: kitName,
          description: kitDescription,
          assets: recorded.map((a) => ({
            ...a,
            label: labels.get(a.id),
          })),
          master_svg_asset_id: masterRaw || null,
          tintable,
        }),
        // Files from this request may still be pending review; they can start the kit.
        { freshAssetIds: recorded.map((a) => a.id) },
      );
      kitId = kit.id;
    } catch (err) {
      if (err instanceof CoreKitError) {
        return withSubmitterCookie(NextResponse.json({ error: err.message }, { status: err.status }));
      }
      throw err;
    }
  }

  return withSubmitterCookie(
    NextResponse.json({
      ok: true,
      redirect: kitId ? `/branding/${kitId}` : link ? undefined : "/review",
      kit_id: kitId,
    }),
  );
}
