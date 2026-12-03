import "server-only";
import { randomUUID } from "node:crypto";
import { db } from "./db";
import { writeWhileLive } from "./live-write";
import { isMissingRelation } from "./pg-errors";
import {
  abortMultipart,
  completeMultipart,
  createMultipart,
  deleteObject,
  getObjectStream,
  headObject,
  presignGet,
  presignPart,
  putDerivedObject,
  r2Configured,
  readObjectBytes,
} from "./r2";
import { isR2Key, parseCompletionParts } from "./r2-plan";
import { belongsToOriginal, videoPosterKey, videoPreviewKey } from "./video-keys";
import {
  afterFailedAttempt,
  BROWSER_POSTER_MAX_EDGE,
  parseFailureCode,
  VIDEO_JOB_LEASE_SECONDS,
  VIDEO_JOB_MAX_ATTEMPTS,
  VIDEO_POSTER_MAX_BYTES,
  VIDEO_PREVIEW_MAX_BYTES,
  VIDEO_SOURCE_URL_SECONDS,
  videoPartCount,
  videoPartSize,
  WORKER_POSTER_MAX_EDGE,
  type VideoFailureCode,
} from "./video-media-rules";

/**
 * Videos on R2 with no Cloudinary (Cloudinary removal, part C). The `video_previews` table
 * (migration 20261119120000_video_previews.sql) holds, per video version whose original is in R2,
 * its 720p streaming preview and poster frame. The video worker (scripts/video-worker.mjs) makes
 * them with ffmpeg outside Vercel and talks to the app only through POST
 * /api/video-previews/worker: it never holds an R2 key or credentials, only short-lived presigned
 * links this module hands out. Every object becomes visible in R2 only inside the delete guard
 * (lib/live-write.ts), under the original's `derived/` prefix, so a deleted file keeps no copy.
 *
 * Storage keys never leave this module except as presigned links, and are never logged.
 */

export type VideoPreviewRow = {
  id: string;
  asset_id: string;
  version_id: string;
  public_id: string;
  source_key: string;
  status: string;
  attempts: number;
  lease_token: string | null;
  preview_key: string | null;
  poster_key: string | null;
  poster_rev: string | null;
  poster_source: string | null;
  preview_upload_id: string | null;
  poster_upload_id: string | null;
};

/** Per version (by public id): whether a preview is ready, and the poster's revision. */
export type VideoState = { preview: boolean; posterRev: string | null };

/** The table is missing until the migration is applied; asked again after a minute. */
let missingUntil = 0;

export function videoTableKnownMissing(now: number = Date.now()): boolean {
  return now < missingUntil;
}

export function noteVideoTableMissing(error: unknown, now: number = Date.now()): boolean {
  if (!isMissingRelation(error)) return false;
  missingUntil = now + 60_000;
  return true;
}

const ROW_COLUMNS = `vp.id::text as id, vp.asset_id::text as asset_id, vp.version_id::text as version_id, vp.public_id,
  vp.source_key, vp.status, vp.attempts, vp.lease_token::text as lease_token, vp.preview_key, vp.poster_key,
  vp.poster_rev, vp.poster_source, vp.preview_upload_id, vp.poster_upload_id`;

/** The row for one original, or null (no row yet, or the migration is not applied). */
export async function loadVideoPreview(sourceKey: string): Promise<VideoPreviewRow | null> {
  if (videoTableKnownMissing()) return null;
  try {
    const { rows } = await db().query<VideoPreviewRow>(`select ${ROW_COLUMNS} from asset_library.video_previews vp where vp.source_key = $1`, [sourceKey]);
    return rows[0] ?? null;
  } catch (error) {
    if (noteVideoTableMissing(error)) return null;
    throw error;
  }
}

