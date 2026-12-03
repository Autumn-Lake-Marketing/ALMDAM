import "server-only";

import { createHash, randomUUID } from "node:crypto";
import { scheduleAiTagging } from "./ai-tags";
import { addAssetVersion, AssetNotFoundError, insertAsset, isUuid } from "./assets";
import { db } from "./db";
import { prefillTags } from "./embedded-metadata";
import type { UploadRoute } from "./large-upload";
import {
  AI_MAX_OPEN_UPLOADS,
  AI_UPLOAD_TTL_MS,
  partNumbersToSign,
  uploadExpired,
  uploadProgress,
  type AiUploadPlan,
} from "./mcp-contribute-rules";
import { MAX_ORIGINAL_BYTES, formatBytesShort } from "./originals-config";
import { pgErrorCode } from "./pg-errors";
import {
  abortMultipart,
  completeMultipart,
  createMultipart,
  deleteObject,
  headObject,
  listParts,
  presignPart,
  presignPut,
  R2Error,
  readObjectBytes,
} from "./r2";
import { r2ObjectKey } from "./r2-plan";
import { intakeState } from "./original-intake";
import { verifyUploadedAsset, type VerifiedUpload } from "./upload-register";
import { creatorsForPerson } from "./creators";
import type { CreatorDraft } from "./creator-rules";

/**
 * Uploads an AI app starts over MCP. The AI never sends bytes through MCP: it PUTs them to
 * presigned R2 URLs, then finish_upload records the file the same way the Upload page does.
 *
 * - Small files (photos up to 10 MB, videos up to 100 MB) get one PUT to an R2 original key; that
 *   object stays as the file's original.
 * - Anything bigger is an R2 multipart upload with the browser's part sizes.
 * - Nothing goes to Cloudinary (Cloudinary removal, Nov 2026): the image engine makes every
 *   preview and size from the original, or the file shows a file-type card (types it cannot draw,
 *   or over 150 MB).
 * - Finishing checks size (HeadObject) and SHA-256 (`verifyUploadedAsset`), then calls
 *   insertAsset / addAssetVersion with the staff defaults: Pending, review notice, AI analysis.
 *
 * Keys and upload ids stay on the server except inside the presigned URLs.
 */

export type AiUploadStatus = "open" | "finishing" | "finished" | "cancelled" | "expired";

export type AiUploadRow = {
  id: string;
  connection_id: string;
  user_id: string;
  user_email: string;
  slot_id: string;
  target_asset_id: string | null;
  filename: string;
  mime_type: string;
  size_bytes: number;
  content_sha256: string;
  route: UploadRoute;
  r2_key: string;
  r2_upload_id: string | null;
  part_size: number | null;
  preview_key: string | null;
  facility_ids: string[];
  tags: string[];
  uploaded_by: string;
  expires_at: string | null;
  expiry_action: "restrict" | "archive";
  original_width: number | null;
  original_height: number | null;
  status: AiUploadStatus;
  error: string | null;
  result_asset_id: string | null;
  created_at: string;
  updated_at: string;
};

const ROW_COLUMNS = `id::text as id, connection_id::text as connection_id, user_id::text as user_id, user_email,
  slot_id::text as slot_id, target_asset_id::text as target_asset_id, filename, mime_type,
  size_bytes::float8 as size_bytes, content_sha256, route, r2_key, r2_upload_id, part_size, preview_key,
  facility_ids::text[] as facility_ids, tags, uploaded_by, expires_at::text as expires_at, expiry_action,
  original_width, original_height, status, error, result_asset_id::text as result_asset_id,
  created_at::text as created_at, updated_at::text as updated_at`;

/** A refusal to show the AI app (plain words, no keys or URLs). */
export class AiUploadError extends Error {
  /** True when the upload cannot continue: what R2 holds is removed and it is cancelled. */
  readonly fatal: boolean;
  constructor(message: string, options: { fatal?: boolean } = {}) {
    super(message);
    this.name = "AiUploadError";
    this.fatal = options.fatal === true;
  }
}