/** Video states of these assets' versions (pages read this through lib/media-delivery.ts). */
export async function videoStatesFor(assetIds: readonly string[]): Promise<Map<string, Map<string, VideoState>>> {
  const out = new Map<string, Map<string, VideoState>>();
  if (assetIds.length === 0 || videoTableKnownMissing()) return out;
  try {
    // Every video version kept in R2 (whether or not the worker has a row for it yet).
    const { rows } = await db().query<{ asset_id: string; public_id: string; preview: boolean; poster_rev: string | null }>(
      `select v.asset_id::text as asset_id, v.cloudinary_public_id as public_id,
              coalesce(vp.status = 'ready' and vp.preview_key is not null, false) as preview, vp.poster_rev
         from asset_library.asset_versions v
         left join asset_library.video_previews vp on vp.version_id = v.id
        where v.asset_id = any($1::uuid[]) and lower(v.mime_type) like 'video/%'
          and v.original_storage = 'r2' and v.original_storage_path like 'originals/%'`,
      [[...assetIds]],
    );
    for (const row of rows) {
      const map = out.get(row.asset_id) ?? new Map<string, VideoState>();
      map.set(row.public_id, { preview: row.preview, posterRev: row.poster_rev });
      out.set(row.asset_id, map);
    }
  } catch (error) {
    if (!noteVideoTableMissing(error)) throw error;
  }
  return out;
}

/** Turns the jsonb a page query returns (`{ <public id>: { p, r } }`) into states. */
export function videoStatesFromJson(value: unknown): Map<string, VideoState> | null {
  if (!value || typeof value !== "object") return null;
  const map = new Map<string, VideoState>();
  for (const [publicId, raw] of Object.entries(value as Record<string, unknown>)) {
    const entry = raw as { p?: unknown; r?: unknown } | null;
    map.set(publicId, { preview: entry?.p === true, posterRev: typeof entry?.r === "string" ? entry.r : null });
  }
  return map;
}

const QUEUE_SELECT = `
  select v.asset_id, v.id, v.cloudinary_public_id, v.original_storage_path
    from asset_library.asset_versions v
    join asset_library.assets a on a.id = v.asset_id
   where lower(v.mime_type) like 'video/%'
     and v.original_storage = 'r2'
     and v.original_storage_path like 'originals/%'
     and a.purged_at is null`;

/**
 * A queued row for every video version of these files whose original is in R2 (new uploads).
 * Answers how many of these files' rows wait for the worker, including rows the browser's poster
 * already created (lib/ai-tags.ts starts the worker when it is more than 0).
 */
export async function queueVideoPreviews(assetIds: readonly string[]): Promise<number> {
  if (assetIds.length === 0 || videoTableKnownMissing()) return 0;
  try {
    await db().query(
      `insert into asset_library.video_previews (asset_id, version_id, public_id, source_key)
       ${QUEUE_SELECT} and v.asset_id = any($1::uuid[])
       on conflict do nothing`,
      [[...assetIds]],
    );
    const { rows } = await db().query<{ n: number }>(
      `select count(*)::int as n from asset_library.video_previews where asset_id = any($1::uuid[]) and status = 'queued'`,
      [[...assetIds]],
    );
    return rows[0]?.n ?? 0;
  } catch (error) {
    if (noteVideoTableMissing(error)) return 0;
    throw error;
  }
}

/** Rows for videos that have none yet (uploaded before the migration, or a missed queue). */
export async function enqueueMissingVideos(limit = 200): Promise<number> {
  const { rowCount } = await db().query(
    `insert into asset_library.video_previews (asset_id, version_id, public_id, source_key)
     ${QUEUE_SELECT}
       and not exists (select 1 from asset_library.video_previews vp where vp.version_id = v.id)
     order by v.created_at
     limit $1
     on conflict do nothing`,
    [limit],
  );
  return rowCount ?? 0;
}

async function bestEffort(task: () => Promise<unknown>): Promise<void> {
  try {
    await task();
  } catch {
    // Logged by lib/r2.ts (name and status only). An orphan under derived/ goes with the file.
  }
}

/**
 * A poster frame the browser took at upload (Upload page, upload links, new versions), so the
 * video has a picture before the worker runs. The bytes are decoded and written again as a clean
 * JPEG (no metadata), at most {@link BROWSER_POSTER_MAX_EDGE} on its longest side. A worker poster
 * is never replaced by a browser one. False when nothing was stored (the migration is not applied,
 * the picture is not one, or the file is gone).
 */
export async function saveBrowserPoster(input: { assetId: string; sourceKey: string; bytes: Buffer }): Promise<boolean> {
  if (!r2Configured() || !isR2Key(input.sourceKey) || videoTableKnownMissing()) return false;
  const sharp = (await import("sharp")).default;
  let jpeg: { data: Buffer; info: { width: number; height: number } };
  try {
    jpeg = await sharp(input.bytes, { limitInputPixels: 40_000_000, failOn: "error" })
      .rotate()
      .resize({ width: BROWSER_POSTER_MAX_EDGE, height: BROWSER_POSTER_MAX_EDGE, fit: "inside", withoutEnlargement: true })
      .flatten({ background: "#000000" })
      .jpeg({ quality: 82, mozjpeg: true })
      .toBuffer({ resolveWithObject: true });
  } catch {
    return false;
  }
  const rev = randomUUID();
  const key = videoPosterKey(input.sourceKey, rev);
  try {
    return await writeWhileLive([input.assetId], async () => {
      await putDerivedObject(key, jpeg.data, "image/jpeg");
      const { rowCount } = await db().query(
        `insert into asset_library.video_previews
                (asset_id, version_id, public_id, source_key, poster_key, poster_rev, poster_source, poster_width, poster_height)
         select v.asset_id, v.id, v.cloudinary_public_id, v.original_storage_path, $3, $4, 'browser', $5, $6
           from asset_library.asset_versions v
          where v.asset_id = $1::uuid and v.original_storage_path = $2 and v.original_storage = 'r2'
             and lower(v.mime_type) like 'video/%'
         on conflict (source_key) do update
            set poster_key = excluded.poster_key, poster_rev = excluded.poster_rev, poster_source = 'browser',
                poster_width = excluded.poster_width, poster_height = excluded.poster_height, updated_at = now()
          where asset_library.video_previews.poster_source is distinct from 'worker'`,
        [input.assetId, input.sourceKey, key, rev, jpeg.info.width, jpeg.info.height],
      );
      if (!rowCount) {
        await bestEffort(() => deleteObject(key));
        return false;
      }
      return true;
    });
  } catch (error) {
    if (noteVideoTableMissing(error)) {
      await bestEffort(() => deleteObject(key));
      return false;
    }
    if (error instanceof Error && error.name === "FileDeletedError") return false;
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------
// The worker's side (POST /api/video-previews/worker).

export type VideoClaim = {
  id: string;
  lease: string;
  /** Presigned GET of the original, for as long as the lease. Range works (ffmpeg seeks with it). */
  source_url: string;
  mime: string;
  bytes: number | null;
  lease_seconds: number;
};

export class VideoJobError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "VideoJobError";
  }
}

/** Failures never tried again on their own: no video in the file, over the cap, or too slow for the runner. */
const PERMANENT_CODES = ["no_video_stream", "too_big"] as const;
const NOT_RETRIED_CODES = [...PERMANENT_CODES, "timeout", "gave_up"] as const;

type StaleUpload = { id: string; source_key: string; lease_token: string | null; preview_upload_id: string | null; poster_upload_id: string | null };

/** Abort one unfinished upload. True when it is gone (aborted now, or already gone). */
async function aborted(key: string, uploadId: string): Promise<boolean> {
  try {
    await abortMultipart(key, uploadId);
    return true;
  } catch {
    return false;
  }
}

/** Abort the unfinished uploads of an ended lease (their keys come from that lease's token). True when none is left. */
async function abortStale(row: StaleUpload): Promise<boolean> {
  if (!row.lease_token) return !row.preview_upload_id && !row.poster_upload_id;
  const preview = row.preview_upload_id ? await aborted(videoPreviewKey(row.source_key, row.lease_token), row.preview_upload_id) : true;
  const poster = row.poster_upload_id ? await aborted(videoPosterKey(row.source_key, row.lease_token), row.poster_upload_id) : true;
  return preview && poster;
}

/**
 * Housekeeping before a claim. Leases that ran out (a worker that died) have their unfinished
 * uploads aborted; the row forgets an upload only once its abort succeeded, so a failed abort is
 * tried again on the next claim and no part of a preview (a deleted file's included) is left
 * without a handle. Then: rows of deleted files end `skipped`; leases that ran out on their last
 * try end `failed`; a failure that may pass now is queued again once, a day later.
 */