export type PartUrl = { part_number: number; url: string };

export type UploadInstructions = {
  method: AiUploadPlan["method"];
  put_url?: string;
  part_size?: number;
  part_count?: number;
  part_urls?: PartUrl[];
  preview_put_url?: string;
  urls_expire_at: string;
};

const URL_TTL_SECONDS = 60 * 60;
const CONFIRM_FAILED = "The upload could not be confirmed. Try again.";

function urlsExpireAt(): string {
  return new Date(Date.now() + URL_TTL_SECONDS * 1000).toISOString();
}

async function signParts(row: Pick<AiUploadRow, "r2_key" | "r2_upload_id">, numbers: number[]): Promise<PartUrl[]> {
  if (!row.r2_upload_id) return [];
  const urls = await Promise.all(
    numbers.map((partNumber) => presignPart({ key: row.r2_key, uploadId: row.r2_upload_id!, partNumber })),
  );
  return numbers.map((part_number, i) => ({ part_number, url: urls[i] }));
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

export async function countOpenAiUploads(connectionId: string): Promise<number> {
  const { rows } = await db().query<{ n: number }>(
    `select count(*)::int as n from asset_library.ai_uploads
      where connection_id = $1::uuid
        and status in ('open', 'finishing')
        and created_at > now() - ($2::int * interval '1 millisecond')`,
    [connectionId, AI_UPLOAD_TTL_MS],
  );
  return rows[0]?.n ?? 0;
}

export async function startAiUpload(input: {
  principal: { connectionId: string; userId: string; email: string };
  filename: string;
  mimeType: string;
  size: number;
  contentSha256: string;
  plan: AiUploadPlan;
  targetAssetId: string | null;
  facilityIds: string[];
  tags: string[];
  uploadedBy: string;
  expiresAt: string | null;
  expiryAction: "restrict" | "archive";
  originalWidth: number | null;
  originalHeight: number | null;
  wantPreview: boolean;
}): Promise<{ row: AiUploadRow; instructions: UploadInstructions }> {
  if ((await countOpenAiUploads(input.principal.connectionId)) >= AI_MAX_OPEN_UPLOADS) {
    throw new AiUploadError(
      `This connection already has ${AI_MAX_OPEN_UPLOADS} unfinished uploads. Finish or cancel some first.`,
    );
  }
  const slot = randomUUID();
  const key = r2ObjectKey(slot, randomUUID());
  const multipart = input.plan.method === "multipart";
  const uploadId = multipart ? await createMultipart(key, input.mimeType) : null;
  // The image engine draws every picture from the original: no reduced preview copy is asked for.
  const previewKey: string | null = null;
  void input.wantPreview;
  let row: AiUploadRow;
  try {
    const { rows } = await db().query<AiUploadRow>(
      `insert into asset_library.ai_uploads
         (connection_id, user_id, user_email, slot_id, target_asset_id, filename, mime_type, size_bytes,
          content_sha256, route, r2_key, r2_upload_id, part_size, preview_key, facility_ids, tags,
          uploaded_by, expires_at, expiry_action, original_width, original_height)
       values ($1::uuid, $2::uuid, $3, $4::uuid, $5::uuid, $6, $7, $8, $9, $10, $11, $12, $13, $14,
               $15::uuid[], $16::text[], $17, $18::timestamptz, $19, $20, $21)
       returning ${ROW_COLUMNS}`,
      [
        input.principal.connectionId,
        input.principal.userId,
        input.principal.email,
        slot,
        input.targetAssetId,
        input.filename,
        input.mimeType,
        input.size,
        input.contentSha256,
        input.plan.route,
        key,
        uploadId,
        multipart ? input.plan.partSize : null,
        previewKey,
        input.facilityIds,
        input.tags,
        input.uploadedBy,
        input.expiresAt,
        input.expiryAction,
        input.originalWidth,
        input.originalHeight,
      ],
    );
    row = { ...rows[0], size_bytes: Number(rows[0].size_bytes) };
  } catch (error) {
    if (uploadId) await abortMultipart(key, uploadId).catch(() => undefined);
    throw error;
  }
  return { row, instructions: await instructionsFor(row, 1) };
}

async function instructionsFor(row: AiUploadRow, fromPart: number, missing?: number[]): Promise<UploadInstructions> {
  const out: UploadInstructions = {
    method: row.r2_upload_id ? "multipart" : "single_put",
    urls_expire_at: urlsExpireAt(),
  };
  if (!row.r2_upload_id) {
    out.put_url = await presignPut(row.r2_key, URL_TTL_SECONDS);
  } else {
    const all = missing ?? Array.from({ length: Math.ceil(row.size_bytes / (row.part_size ?? 1)) }, (_, i) => i + 1);
    out.part_size = row.part_size ?? undefined;
    out.part_count = Math.ceil(row.size_bytes / (row.part_size ?? 1));
    out.part_urls = await signParts(row, partNumbersToSign(all, fromPart));
  }
  if (row.preview_key) out.preview_put_url = await presignPut(row.preview_key, URL_TTL_SECONDS);
  return out;
}

// ---------------------------------------------------------------------------
// Look up and status
// ---------------------------------------------------------------------------

/** One upload this connection started, or null. */
export async function loadAiUpload(id: string, connectionId: string): Promise<AiUploadRow | null> {
  if (!isUuid(id)) return null;
  const { rows } = await db().query<AiUploadRow>(
    `select ${ROW_COLUMNS} from asset_library.ai_uploads where id = $1::uuid and connection_id = $2::uuid`,
    [id, connectionId],
  );
  return rows[0] ? { ...rows[0], size_bytes: Number(rows[0].size_bytes) } : null;
}

export type AiUploadProgress = {
  received: boolean;
  parts_done?: number;
  part_count?: number;
  bytes_done?: number;
  missing_parts?: number[];
  preview_received?: boolean;
  instructions?: UploadInstructions;
};

/** What R2 holds so far, plus fresh URLs for what is still missing. */
export async function aiUploadProgress(row: AiUploadRow, fromPart = 1): Promise<AiUploadProgress> {
  const preview = row.preview_key ? Boolean(await headObject(row.preview_key)) : undefined;
  if (!row.r2_upload_id) {
    const head = await headObject(row.r2_key);
    const received = Boolean(head && head.size === row.size_bytes);
    return {
      received,
      ...(preview === undefined ? {} : { preview_received: preview }),
      ...(received ? {} : { instructions: await instructionsFor(row, 1) }),
    };
  }
  // An earlier finish_upload may have completed the parts already (then the upload id is gone).
  const completed = await headObject(row.r2_key);
  if (completed && completed.size === row.size_bytes) {
    const partCount = Math.ceil(row.size_bytes / (row.part_size ?? 1));
    return {
      received: true,
      parts_done: partCount,
      part_count: partCount,
      bytes_done: row.size_bytes,
      missing_parts: [],
      ...(preview === undefined ? {} : { preview_received: preview }),
    };
  }
  const listed = await listParts(row.r2_key, row.r2_upload_id);
  const progress = uploadProgress(row.size_bytes, row.part_size ?? 1, listed);
  const received = progress.missing.length === 0;
  return {
    received,
    parts_done: progress.partsDone,
    part_count: progress.partCount,
    bytes_done: progress.bytesDone,
    missing_parts: progress.missing.slice(0, 200),
    ...(preview === undefined ? {} : { preview_received: preview }),
    ...(received ? {} : { instructions: await instructionsFor(row, fromPart, progress.missing) }),
  };
}

// ---------------------------------------------------------------------------
// Finish
// ---------------------------------------------------------------------------

export type FinishResult =
  | { kind: "finished"; assetId: string; isVersion: boolean; status: string; needsReview: boolean; preview: "engine" | "none"; already?: boolean }
  | { kind: "incomplete"; progress: AiUploadProgress; message: string };

/** The asset this upload already recorded (a retry after a crash), or null. */
async function findRecorded(row: AiUploadRow): Promise<string | null> {
  const { rows } = await db().query<{ id: string }>(
    `select a.id::text as id from asset_library.assets a where a.id = $1::uuid and $4::boolean
     union all
     select v.asset_id::text from asset_library.asset_versions v
      where v.cloudinary_public_id like ('%/' || $2::text)
         or v.original_storage_path = $3::text
     limit 1`,
    [row.slot_id, row.slot_id, row.r2_key, !row.target_asset_id],
  );
  return rows[0]?.id ?? null;
}

async function claimForFinish(id: string, connectionId: string): Promise<AiUploadRow | null> {
  const { rows } = await db().query<AiUploadRow>(
    `update asset_library.ai_uploads
        set status = 'finishing', updated_at = now(), error = null
      where id = $1::uuid and connection_id = $2::uuid
        and (status = 'open' or (status = 'finishing' and updated_at < now() - interval '10 minutes'))
      returning ${ROW_COLUMNS}`,
    [id, connectionId],
  );
  return rows[0] ? { ...rows[0], size_bytes: Number(rows[0].size_bytes) } : null;
}

async function setStatus(id: string, status: AiUploadStatus, patch: { error?: string | null; assetId?: string | null } = {}) {
  await db().query(
    `update asset_library.ai_uploads
        set status = $2::text, updated_at = now(),
            error = case when $5::boolean then $3::text else error end,
            result_asset_id = coalesce($4::uuid, result_asset_id),
            finished_at = case when $2::text in ('finished', 'cancelled', 'expired') then now() else finished_at end
      where id = $1::uuid`,
    [id, status, patch.error ?? null, patch.assetId ?? null, "error" in patch],
  );
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Completes, checks, and records one upload. Safe to call again: a finished upload returns its
 * asset; a crash between recording and marking is detected and not recorded twice.
 */
export async function finishAiUpload(
  id: string,
  actor: { connectionId: string; userId: string; email: string },
  options: {
    /** "Who made this?", already resolved (lib/creators.ts). Left out, the connected person. Ignored for versions. */
    creators?: readonly CreatorDraft[];
  } = {},
): Promise<FinishResult> {
  const row = await claimForFinish(id, actor.connectionId);
  if (!row) {
    const current = await loadAiUpload(id, actor.connectionId);
    if (!current) throw new AiUploadError("No upload has that id on this connection.");
    if (current.status === "finished" && current.result_asset_id) {
      return {
        kind: "finished",
        assetId: current.result_asset_id,
        isVersion: Boolean(current.target_asset_id),
        status: "recorded earlier",
        needsReview: true,
        preview: "none",
        already: true,
      };
    }
    if (current.status === "finishing") throw new AiUploadError("This upload is already being finished. Try again in a minute.");
    if (current.status === "cancelled") throw new AiUploadError(current.error ?? "This upload was cancelled. Start again with start_upload.");
    throw new AiUploadError("This upload expired after 48 hours. Start again with start_upload.");
  }

  if (uploadExpired(row.created_at)) {
    await cleanUpStaged(row);
    await setStatus(row.id, "expired", { error: "Expired after 48 hours." });
    throw new AiUploadError("This upload expired after 48 hours. Start again with start_upload.");
  }

  try {
    const recorded = await findRecorded(row);
    if (recorded) {
      await setStatus(row.id, "finished", { assetId: recorded });
      return { kind: "finished", assetId: recorded, isVersion: Boolean(row.target_asset_id), status: "recorded earlier", needsReview: true, preview: "none", already: true };
    }
    const acting = { ...actor, creators: options.creators };
    const out = row.r2_upload_id ? await finishMultipart(row, acting) : await finishSingle(row, acting);
    if (out.kind === "incomplete") {
      await setStatus(row.id, "open", { error: out.message });
      return out;
    }
    await setStatus(row.id, "finished", { assetId: out.assetId, error: null });
    return out;
  } catch (error) {
    const message =
      error instanceof AiUploadError || error instanceof R2Error
        ? error.message
        : error instanceof Error && error.name === "AssetNotFoundError"
          ? "The file to add a version to no longer exists."
          : "Something went wrong while finishing. Try finish_upload again.";
    if (error instanceof AiUploadError && error.fatal) {
      await cleanUpStaged(row).catch(() => undefined);
      await setStatus(row.id, "cancelled", { error: message });
    } else {
      await setStatus(row.id, "open", { error: message }).catch(() => undefined);
    }
    if (error instanceof AiUploadError || error instanceof R2Error) throw new AiUploadError(message);
    if (error instanceof AssetNotFoundError || (error instanceof Error && error.name === "AssetNotFoundError")) {
      throw new AiUploadError(message);
    }
    throw error;
  }
}

function fatalError(message: string): AiUploadError {
  return new AiUploadError(message, { fatal: true });
}

type FinishActor = { connectionId: string; userId: string; email: string; creators?: readonly CreatorDraft[] };

async function finishSingle(row: AiUploadRow, actor: FinishActor): Promise<FinishResult> {
  const head = await headObject(row.r2_key);
  if (!head) {
    const progress = await aiUploadProgress(row);
    return { kind: "incomplete", progress, message: "The file has not been uploaded yet. PUT it to put_url, then call finish_upload again." };
  }
  if (head.size !== row.size_bytes) {
    const progress = await aiUploadProgress(row);
    return {
      kind: "incomplete",
      progress,
      message: `The uploaded file is ${head.size} bytes, but start_upload said ${row.size_bytes}. PUT the whole file again to put_url.`,
    };
  }
  const bytes = await readObjectBytes(row.r2_key, Math.max(row.size_bytes, 1));
  if (sha256Hex(bytes) !== row.content_sha256) {
    const progress = await aiUploadProgress(row);
    return {
      kind: "incomplete",
      progress: { ...progress, received: false },
      message: "The uploaded bytes do not match content_sha256. PUT the right file again to put_url, or start over.",
    };
  }
  // The staged object is already an R2 original key: it stays as the file's original, and the
  // image engine makes every picture of it (nothing goes to Cloudinary).
  const intake = await intakeState();
  if (!intake.r2Originals) throw new AiUploadError(CONFIRM_FAILED);
  let verified: VerifiedUpload;
  try {
    verified = await verifyUploadedAsset({
      publicId: "",
      url: "",
      mimeType: row.mime_type,
      clientHex: row.content_sha256,
      originalPath: row.r2_key,
      originalStorage: "r2",
      declaredSize: row.size_bytes,
      originalWidth: null,
      originalHeight: null,
      maxBytes: MAX_ORIGINAL_BYTES,
      strictMime: false,
      expectedSlot: row.slot_id,
      filename: row.filename,
    });
  } catch (error) {
    throw new AiUploadError(error instanceof Error ? error.message : CONFIRM_FAILED);
  }
  const pixels = { width: verified.pixels?.width ?? null, height: verified.pixels?.height ?? null, hasAlpha: verified.pixels?.hasAlpha ?? null };
  const out = await record(row, verified, pixels, actor);
  return { ...out, preview: verified.cloudinaryUrl ? "engine" : "none" };
}

async function finishMultipart(row: AiUploadRow, actor: FinishActor): Promise<FinishResult> {
  let head = await headObject(row.r2_key);
  if (!head) {
    let listed: Awaited<ReturnType<typeof listParts>>;
    try {
      listed = await listParts(row.r2_key, row.r2_upload_id!);
    } catch (error) {
      if (error instanceof R2Error && (error.status === 410 || error.status === 404)) {
        throw fatalError("Storage dropped this unfinished upload. Start again with start_upload.");
      }
      throw error;
    }
    const progress = uploadProgress(row.size_bytes, row.part_size ?? 1, listed);
    if (progress.missing.length > 0) {
      const status = await aiUploadProgress(row);
      return {
        kind: "incomplete",
        progress: status,
        message: `${progress.missing.length} of ${progress.partCount} parts are still missing. Upload them, then call finish_upload again.`,
      };
    }
    const byNumber = new Map(listed.map((part) => [part.partNumber, part.etag]));
    const parts = Array.from({ length: progress.partCount }, (_, i) => ({ PartNumber: i + 1, ETag: byNumber.get(i + 1)! }));
    await completeMultipart(row.r2_key, row.r2_upload_id!, parts);
    head = await headObject(row.r2_key);
    if (!head) throw new AiUploadError(CONFIRM_FAILED);
  }
  if (head.size !== row.size_bytes) {
    throw fatalError(`The uploaded file is ${head.size} bytes, but start_upload said ${row.size_bytes}. Start again with start_upload.`);
  }
  if (head.size > MAX_ORIGINAL_BYTES) throw fatalError(`The file is bigger than ${formatBytesShort(MAX_ORIGINAL_BYTES)}.`);

  // The original itself makes every picture (the image engine); a reduced preview copy an AI app
  // may have sent is not needed and is deleted below.
  let pixels: { width: number | null; height: number | null; hasAlpha: boolean | null } = { width: null, height: null, hasAlpha: null };
  let verified: VerifiedUpload;
  try {
    verified = await verifyUploadedAsset({
      publicId: "",
      url: "",
      mimeType: row.mime_type,
      clientHex: row.content_sha256,
      originalPath: row.r2_key,
      originalStorage: "r2",
      declaredSize: row.size_bytes,
      originalWidth: row.original_width,
      originalHeight: row.original_height,
      maxBytes: MAX_ORIGINAL_BYTES,
      strictMime: false,
      expectedSlot: row.slot_id,
      filename: row.filename,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : CONFIRM_FAILED;
    // The completed object cannot take parts again: a wrong file means starting over.
    throw fatalError(`${message} Start again with start_upload.`);
  }
  if (verified.pixels) {
    pixels = { width: verified.pixels.width, height: verified.pixels.height, hasAlpha: verified.pixels.hasAlpha };
  }
  const out = await record(row, verified, pixels, actor);
  if (row.preview_key) await deleteObject(row.preview_key).catch(() => undefined);
  return { ...out, preview: verified.cloudinaryUrl ? "engine" : "none" };
}

async function record(
  row: AiUploadRow,
  verified: VerifiedUpload,
  pixels: { width: number | null; height: number | null; hasAlpha: boolean | null },
  actor: FinishActor,
): Promise<Omit<Extract<FinishResult, { kind: "finished" }>, "preview">> {
  if (row.target_asset_id) {
    const result = await addAssetVersion(row.target_asset_id, {
      cloudinaryPublicId: verified.cloudinaryPublicId,
      cloudinaryUrl: verified.cloudinaryUrl,
      filename: row.filename,
      mimeType: row.mime_type,
      fileSizeBytes: verified.fileSizeBytes,
      uploadedBy: row.uploaded_by,
      contentSha256: verified.contentSha256,
      embeddedMetadata: verified.embedded,
      original: verified.original,
      actorUserId: actor.userId,
      aiConnectionId: actor.connectionId,
      width: pixels.width,
      height: pixels.height,
      hasAlpha: pixels.hasAlpha,
    });
    if (verified.cloudinaryUrl) {
      scheduleAiTagging([{ assetId: row.target_asset_id, cloudinaryPublicId: verified.cloudinaryPublicId, mimeType: row.mime_type }]);
    }
    return { kind: "finished", assetId: row.target_asset_id, isVersion: true, status: result.status, needsReview: result.needsReview };
  }
  await insertAsset({
    id: row.slot_id,
    cloudinaryPublicId: verified.cloudinaryPublicId,
    cloudinaryUrl: verified.cloudinaryUrl,
    filename: row.filename,
    mimeType: row.mime_type,
    fileSizeBytes: verified.fileSizeBytes,
    facilityIds: row.facility_ids,
    uploadedBy: row.uploaded_by,
    tags: prefillTags(row.tags, verified.embedded),
    source: "manual",
    status: "pending",
    contentSha256: verified.contentSha256,
    embeddedMetadata: verified.embedded,
    width: pixels.width,
    height: pixels.height,
    hasAlpha: pixels.hasAlpha,
    uploadBatchId: randomUUID(),
    expiresAt: row.expires_at,
    expiryAction: row.expiry_action,
    original: verified.original,
    actorUserId: actor.userId,
    aiConnectionId: actor.connectionId,
    // The AI app's "Who made this?", else the person who connected the app. Never blank.
    creators:
      actor.creators && actor.creators.length > 0
        ? actor.creators
        : await creatorsForPerson({ id: actor.userId, email: actor.email }, row.uploaded_by),
  });
  if (verified.cloudinaryUrl) {
    scheduleAiTagging([{ assetId: row.slot_id, cloudinaryPublicId: verified.cloudinaryPublicId, mimeType: row.mime_type }]);
  }
  return { kind: "finished", assetId: row.slot_id, isVersion: false, status: "pending", needsReview: true };
}

// ---------------------------------------------------------------------------
// Cancel and clean up
// ---------------------------------------------------------------------------

/** Removes what an unrecorded upload left in R2. Never touches an object a file uses. */
async function cleanUpStaged(row: AiUploadRow): Promise<void> {
  if (row.r2_upload_id) await abortMultipart(row.r2_key, row.r2_upload_id).catch(() => undefined);
  if (!(await findRecorded(row))) {
    await deleteObject(row.r2_key).catch(() => undefined);
  }
  if (row.preview_key) await deleteObject(row.preview_key).catch(() => undefined);
}

export async function cancelAiUpload(id: string, connectionId: string): Promise<{ cancelled: boolean; message: string }> {
  const { rows } = await db().query<AiUploadRow>(
    `update asset_library.ai_uploads
        set status = 'cancelled', updated_at = now(), finished_at = now(), error = 'Cancelled by the AI app.'
      where id = $1::uuid and connection_id = $2::uuid and status = 'open'
      returning ${ROW_COLUMNS}`,
    [isUuid(id) ? id : null, connectionId],
  );
  const row = rows[0];
  if (!row) {
    const current = await loadAiUpload(id, connectionId);
    if (!current) throw new AiUploadError("No upload has that id on this connection.");
    if (current.status === "finished") throw new AiUploadError("This upload already finished. The file is in ALMDAM.");
    if (current.status === "finishing") throw new AiUploadError("This upload is being finished right now. Try again in a minute.");
    return { cancelled: false, message: "This upload was already closed." };
  }
  await cleanUpStaged({ ...row, size_bytes: Number(row.size_bytes) });
  return { cancelled: true, message: "Upload cancelled. Anything already sent was removed." };
}

/**
 * Daily: uploads left open (or stuck finishing) past 48 hours are expired and their staged
 * bytes removed. One that was recorded before a crash is marked finished instead. Counts only.
 */
export async function sweepStaleAiUploads(limit = 50): Promise<{ expired: number; finished: number }> {
  let rows: AiUploadRow[];
  try {
    ({ rows } = await db().query<AiUploadRow>(
      `select ${ROW_COLUMNS} from asset_library.ai_uploads
        where status in ('open', 'finishing')
          and created_at < now() - ($1::int * interval '1 millisecond')
        order by created_at
        limit $2`,
      [AI_UPLOAD_TTL_MS, limit],
    ));
  } catch (error) {
    if (pgErrorCode(error) === "42P01") return { expired: 0, finished: 0 };
    throw error;
  }
  let expired = 0;
  let finished = 0;
  for (const raw of rows) {
    const row = { ...raw, size_bytes: Number(raw.size_bytes) };
    const recorded = await findRecorded(row);
    if (recorded) {
      await setStatus(row.id, "finished", { assetId: recorded });
      if (row.preview_key) await deleteObject(row.preview_key).catch(() => undefined);
      finished += 1;
      continue;
    }
    await cleanUpStaged(row);
    await setStatus(row.id, "expired", { error: "Expired after 48 hours." });
    expired += 1;
  }
  return { expired, finished };
}