async function tidyVideoJobs(): Promise<void> {
  const { rows } = await db().query<StaleUpload & { purged: boolean; attempts: number; error_code: string | null }>(
    `select vp.id::text as id, vp.source_key, vp.lease_token::text as lease_token, vp.preview_upload_id, vp.poster_upload_id,
            a.purged_at is not null as purged, vp.attempts, vp.error_code
       from asset_library.video_previews vp
       join asset_library.assets a on a.id = vp.asset_id
      where (a.purged_at is not null and (vp.status in ('queued', 'running') or vp.preview_upload_id is not null or vp.poster_upload_id is not null))
         or (vp.status = 'running' and vp.lease_until < now())
      limit 100`,
  );
  for (const row of rows) {
    if (!(await abortStale(row))) continue;
    const permanent = (PERMANENT_CODES as readonly string[]).includes(row.error_code ?? "");
    const end = row.purged ? "skipped" : row.attempts >= VIDEO_JOB_MAX_ATTEMPTS || permanent ? "failed" : null;
    // Only if nothing changed meanwhile (another claim, a worker that came back).
    await db().query(
      `update asset_library.video_previews
          set preview_upload_id = null, poster_upload_id = null,
              status = coalesce($5::text, status), error_code = case when $5::text is null then error_code else $6::text end,
              lease_token = case when $5::text is null then lease_token else null end,
              lease_until = case when $5::text is null then lease_until else null end,
              updated_at = now()
        where id = $1::uuid
          and lease_token is not distinct from $2::uuid
          and preview_upload_id is not distinct from $3 and poster_upload_id is not distinct from $4
          and (status <> 'running' or lease_until < now() or $5::text = 'skipped')`,
      [row.id, row.lease_token, row.preview_upload_id, row.poster_upload_id, end, row.purged ? "deleted" : permanent ? row.error_code : (row.error_code ?? "gave_up")],
    );
  }
  await db().query(
    `update asset_library.video_previews vp
        set status = 'queued', attempts = 0, retried = true, updated_at = now()
       from asset_library.assets a
      where a.id = vp.asset_id and a.purged_at is null
        and vp.status = 'failed' and vp.retried = false and vp.updated_at < now() - interval '1 day'
        and coalesce(vp.error_code, '') <> all ($1::text[])`,
    [[...NOT_RETRIED_CODES]],
  );
}

/**
 * The next video to make a preview of, leased to this worker. An expired lease is taken over once
 * its unfinished uploads are aborted (tidyVideoJobs). Null when there is nothing to do.
 */
export async function claimVideoJob(): Promise<VideoClaim | null> {
  await enqueueMissingVideos();
  await tidyVideoJobs();
  // A job whose source cannot be signed is set aside for this call (its try counts) and the next
  // one is taken; when none could be signed, the error goes back to the worker.
  const skipped: string[] = [];
  let lastError: unknown = null;
  for (let tries = 0; tries < 3; tries++) {
    try {
      const job = await claimOne(skipped);
      if (job || !lastError) return job;
      break;
    } catch (error) {
      if (!(error instanceof SourceSignError)) throw error;
      skipped.push(error.jobId);
      lastError = error.cause;
    }
  }
  throw lastError;
}

class SourceSignError extends Error {
  constructor(
    readonly jobId: string,
    readonly cause: unknown,
  ) {
    super("The source link could not be signed.");
  }
}

async function claimOne(skipped: readonly string[]): Promise<VideoClaim | null> {
  const { rows } = await db().query<{ id: string; lease: string; source_key: string; mime_type: string; original_bytes: string | null }>(
    `with picked as (
       select vp.id
         from asset_library.video_previews vp
         join asset_library.assets a on a.id = vp.asset_id
        where a.purged_at is null
          and vp.attempts < $1
          and vp.preview_upload_id is null and vp.poster_upload_id is null
          and vp.id <> all ($3::uuid[])
          and (vp.status = 'queued' or (vp.status = 'running' and vp.lease_until < now()))
        order by vp.created_at, vp.id
        limit 1
        for update of vp skip locked
     )
     update asset_library.video_previews vp
        set status = 'running', attempts = vp.attempts + 1, lease_token = gen_random_uuid(),
            lease_until = now() + ($2::int * interval '1 second'), error_code = null, updated_at = now()
       from picked, asset_library.asset_versions v
      where vp.id = picked.id and v.id = vp.version_id
      returning vp.id::text as id, vp.lease_token::text as lease, vp.source_key, v.mime_type,
                (to_jsonb(v)->>'original_bytes') as original_bytes`,
    [VIDEO_JOB_MAX_ATTEMPTS, VIDEO_JOB_LEASE_SECONDS, [...skipped]],
  );
  const row = rows[0];
  if (!row) return null;
  let url: string;
  try {
    url = await presignGet(row.source_key, null, VIDEO_SOURCE_URL_SECONDS, { inline: true, contentType: row.mime_type });
  } catch (error) {
    // Back to the queue, or failed on its last try (the try counts, so a file that never signs
    // ends failed instead of holding the head of the queue).
    await db().query(
      `update asset_library.video_previews
          set status = case when attempts >= $3 then 'failed' else 'queued' end, error_code = 'source_unreadable',
              lease_token = null, lease_until = null, updated_at = now()
        where id = $1::uuid and lease_token = $2::uuid`,
      [row.id, row.lease, VIDEO_JOB_MAX_ATTEMPTS],
    );
    throw new SourceSignError(row.id, error);
  }
  const bytes = row.original_bytes == null ? null : Number(row.original_bytes);
  return {
    id: row.id,
    lease: row.lease,
    source_url: url,
    mime: row.mime_type,
    bytes: Number.isFinite(bytes) ? bytes : null,
    lease_seconds: VIDEO_JOB_LEASE_SECONDS,
  };
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The job, only while this lease holds it. */
async function leasedRow(id: unknown, lease: unknown): Promise<VideoPreviewRow> {
  if (typeof id !== "string" || !UUID_RE.test(id) || typeof lease !== "string" || !UUID_RE.test(lease)) {
    throw new VideoJobError("Unknown job.", 404);
  }
  const { rows } = await db().query<VideoPreviewRow>(
    `select ${ROW_COLUMNS} from asset_library.video_previews vp
      where vp.id = $1::uuid and vp.lease_token = $2::uuid and vp.status = 'running' and vp.lease_until > now()`,
    [id, lease],
  );
  const row = rows[0];
  if (!row) throw new VideoJobError("This job is no longer yours (its lease ended). Ask for work again.", 409);
  return row;
}

export type VideoUploadKind = "preview" | "poster";

function keyFor(row: VideoPreviewRow, kind: VideoUploadKind, lease: string): string {
  return kind === "preview" ? videoPreviewKey(row.source_key, lease) : videoPosterKey(row.source_key, lease);
}

function parseKind(value: unknown): VideoUploadKind {
  if (value === "preview" || value === "poster") return value;
  throw new VideoJobError("kind must be preview or poster.", 400);
}

const MAX_URLS_PER_CALL = 100;

async function partUrls(key: string, uploadId: string, from: number, count: number): Promise<{ part_number: number; url: string }[]> {
  const numbers = Array.from({ length: count }, (_, i) => from + i);
  return Promise.all(numbers.map(async (partNumber) => ({ part_number: partNumber, url: await presignPart({ key, uploadId, partNumber }) })));
}

/**
 * Opens a multipart upload for the preview or poster of this lease and signs its first parts
 * (each URL lasts an hour; ask `parts` for more). The object is invisible until complete.
 */
export async function signVideoUpload(input: { id: unknown; lease: unknown; kind: unknown; bytes: unknown }): Promise<{
  upload_id: string;
  part_size: number;
  part_count: number;
  urls: { part_number: number; url: string }[];
}> {
  const row = await leasedRow(input.id, input.lease);
  const kind = parseKind(input.kind);
  const bytes = Number(input.bytes);
  const cap = kind === "preview" ? VIDEO_PREVIEW_MAX_BYTES : VIDEO_POSTER_MAX_BYTES;
  if (!Number.isSafeInteger(bytes) || bytes <= 0) throw new VideoJobError("bytes must be a positive whole number.", 400);
  if (bytes > cap) throw new VideoJobError(`The ${kind} is too big.`, 413);
  const key = keyFor(row, kind, input.lease as string);
  const previous = kind === "preview" ? row.preview_upload_id : row.poster_upload_id;
  if (previous && !(await aborted(key, previous))) throw new VideoJobError("Storage did not answer. Try again.", 502);
  const uploadId = await createMultipart(key, kind === "preview" ? "video/mp4" : "image/jpeg");
  await db().query(
    `update asset_library.video_previews set ${kind === "preview" ? "preview_upload_id" : "poster_upload_id"} = $2, updated_at = now()
      where id = $1::uuid and lease_token = $3::uuid`,
    [row.id, uploadId, input.lease],
  );
  const partCount = videoPartCount(bytes);
  return {
    upload_id: uploadId,
    part_size: videoPartSize(bytes),
    part_count: partCount,
    urls: await partUrls(key, uploadId, 1, Math.min(partCount, MAX_URLS_PER_CALL)),
  };
}

/** More part URLs for an upload this lease opened. */
export async function moreVideoPartUrls(input: { id: unknown; lease: unknown; kind: unknown; from: unknown; count: unknown }) {
  const row = await leasedRow(input.id, input.lease);
  const kind = parseKind(input.kind);
  const uploadId = kind === "preview" ? row.preview_upload_id : row.poster_upload_id;
  if (!uploadId) throw new VideoJobError("Sign the upload first.", 409);
  const from = Number(input.from);
  const count = Math.min(MAX_URLS_PER_CALL, Number(input.count));
  if (!Number.isInteger(from) || from < 1 || !Number.isInteger(count) || count < 1 || from + count - 1 > 10_000) {
    throw new VideoJobError("Invalid part numbers.", 400);
  }
  return { urls: await partUrls(keyFor(row, kind, input.lease as string), uploadId, from, count) };
}

function positiveInt(value: unknown, max: number): number | null {
  const n = Number(value);
  return Number.isInteger(n) && n > 0 && n <= max ? n : null;
}

/** "ftyp" at bytes 4–7: an MP4 (or QuickTime-family) file. */
function looksLikeMp4(head: Buffer): boolean {
  return head.length >= 8 && head.subarray(4, 8).toString("latin1") === "ftyp";
}

async function readHead(key: string, bytes: number): Promise<Buffer> {
  const { body } = await getObjectStream(key, [0, bytes - 1]);
  return Buffer.from(await new Response(body).arrayBuffer());
}

export type VideoCompleteResult = { ok: true } | { ok: false; gone: true };

/**
 * Finishes this lease's uploads and records the preview and poster. The objects become visible
 * only inside the delete guard (a deleted file gets nothing, and its unfinished uploads are
 * aborted). Both are checked: the preview must be an MP4 within the size cap, the poster a JPEG
 * the image engine can read. An older preview or poster of the same video is removed.
 */
export async function completeVideoJob(input: {
  id: unknown;
  lease: unknown;
  preview?: { parts?: unknown; width?: unknown; height?: unknown; duration?: unknown } | null;
  poster?: { parts?: unknown } | null;
}): Promise<VideoCompleteResult> {
  const row = await leasedRow(input.id, input.lease);
  const lease = input.lease as string;
  const previewParts = parseCompletionParts(input.preview?.parts);
  const posterParts = parseCompletionParts(input.poster?.parts);
  if (!previewParts || !posterParts || !row.preview_upload_id || !row.poster_upload_id) {
    throw new VideoJobError("Send the preview's and the poster's parts.", 400);
  }
  const previewKey = keyFor(row, "preview", lease);
  const posterKey = keyFor(row, "poster", lease);
  const width = positiveInt(input.preview?.width, 8192);
  const height = positiveInt(input.preview?.height, 8192);
  const durationRaw = Number(input.preview?.duration);
  const duration = Number.isFinite(durationRaw) && durationRaw >= 0 && durationRaw < 1e8 ? Math.round(durationRaw * 1000) / 1000 : null;
  const previewUpload = row.preview_upload_id;
  const posterUpload = row.poster_upload_id;
  let completed = false;
  const dropNew = async () => {
    await bestEffort(() => deleteObject(previewKey));
    await bestEffort(() => deleteObject(posterKey));
  };
  try {
    await writeWhileLive([row.asset_id], async () => {
      await completeMultipart(previewKey, previewUpload, previewParts);
      try {
        await completeMultipart(posterKey, posterUpload, posterParts);
      } catch (error) {
        await dropNew();
        throw error;
      }
      completed = true;
      try {
        const [preview, poster] = await Promise.all([headObject(previewKey), headObject(posterKey)]);
        const sharp = (await import("sharp")).default;
        let posterSize: { width: number; height: number } | null = null;
        if (poster && poster.size > 0 && poster.size <= VIDEO_POSTER_MAX_BYTES) {
          try {
            const meta = await sharp(await readObjectBytes(posterKey, VIDEO_POSTER_MAX_BYTES)).metadata();
            if (meta.format === "jpeg" && meta.width && meta.height && Math.max(meta.width, meta.height) <= WORKER_POSTER_MAX_EDGE * 2) {
              posterSize = { width: meta.width, height: meta.height };
            }
          } catch {
            posterSize = null;
          }
        }
        const previewOk = preview && preview.size > 0 && preview.size <= VIDEO_PREVIEW_MAX_BYTES && looksLikeMp4(await readHead(previewKey, 12));
        if (!previewOk || !posterSize) {
          await dropNew();
          throw new VideoJobError("The preview or poster is not a usable MP4 / JPEG.", 422);
        }
        const { rowCount } = await db().query(
          `update asset_library.video_previews
              set status = 'ready', preview_key = $3, preview_bytes = $4, preview_width = $5, preview_height = $6,
                  duration_seconds = $7, poster_key = $8, poster_rev = $2::text, poster_source = 'worker',
                  poster_width = $9, poster_height = $10, lease_token = null, lease_until = null,
                  preview_upload_id = null, poster_upload_id = null, error_code = null, ready_at = now(), updated_at = now()
            where id = $1::uuid and lease_token = $2::uuid`,
          [row.id, lease, previewKey, preview.size, width, height, duration, posterKey, posterSize.width, posterSize.height],
        );
        // The lease ended meanwhile: nothing is recorded, so nothing new is kept.
        if (!rowCount) {
          await dropNew();
          throw new VideoJobError("This job is no longer yours (its lease ended). Ask for work again.", 409);
        }
      } catch (error) {
        // Any error after both uploads finished (a storage or database error too): nothing new is kept.
        if (!(error instanceof VideoJobError)) await dropNew();
        throw error;
      }
    });
  } catch (error) {
    if (error instanceof Error && error.name === "FileDeletedError") {
      const gone = (await aborted(previewKey, previewUpload)) && (await aborted(posterKey, posterUpload));
      // Not aborted: the lease ends but keeps its handles, and the next claim aborts them (tidyVideoJobs).
      await db().query(
        gone
          ? `update asset_library.video_previews
                set status = 'skipped', error_code = 'deleted', lease_token = null, lease_until = null,
                    preview_upload_id = null, poster_upload_id = null, updated_at = now()
              where id = $1::uuid`
          : `update asset_library.video_previews set lease_until = now() - interval '1 second', error_code = 'deleted', updated_at = now()
              where id = $1::uuid`,
        [row.id],
      );
      return { ok: false, gone: true };
    }
    // Both uploads were finished and their objects dropped: nothing is left to abort.
    if (completed) {
      await db().query(
        `update asset_library.video_previews set preview_upload_id = null, poster_upload_id = null, updated_at = now()
          where id = $1::uuid and preview_upload_id = $2 and poster_upload_id = $3`,
        [row.id, previewUpload, posterUpload],
      );
    }
    throw error;
  }
  // The earlier preview and poster (a retry, or the browser's poster) are no longer served.
  for (const old of [row.preview_key, row.poster_key]) {
    if (old && old !== previewKey && old !== posterKey && belongsToOriginal(old, row.source_key)) await bestEffort(() => deleteObject(old));
  }
  return { ok: true };
}

const PERMANENT: readonly VideoFailureCode[] = PERMANENT_CODES;

/** The worker could not finish: back to the queue (up to 3 tries) or failed, uploads aborted. */
export async function failVideoJob(input: { id: unknown; lease: unknown; code: unknown }): Promise<{ status: "queued" | "failed" }> {
  const row = await leasedRow(input.id, input.lease);
  const lease = input.lease as string;
  const code = parseFailureCode(input.code);
  const gone =
    (row.preview_upload_id ? await aborted(keyFor(row, "preview", lease), row.preview_upload_id) : true) &&
    (row.poster_upload_id ? await aborted(keyFor(row, "poster", lease), row.poster_upload_id) : true);
  const status = afterFailedAttempt({ attempts: row.attempts, permanent: PERMANENT.includes(code) });
  if (!gone) {
    // An upload could not be aborted: end the lease but keep its handles; the next claim aborts
    // them (tidyVideoJobs) and then the job is tried again or ends failed.
    await db().query(
      `update asset_library.video_previews set lease_until = now() - interval '1 second', error_code = $3, updated_at = now()
        where id = $1::uuid and lease_token = $2::uuid`,
      [row.id, lease, code],
    );
    // Back in the queue once the next claim has aborted the upload.
    return { status: "queued" };
  }
  await db().query(
    `update asset_library.video_previews
        set status = $3, error_code = $4, lease_token = null, lease_until = null,
            preview_upload_id = null, poster_upload_id = null, updated_at = now()
      where id = $1::uuid and lease_token = $2::uuid`,
    [row.id, lease, status, code],
  );
  return { status };
}

export type VideoPreviewSummary = {
  migrated: boolean;
  queued: number;
  running: number;
  ready: number;
  failed: number;
  workerSecretSet: boolean;
  dispatchSet: boolean;
};

/** Counts for Settings → Integrations (no names, no keys). */
export async function videoPreviewSummary(): Promise<VideoPreviewSummary> {
  const config = {
    workerSecretSet: Boolean(process.env.VIDEO_WORKER_SECRET && process.env.VIDEO_WORKER_SECRET.trim().length >= 32),
    dispatchSet: Boolean(process.env.VIDEO_WORKER_GITHUB_TOKEN?.trim() && process.env.VIDEO_WORKER_GITHUB_REPO?.trim()),
  };
  try {
    const { rows } = await db().query<{ status: string; n: number }>(
      `select vp.status, count(*)::int as n
         from asset_library.video_previews vp
         join asset_library.assets a on a.id = vp.asset_id
        where a.purged_at is null
        group by vp.status`,
    );
    const count = (status: string) => rows.find((row) => row.status === status)?.n ?? 0;
    return { migrated: true, queued: count("queued"), running: count("running"), ready: count("ready"), failed: count("failed"), ...config };
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
    return { migrated: false, queued: 0, running: 0, ready: 0, failed: 0, ...config };
  }
}

/**
 * The register routes' step for a poster the browser sent with a video upload (`video_poster`,
 * a small JPEG data URL). Never fails the upload: a missing, wrong, or refused poster is skipped
 * and the worker's poster (or the file-type card) follows.
 */
export async function savePosterFromUpload(input: { assetId: string; mime: string; original: { storage: string; path: string } | null; poster: unknown }): Promise<void> {
  if (!input.poster || !input.original || input.original.storage !== "r2") return;
  const { isVideoMime } = await import("./video-media-rules");
  if (!isVideoMime(input.mime)) return;
  const { parsePosterDataUrl } = await import("./video-keys");
  const bytes = parsePosterDataUrl(input.poster);
  if (!bytes) return;
  try {
    await saveBrowserPoster({ assetId: input.assetId, sourceKey: input.original.path, bytes });
  } catch (error) {
    console.error("[video-previews] browser poster not kept", input.assetId, error instanceof Error ? error.name : "error");
  }
}
