import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { scheduleAiTagging } from "./ai-tags";
import { addAssetVersion, insertAsset, isUuid } from "./assets";
import { intakeIdentity, intakeState, probeOriginal } from "./original-intake";
import { db } from "./db";
import { CreatorError, creatorsForPerson, resolveCreators } from "./creators";
import { parseCreatorList, type CreatorDraft } from "./creator-rules";
import { DROPBOX_MAX_FILE_BYTES, mimeFromDropboxName, type DropboxFileRef } from "./dropbox";
import {
  directLinkSize,
  downloadDropboxLink,
  dropboxFolderFor,
  DropboxLinkError,
  dropboxTemporaryLink,
  findStoredCopy,
  isDropboxDirectLink,
  storeDropboxFile,
} from "./dropbox-server";
import { dropboxContentHash } from "./dropbox-content-hash";
import {
  DIRECT_JOB_LEASE_MS,
  DIRECT_JOB_RESERVE_MS,
  DROPBOX_IMPORT_LANES,
  DROPBOX_MAX_ACTIVE_JOBS,
  DROPBOX_METADATA_CONCURRENCY,
  lanesToStart,
  type DropboxJobKind,
} from "./dropbox-import-rules";
import { needsOriginalStorage } from "./large-upload";
import {
  DROPBOX_JOB_LEASE_MS,
  DROPBOX_JOB_PART_SIZE,
  DROPBOX_JOB_TIME_BUDGET_MS,
  DROPBOX_LINK_TTL_MS,
  MAX_ORIGINAL_BYTES,
  formatBytesShort,
} from "./originals-config";
import { isMissingRelation, pgErrorCode } from "./pg-errors";
import { abortMultipart, completeMultipart, createMultipart, getObjectStream, headObject, listParts, R2Error, uploadPart } from "./r2";
import { backoffMs, jobPartsThisRun, jobPercent, jobStalled, partSizeFor, planParts, r2ObjectKey } from "./r2-plan";
import { Sha256, type Sha256State } from "./sha256-incremental";

/**
 * Server-to-server Dropbox → R2 copies for files too big for the browser path or Cloudinary.
 *
 * One row per file in `dropbox_r2_jobs`. A run claims the row with a lease, reads the next
 * parts from a Dropbox temporary link with Range requests, uploads each as an R2 part, and
 * saves the ETags, byte count, and SHA-256 state after every part. When time runs low it
 * releases the lease and the caller starts the next run (a POST to the run route with the
 * cron secret). When the last part is in, the upload is completed, checked with HeadObject,
 * and the asset (or new version) is created with original_storage = 'r2'.
 *
 * The Dropbox link is stored encrypted and never leaves the server. Errors shown to people
 * are plain sentences without paths, links, or keys.
 */

export const JOBS_NOT_CONFIGURED = "Big Dropbox files can't be copied right now (CRON_SECRET is not set). Ask an admin.";
const MAX_ATTEMPTS = 5;

export type DropboxJobStatus = "queued" | "running" | "done" | "failed" | "cancelled" | "skipped";

type JobRow = {
  id: string;
  created_by_email: string;
  dropbox_file_id: string | null;
  filename: string;
  mime_type: string;
  size_bytes: string;
  asset_id: string;
  target_asset_id: string | null;
  facility_ids: string[];
  tags: string[];
  uploaded_by: string | null;
  expires_at: string | null;
  expiry_action: "restrict" | "archive";
  upload_batch_id: string | null;
  preview_public_id: string | null;
  preview_url: string | null;
  preview_width: number | null;
  preview_height: number | null;
  r2_key: string;
  upload_id: string | null;
  part_size: number;
  parts: { n: number; etag: string }[];
  bytes_done: string;
  hash_state: Sha256State | null;
  source_url_enc: string | null;
  source_url_expires_at: string | null;
  status: DropboxJobStatus;
  error: string | null;
  attempts: number;
  lease_until: string | null;
  updated_at: string;
  /** "Who made this?" chosen when the copy started (null on older jobs, or before the migration). */
  creators?: unknown;
  /** `direct` (small file, one download) or `r2` (big file, part by part). Null before the migration. */
  kind?: DropboxJobKind | null;
  /** "Upload anyway": keep the file even when the same bytes are already in ALMDAM. */
  allow_duplicate?: boolean | null;
};

// ---------------------------------------------------------------------------
// Link encryption (AES-256-GCM, key derived from CRON_SECRET)
// ---------------------------------------------------------------------------

function linkKey(): Buffer | null {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return null;
  return createHash("sha256").update(`almdam:dropbox-r2-job:v1:${secret}`).digest();
}

export function jobsConfigured(): boolean {
  return linkKey() !== null;
}

function encryptLink(link: string): string {
  const key = linkKey();
  if (!key) throw new Error(JOBS_NOT_CONFIGURED);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(link, "utf8"), cipher.final()]);
  return [iv, cipher.getAuthTag(), data].map((b) => b.toString("base64url")).join(".");
}

function decryptLink(value: string): string | null {
  const key = linkKey();
  if (!key) return null;
  try {
    const [iv, tag, data] = value.split(".").map((part) => Buffer.from(part, "base64url"));
    const decipher = createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

type Source = { link: string; name: string; size: number; expiresAt: Date; contentHash?: string | null };

/** A fresh, authoritative source for the file: a temporary link (token) or the Chooser link. */
async function resolveSource(file: { id: string | null; link: string | null; name: string }, token: string | null): Promise<Source> {
  if (file.id && token) {
    const tmp = await dropboxTemporaryLink(file.id, token, file.name);
    return {
      link: tmp.link,
      name: tmp.name,
      size: tmp.size,
      expiresAt: new Date(Date.now() + DROPBOX_LINK_TTL_MS),
      contentHash: tmp.contentHash,
    };
  }
  if (file.link && isDropboxDirectLink(file.link)) {
    const size = await directLinkSize(file.link);
    if (size == null) throw new Error(`Could not open "${file.name}" in Dropbox.`);
    return { link: file.link, name: file.name, size, expiresAt: new Date(Date.now() + DROPBOX_LINK_TTL_MS) };
  }
  const err = new Error("Dropbox is not connected. Connect Dropbox on /upload, then retry.");
  (err as Error & { code?: string }).code = "dropbox_auth";
  throw err;
}

export type CreatedJob = { id: string; filename: string; size: number; kind?: DropboxJobKind };

/**
 * Starts one job per file. Runs in the staff request (the Dropbox token is only there): it
 * reads the real size and opens the R2 multipart upload (the image engine makes every preview
 * from the original once it lands; nothing goes to Cloudinary). The copy itself happens in the background runs.
 */
export async function createDropboxR2Jobs(input: {
  files: DropboxFileRef[];
  token: string | null;
  actor: { email: string; id: string | null };
  facilityIds: string[];
  tags: string[];
  uploadedBy: string;
  expiresAt: string | null;
  expiryAction: "restrict" | "archive";
  versions: Map<string, string>;
  maxBytes?: number;
  /** "Who made this?", already resolved. Left out: the person who started the copy. */
  creators?: readonly CreatorDraft[];
}): Promise<CreatedJob[]> {
  if (!jobsConfigured()) throw new Error(JOBS_NOT_CONFIGURED);
  const maxBytes = input.maxBytes ?? MAX_ORIGINAL_BYTES;
  const facilityIds = input.facilityIds.filter((id) => isUuid(id));
  const folder = await dropboxFolderFor(facilityIds);
  const batchId = randomUUID();
  const created: CreatedJob[] = [];
  const intake = await intakeState();
  for (const file of input.files) {
    const source = await resolveSource(file, input.token);
    created.push(
      await createR2JobRow({
        file,
        source,
        token: input.token,
        actor: input.actor,
        settings: { ...input, facilityIds, folder, batchId, maxBytes, intake },
      }),
    );
  }
  return created;
}

type JobSettings = {
  facilityIds: string[];
  tags: string[];
  uploadedBy: string;
  expiresAt: string | null;
  expiryAction: "restrict" | "archive";
  versions: Map<string, string>;
  creators?: readonly CreatorDraft[];
  folder: string;
  batchId: string;
  maxBytes: number;
  intake: Awaited<ReturnType<typeof intakeState>>;
};

/** One big-file row: the R2 multipart upload opened. */
async function createR2JobRow(input: {
  file: DropboxFileRef;
  source: Source;
  token: string | null;
  actor: { email: string; id: string | null };
  settings: JobSettings;
}): Promise<CreatedJob> {
  const { file, source, settings } = input;
  const { facilityIds, batchId, maxBytes } = settings;
  if (source.size > maxBytes) {
    throw new Error(`"${source.name}" is bigger than ${formatBytesShort(maxBytes)}.`);
  }
  const mime = mimeFromDropboxName(source.name);
  const assetId = randomUUID();
  const versionOf = settings.versions.get(file.key) ?? null;
  if (versionOf && !isUuid(versionOf)) throw new Error("Invalid version asset id.");
  // No preview copy anywhere else: every picture is made from the R2 original once it lands.
  const key = r2ObjectKey(assetId, randomUUID());
  const partSize = partSizeFor(source.size, DROPBOX_JOB_PART_SIZE);
  const uploadId = await createMultipart(key, mime);
  const { rows } = await db().query<{ id: string }>(
    `insert into asset_library.dropbox_r2_jobs
       (created_by_email, created_by_user_id, dropbox_file_id, filename, mime_type, size_bytes,
        asset_id, target_asset_id, facility_ids, tags, uploaded_by, expires_at, expiry_action,
        upload_batch_id, preview_public_id, preview_url, preview_width, preview_height,
        r2_key, upload_id, part_size, hash_state, source_url_enc, source_url_expires_at, status)
     values ($1, $2::uuid, $3, $4, $5, $6, $7::uuid, $8::uuid, $9::uuid[], $10::text[], $11,
             $12::timestamptz, $13, $14::uuid, $15, $16, $17, $18, $19, $20, $21, $22::jsonb,
             $23, $24::timestamptz, 'queued')
     returning id::text as id`,
    [
      input.actor.email,
      input.actor.id && isUuid(input.actor.id) ? input.actor.id : null,
      file.id,
      source.name,
      mime,
      source.size,
      assetId,
      versionOf,
      facilityIds,
      settings.tags,
      settings.uploadedBy,
      settings.expiresAt,
      settings.expiryAction,
      batchId,
      null,
      null,
      null,
      null,
      key,
      uploadId,
      partSize,
      JSON.stringify(new Sha256().save()),
      encryptLink(source.link),
      source.expiresAt.toISOString(),
    ],
  );
  if (settings.creators && settings.creators.length > 0) {
    try {
      await db().query(`update asset_library.dropbox_r2_jobs set creators = $2::jsonb where id = $1::uuid`, [
        rows[0].id,
        JSON.stringify(settings.creators),
      ]);
    } catch (error) {
      // Before 20261026120000_review_page_fixes.sql: the person who started the copy is credited.
      if (!isMissingRelation(error)) throw error;
    }
  }
  if (source.contentHash) {
    try {
      await db().query(`update asset_library.dropbox_r2_jobs set dropbox_content_hash = $2 where id = $1::uuid`, [
        rows[0].id,
        source.contentHash,
      ]);
    } catch (error) {
      // Before 20261109120000_dropbox_import_jobs.sql there is nowhere to keep it.
      if (!isMissingRelation(error)) throw error;
    }
  }
  return { id: rows[0].id, filename: source.name, size: source.size, kind: "r2" };
}

/** The job's "Who made this?" as stored when it started, checked again; undefined when there is none. */
async function jobCreators(stored: unknown): Promise<CreatorDraft[] | undefined> {
  if (!Array.isArray(stored) || stored.length === 0) return undefined;
  const parsed = parseCreatorList(stored);
  if (!parsed.ok) return undefined;
  try {
    return await resolveCreators(parsed.creators);
  } catch (error) {
    if (error instanceof CreatorError) return undefined;
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Run
// ---------------------------------------------------------------------------

export type RunResult = { status: DropboxJobStatus | "busy" | "missing"; continue: boolean };

class TransientError extends Error {}
class LinkExpiredError extends Error {}

/**
 * Columns a run reads. Newer columns come through to_jsonb, so the same query works before
 * 20261026120000 (creators) and 20261109120000 (kind, allow_duplicate) are applied.
 */
const JOB_RETURNING = `to_jsonb(j)->'creators' as creators, coalesce(to_jsonb(j)->>'kind', 'r2') as kind,
                coalesce((to_jsonb(j)->>'allow_duplicate')::boolean, false) as allow_duplicate, j.id::text as id,`;

/** Lease length by kind: a small file is one download, a big copy runs a whole slice. */
const LEASE_MS_SQL = `(case when coalesce(to_jsonb(j)->>'kind', 'r2') = 'direct' then ${DIRECT_JOB_LEASE_MS} else ${DROPBOX_JOB_LEASE_MS} end)`;

async function claim(jobId: string, leaseId: string): Promise<JobRow | null> {
  const { rows } = await db().query<JobRow>(
    `update asset_library.dropbox_r2_jobs j
        set status = 'running', lease_id = $2::uuid,
            lease_until = now() + (${LEASE_MS_SQL} * interval '1 millisecond'), updated_at = now()
      where j.id = $1::uuid
        and j.status in ('queued', 'running')
        and (j.lease_until is null or j.lease_until < now())
      returning ${JOB_RETURNING} created_by_email, dropbox_file_id, filename, mime_type,
                size_bytes::text as size_bytes, asset_id::text as asset_id,
                target_asset_id::text as target_asset_id, facility_ids::text[] as facility_ids, tags,
                uploaded_by, expires_at::text as expires_at, expiry_action,
                upload_batch_id::text as upload_batch_id, preview_public_id, preview_url,
                preview_width, preview_height, r2_key, upload_id, part_size, parts,
                bytes_done::text as bytes_done, hash_state, source_url_enc,
                source_url_expires_at::text as source_url_expires_at, status, error, attempts,
                lease_until::text as lease_until, updated_at::text as updated_at`,
    [jobId, leaseId],
  );
  return rows[0] ?? null;
}

async function saveProgress(
  job: JobRow,
  leaseId: string,
  parts: { n: number; etag: string }[],
  bytesDone: number,
  hash: Sha256,
): Promise<void> {
  const { rowCount } = await db().query(
    `update asset_library.dropbox_r2_jobs
        set parts = $3::jsonb, bytes_done = $4, hash_state = $5::jsonb, attempts = 0, error = null,
            lease_until = now() + ($6::int * interval '1 millisecond'), updated_at = now()
      where id = $1::uuid and lease_id = $2::uuid`,
    [job.id, leaseId, JSON.stringify(parts), bytesDone, JSON.stringify(hash.save()), DROPBOX_JOB_LEASE_MS],
  );
  if (!rowCount) throw new Error("lease lost");
}

async function release(jobId: string, leaseId: string, patch: { status?: DropboxJobStatus; error?: string | null; attemptsDelta?: number } = {}) {
  await db().query(
    `update asset_library.dropbox_r2_jobs
        set lease_id = null, lease_until = null, updated_at = now(),
            status = coalesce($3, status),
            error = case when $5::boolean then $4 else error end,
            attempts = attempts + $6,
            finished_at = case when $3 in ('done', 'failed', 'cancelled') then now() else finished_at end
      where id = $1::uuid and lease_id = $2::uuid`,
    [jobId, leaseId, patch.status ?? null, patch.error ?? null, "error" in patch, patch.attemptsDelta ?? 0],
  );
}

/** One ranged read of exactly `end - start` bytes. */
async function readRange(link: string, start: number, end: number): Promise<Uint8Array> {
  let res: Response;
  try {
    res = await fetch(link, {
      headers: { Range: `bytes=${start}-${end - 1}`, "User-Agent": "ALMDAM/dropbox-r2" },
      redirect: "follow",
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new TransientError("Dropbox did not answer.");
  }
  if (res.status === 401 || res.status === 403 || res.status === 404 || res.status === 410) {
    await res.body?.cancel().catch(() => undefined);
    throw new LinkExpiredError("Dropbox link expired.");
  }
  if (res.status === 409 || res.status === 429 || res.status >= 500) {
    await res.body?.cancel().catch(() => undefined);
    throw new TransientError("Dropbox is busy.");
  }
  const whole = res.status === 200 && start === 0;
  if (res.status !== 206 && !whole) {
    await res.body?.cancel().catch(() => undefined);
    throw new TransientError("Dropbox did not return the requested part.");
  }
  const want = end - start;
  const out = new Uint8Array(want);
  let filled = 0;
  const reader = res.body!.getReader();
  try {
    while (filled < want) {
      const { done, value } = await reader.read();
      if (done) break;
      const take = Math.min(want - filled, value.byteLength);
      out.set(value.subarray(0, take), filled);
      filled += take;
    }
  } catch {
    throw new TransientError("The Dropbox connection dropped.");
  } finally {
    await reader.cancel().catch(() => undefined);
  }
  if (filled !== want) throw new TransientError("The Dropbox connection dropped.");
  return out;
}

/**
 * Copies as many parts as fit in `budgetMs`. `continue` is true when the caller should start
 * another run. Safe to call twice at once: only the lease holder works.
 */
export async function runDropboxR2Job(jobId: string, budgetMs: number = DROPBOX_JOB_TIME_BUDGET_MS): Promise<RunResult> {
  const started = Date.now();
  const leaseId = randomUUID();
  let job: JobRow | null;
  try {
    job = await claim(jobId, leaseId);
  } catch (error) {
    if (pgErrorCode(error) === "42P01") return { status: "missing", continue: false };
    throw error;
  }
  if (!job) {
    const { rows } = await db().query<{ status: DropboxJobStatus }>(
      `select status from asset_library.dropbox_r2_jobs where id = $1::uuid`,
      [jobId],
    );
    return { status: rows[0] ? "busy" : "missing", continue: false };
  }
  return runClaimedJob(job, leaseId, budgetMs - (Date.now() - started));
}

/** Runs a job this run already holds the lease on: one download for `direct`, a slice of parts for `r2`. */
async function runClaimedJob(job: JobRow, leaseId: string, budgetMs: number): Promise<RunResult> {
  if (job.kind === "direct") return runDirectJob(job, leaseId);
  return runR2Job(job, leaseId, budgetMs);
}

async function runR2Job(job: JobRow, leaseId: string, budgetMs: number): Promise<RunResult> {
  const started = Date.now();
  const size = Number(job.size_bytes);
  const plan = planParts(size, job.part_size);
  const parts = Array.isArray(job.parts) ? [...job.parts] : [];
  let bytesDone = Number(job.bytes_done);
  const fail = async (message: string) => {
    await release(job.id, leaseId, { status: "failed", error: message });
    return { status: "failed" as const, continue: false };
  };

  const link = job.source_url_enc ? decryptLink(job.source_url_enc) : null;
  if (!link || !job.upload_id) return fail("The Dropbox link is no longer available. Select Retry.");
  let hash: Sha256;
  try {
    hash = job.hash_state ? Sha256.restore(job.hash_state) : new Sha256();
  } catch {
    return fail("This copy could not continue. Select Retry to start it again.");
  }
  if (hash.bytesHashed !== bytesDone || parts.length !== plan.filter((p) => p.size > 0 && p.end <= bytesDone).length) {
    return fail("This copy could not continue. Select Retry to start it again.");
  }

  let msPerPart = 20_000;
  try {
    while (parts.length < plan.length) {
      const elapsed = Date.now() - started;
      const canDo = jobPartsThisRun({
        size,
        partSize: job.part_size,
        partsDone: parts.length,
        elapsedMs: elapsed,
        budgetMs,
        msPerPart,
      });
      // Stop when the next part might not finish inside the budget.
      if (canDo === 0 || (parts.length > 0 && elapsed + msPerPart > budgetMs)) break;
      const part = plan[parts.length];
      const partStarted = Date.now();
      if (job.source_url_expires_at && Date.parse(job.source_url_expires_at) <= Date.now()) {
        throw new LinkExpiredError("Dropbox link expired.");
      }
      const bytes = part.size === 0 ? new Uint8Array(0) : await readRange(link, part.start, part.end);
      const etag = await uploadPart({ key: job.r2_key, uploadId: job.upload_id, partNumber: part.partNumber, body: bytes });
      hash.update(bytes);
      parts.push({ n: part.partNumber, etag });
      bytesDone = part.end;
      await saveProgress(job, leaseId, parts, bytesDone, hash);
      msPerPart = Math.max(msPerPart * 0.5, Date.now() - partStarted);
    }
  } catch (error) {
    if (error instanceof Error && error.message === "lease lost") return { status: "busy", continue: false };
    if (error instanceof LinkExpiredError) return fail("The Dropbox link expired before the copy finished. Select Retry.");
    const attempts = job.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) {
      return fail(
        error instanceof TransientError
          ? "Dropbox kept dropping the connection. Select Retry to continue where it stopped."
          : "Large file storage did not answer. Select Retry to continue where it stopped.",
      );
    }
    // Back off a little before the next run picks it up again.
    await new Promise((resolve) => setTimeout(resolve, backoffMs(attempts)));
    await release(job.id, leaseId, { error: "Connection dropped — we'll retry.", attemptsDelta: 1 });
    return { status: "running", continue: true };
  }

  if (parts.length < plan.length) {
    await release(job.id, leaseId);
    return { status: "running", continue: true };
  }

  // All parts are in: complete, check, record.
  try {
    await completeMultipart(
      job.r2_key,
      job.upload_id,
      parts.map((p) => ({ PartNumber: p.n, ETag: p.etag })),
    );
    const head = await headObject(job.r2_key);
    if (!head || head.size !== size) return fail("The copied file did not match Dropbox. Select Retry to copy it again.");
    const contentSha256 = hash.digestHex();
    await recordAsset(job, size, contentSha256);
    await db().query(
      `update asset_library.dropbox_r2_jobs
          set status = 'done', content_sha256 = $3, source_url_enc = null, hash_state = null,
              lease_id = null, lease_until = null, error = null, finished_at = now(), updated_at = now()
        where id = $1::uuid and lease_id = $2::uuid`,
      [job.id, leaseId, contentSha256],
    );
    return { status: "done", continue: false };
  } catch (error) {
    console.error("[dropbox-r2] finish failed", job.id, error instanceof Error ? error.name : "error");
    const attempts = job.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) return fail("The file was copied but could not be added. Select Retry.");
    await release(job.id, leaseId, { error: "Finishing up — we'll retry.", attemptsDelta: 1 });
    return { status: "running", continue: true };
  }
}

/** Pixel size from the first megabyte of the R2 original (headers), when the engine will draw it. */
async function headPixels(key: string, size: number, mime: string): Promise<{ width: number; height: number } | null> {
  try {
    const { body } = await getObjectStream(key, [0, Math.min(1024 * 1024, size) - 1]);
    const head = Buffer.from(await new Response(body).arrayBuffer());
    const probed = await probeOriginal(head, mime, { complete: head.length >= size });
    return probed ? { width: probed.width, height: probed.height } : null;
  } catch {
    return null;
  }
}

async function recordAsset(job: JobRow, size: number, contentSha256: string): Promise<void> {
  // A file the engine draws gets an `r2/` identity, so previews and sizes come from R2;
  // anything else is `storage-only/` (file-type card, Original only). A Cloudinary thumbnail an
  // older job made (preview_url) is ignored: Cloudinary is retired.
  const identity = intakeIdentity({ slotId: job.asset_id, filename: job.filename, mime: job.mime_type, size });
  const engineOnly = Boolean(identity.url);
  const pixels = engineOnly ? await headPixels(job.r2_key, size, job.mime_type) : null;
  const original = { storage: "r2" as const, path: job.r2_key, bytes: size, width: pixels?.width ?? null, height: pixels?.height ?? null };
  const cloudinaryPublicId = identity.publicId;
  const cloudinaryUrl = identity.url;
  const width = pixels?.width ?? null;
  const height = pixels?.height ?? null;
  if (job.target_asset_id) {
    await addAssetVersion(job.target_asset_id, {
      cloudinaryPublicId,
      cloudinaryUrl,
      filename: job.filename,
      mimeType: job.mime_type,
      fileSizeBytes: size,
      uploadedBy: job.uploaded_by,
      contentSha256,
      width,
      height,
      original,
    });
    if (engineOnly) scheduleAiTagging([{ assetId: job.target_asset_id, cloudinaryPublicId, mimeType: job.mime_type }]);
    return;
  }
  // A retry after a crash between insert and the job update: the asset is already there.
  const { rows } = await db().query<{ id: string }>(`select id from asset_library.assets where id = $1::uuid`, [job.asset_id]);
  if (rows.length > 0) return;
  await insertAsset({
    id: job.asset_id,
    cloudinaryPublicId,
    cloudinaryUrl,
    filename: job.filename,
    mimeType: job.mime_type,
    fileSizeBytes: size,
    facilityIds: job.facility_ids ?? [],
    uploadedBy: job.uploaded_by,
    tags: job.tags ?? [],
    source: "dropbox",
    status: "pending",
    contentSha256,
    width,
    height,
    uploadBatchId: job.upload_batch_id,
    expiresAt: job.expires_at,
    expiryAction: job.expiry_action,
    original,
    // The "Who made this?" chosen when the copy started; older jobs credit the person who started it.
    creators:
      (await jobCreators(job.creators)) ?? (await creatorsForPerson({ id: null, email: job.created_by_email }, job.uploaded_by)),
  });
  if (engineOnly) scheduleAiTagging([{ assetId: job.asset_id, cloudinaryPublicId, mimeType: job.mime_type }]);
}

// ---------------------------------------------------------------------------
// Background imports for every size (Nov 9, 2026)
// ---------------------------------------------------------------------------

const READY_TTL_MS = 60_000;
let readyCache: { value: boolean; at: number } | null = null;

/**
 * Whether every picked file can go through a background job: CRON_SECRET is set (runs start
 * themselves and links are encrypted with it) and 20261109120000_dropbox_import_jobs.sql is
 * applied. Otherwise the import route keeps the in-request path for small files.
 */
export async function importJobsReady(): Promise<boolean> {
  if (!jobsConfigured()) return false;
  if (readyCache && Date.now() - readyCache.at < READY_TTL_MS) return readyCache.value;
  let value = false;
  try {
    await db().query(
      `select kind, dropbox_content_hash, allow_duplicate, duplicate_of, creators
         from asset_library.dropbox_r2_jobs limit 0`,
    );
    value = true;
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  readyCache = { value, at: Date.now() };
  return value;
}

/** Test hook: forget the migration probe. */
export function resetImportJobsReadyCache(): void {
  readyCache = null;
}

/**
 * SHA-256 of files an earlier Dropbox import already read, by Dropbox `content_hash`. Lets the
 * duplicate check recognise a re-picked file without downloading it. Empty before the migration.
 */
export async function knownContentSha256(dropboxHashes: string[]): Promise<Map<string, string>> {
  const unique = [...new Set(dropboxHashes.filter(Boolean))];
  const out = new Map<string, string>();
  if (unique.length === 0) return out;
  try {
    const { rows } = await db().query<{ dropbox_content_hash: string; content_sha256: string }>(
      `select distinct on (dropbox_content_hash) dropbox_content_hash, content_sha256
         from asset_library.dropbox_r2_jobs
        where dropbox_content_hash = any($1::text[])
          and content_sha256 is not null
          and status in ('done', 'skipped')
        order by dropbox_content_hash, finished_at desc nulls last`,
      [unique],
    );
    for (const row of rows) out.set(row.dropbox_content_hash, row.content_sha256);
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  return out;
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i]);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return out;
}

function isAuthError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { code?: string }).code === "dropbox_auth");
}

/** Where a picked file is read from in the background, without downloading it now. */
async function importSource(file: DropboxFileRef, token: string | null): Promise<Source> {
  // A small file's Chooser direct link already works for four hours, and the Chooser sent its
  // size. Big files keep the temporary link (authoritative size and content hash, as before).
  const small = file.bytes != null && file.bytes <= DROPBOX_MAX_FILE_BYTES && !needsOriginalStorage(file.bytes, mimeFromDropboxName(file.name));
  if (file.link && isDropboxDirectLink(file.link) && file.bytes != null && (small || !(file.id && token))) {
    return { link: file.link, name: file.name, size: file.bytes, expiresAt: new Date(Date.now() + DROPBOX_LINK_TTL_MS) };
  }
  return resolveSource(file, token);
}

/**
 * Starts the background import of a picked selection: one row per file, `direct` for files the
 * request path could take (downloaded once, then stored like an upload) and `r2` for big ones
 * (with R2 originals on). Only metadata is read here (temporary links for Extension ids), a few
 * files at a time, so the request answers quickly. A file that cannot start is listed in `failed`;
 * a Dropbox sign-in problem stops the whole call (nothing was started for it yet).
 */
export async function createDropboxImportJobs(input: {
  files: DropboxFileRef[];
  token: string | null;
  actor: { email: string; id: string | null };
  facilityIds: string[];
  tags: string[];
  uploadedBy: string;
  expiresAt: string | null;
  expiryAction: "restrict" | "archive";
  versions: Map<string, string>;
  /** Keys the person chose "Upload anyway" for: kept even when the same bytes are in ALMDAM. */
  allowDuplicate: Set<string>;
  /** Big files go to R2 jobs only with R2 originals on; otherwise the 50 MB limit applies. */
  r2Active: boolean;
  maxBytes?: number;
  creators?: readonly CreatorDraft[];
}): Promise<{ jobs: CreatedJob[]; failed: { key: string; filename: string; error: string }[]; batchId: string }> {
  if (!jobsConfigured()) throw new Error(JOBS_NOT_CONFIGURED);
  const maxBytes = input.maxBytes ?? MAX_ORIGINAL_BYTES;
  const facilityIds = input.facilityIds.filter((id) => isUuid(id));
  const folder = await dropboxFolderFor(facilityIds);
  const batchId = randomUUID();
  const intake = await intakeState();
  const settings: JobSettings = { ...input, facilityIds, folder, batchId, maxBytes, intake };
  const failed: { key: string; filename: string; error: string }[] = [];
  let authError: unknown = null;

  const results = await mapLimit(input.files, DROPBOX_METADATA_CONCURRENCY, async (file): Promise<CreatedJob | null> => {
    if (authError) return null;
    try {
      const source = await importSource(file, input.token);
      const mime = mimeFromDropboxName(source.name);
      const large = source.size > DROPBOX_MAX_FILE_BYTES || needsOriginalStorage(source.size, mime);
      if (large && input.r2Active) {
        return await createR2JobRow({ file, source, token: input.token, actor: input.actor, settings });
      }
      if (source.size > DROPBOX_MAX_FILE_BYTES) {
        throw new Error(`File "${source.name}" is too large (max 50 MB).`);
      }
      return await createDirectJobRow({ file, source, actor: input.actor, settings, allowDuplicate: input.allowDuplicate.has(file.key) });
    } catch (error) {
      if (isAuthError(error)) {
        authError = error;
        return null;
      }
      failed.push({ key: file.key, filename: file.name, error: error instanceof Error ? error.message : "Could not start the import." });
      return null;
    }
  });
  const jobs = results.filter((job): job is CreatedJob => job !== null);
  if (authError && jobs.length === 0) throw authError;
  return { jobs, failed, batchId };
}

/** One small-file row. Nothing is downloaded or stored until a run picks it up. */
async function createDirectJobRow(input: {
  file: DropboxFileRef;
  source: Source;
  actor: { email: string; id: string | null };
  settings: JobSettings;
  allowDuplicate: boolean;
}): Promise<CreatedJob> {
  const { file, source, settings } = input;
  const versionOf = settings.versions.get(file.key) ?? null;
  if (versionOf && !isUuid(versionOf)) throw new Error("Invalid version asset id.");
  const { rows } = await db().query<{ id: string }>(
    `insert into asset_library.dropbox_r2_jobs
       (kind, created_by_email, created_by_user_id, dropbox_file_id, filename, mime_type, size_bytes,
        asset_id, target_asset_id, facility_ids, tags, uploaded_by, expires_at, expiry_action,
        upload_batch_id, part_size, source_url_enc, source_url_expires_at, status,
        allow_duplicate, dropbox_content_hash, creators)
     values ('direct', $1, $2::uuid, $3, $4, $5, $6::bigint, $7::uuid, $8::uuid, $9::uuid[], $10::text[], $11,
             $12::timestamptz, $13, $14::uuid, greatest($6::bigint, 1)::int, $15, $16::timestamptz, 'queued',
             $17, $18, $19::jsonb)
     returning id::text as id`,
    [
      input.actor.email,
      input.actor.id && isUuid(input.actor.id) ? input.actor.id : null,
      file.id,
      source.name,
      mimeFromDropboxName(source.name),
      source.size,
      randomUUID(),
      versionOf,
      settings.facilityIds,
      settings.tags,
      settings.uploadedBy,
      settings.expiresAt,
      settings.expiryAction,
      settings.batchId,
      encryptLink(source.link),
      source.expiresAt.toISOString(),
      input.allowDuplicate,
      source.contentHash ?? null,
      settings.creators && settings.creators.length > 0 ? JSON.stringify(settings.creators) : null,
    ],
  );
  return { id: rows[0].id, filename: source.name, size: source.size, kind: "direct" };
}

/** Puts a small file back in the queue after a passing problem; no run takes it before `waitMs`. */
async function requeueLater(job: JobRow, leaseId: string, message: string, waitMs: number): Promise<void> {
  await db().query(
    `update asset_library.dropbox_r2_jobs
        set status = 'queued', lease_id = null, lease_until = now() + ($3::int * interval '1 millisecond'),
            error = $4, attempts = attempts + 1, updated_at = now()
      where id = $1::uuid and lease_id = $2::uuid`,
    [job.id, leaseId, waitMs, message],
  );
}

/**
 * One small file: download it once from the stored link, hash it (SHA-256 and Dropbox's
 * content hash), skip it when the same bytes are already in ALMDAM (unless "Upload anyway" or a
 * new version), then store it with the job's form settings: facilities, tags, Creators, Uploaded
 * by, and expiry. A passing problem puts it back in the queue a little later; after
 * `MAX_ATTEMPTS` it fails with a plain reason and Retry.
 */
async function runDirectJob(job: JobRow, leaseId: string): Promise<RunResult> {
  const fail = async (message: string) => {
    await release(job.id, leaseId, { status: "failed", error: message });
    return { status: "failed" as const, continue: false };
  };
  const retryLater = async (message: string, finalMessage: string) => {
    const attempts = job.attempts + 1;
    if (attempts >= MAX_ATTEMPTS) return fail(finalMessage);
    await requeueLater(job, leaseId, message, backoffMs(attempts));
    return { status: "queued" as const, continue: false };
  };

  // A retry after a crash between storing the file and marking the job: it is already there.
  if (!job.target_asset_id) {
    const { rows } = await db().query(`select 1 from asset_library.assets where id = $1::uuid`, [job.asset_id]);
    if (rows.length > 0) {
      await finishJob(job.id, leaseId, "done", { contentSha256: null, duplicateOf: null });
      return { status: "done", continue: false };
    }
  }

  const link = job.source_url_enc ? decryptLink(job.source_url_enc) : null;
  if (!link) return fail("The Dropbox link is no longer available. Select Retry.");
  if (job.source_url_expires_at && Date.parse(job.source_url_expires_at) <= Date.now()) {
    return fail("The Dropbox link expired before the import started. Select Retry.");
  }

  let fetched: { buffer: Buffer; name: string; mime: string };
  try {
    fetched = await downloadDropboxLink(link, job.filename);
  } catch (error) {
    if (error instanceof DropboxLinkError && error.kind === "expired") {
      return fail("The Dropbox link expired before the import started. Select Retry.");
    }
    if (error instanceof DropboxLinkError && error.kind === "too_large") return fail(error.message);
    return retryLater("Connection dropped — we'll retry.", "Dropbox kept dropping the connection. Select Retry.");
  }
  const contentSha256 = createHash("sha256").update(fetched.buffer).digest("hex");
  const dropboxHash = dropboxContentHash(fetched.buffer);
  await db().query(
    `update asset_library.dropbox_r2_jobs
        set bytes_done = $3, size_bytes = $3, content_sha256 = $4, dropbox_content_hash = $5, updated_at = now()
      where id = $1::uuid and lease_id = $2::uuid`,
    [job.id, leaseId, fetched.buffer.length, contentSha256, dropboxHash],
  );

  try {
    if (!job.allow_duplicate && !job.target_asset_id) {
      const copy = await findStoredCopy(contentSha256);
      if (copy) {
        await finishJob(job.id, leaseId, "skipped", { contentSha256, duplicateOf: copy.id });
        return { status: "skipped", continue: false };
      }
    }
    const [intake, folder, creators] = await Promise.all([
      intakeState(),
      dropboxFolderFor(job.facility_ids ?? []),
      job.target_asset_id ? Promise.resolve(undefined) : jobCreatorsOrStarter(job),
    ]);
    const stored = await storeDropboxFile({
      slotId: job.asset_id,
      fetched,
      contentSha256,
      folder,
      intake,
      versionOf: job.target_asset_id,
      settings: {
        facilityIds: job.facility_ids ?? [],
        uploadedBy: job.uploaded_by,
        tags: job.tags ?? [],
        expiresAt: job.expires_at,
        expiryAction: job.expiry_action,
        uploadBatchId: job.upload_batch_id,
        creators,
      },
    });
    await finishJob(job.id, leaseId, "done", { contentSha256, duplicateOf: null });
    scheduleAiTagging([stored.aiJob]);
    return { status: "done", continue: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    // Settings that will not change on a retry: say so at once.
    if (message === "Unknown facility." || message === "Cloudinary is not configured." || message === "Invalid version asset id.") {
      return fail(message);
    }
    console.error("[dropbox-import] store failed", job.id, error instanceof Error ? error.name : "error");
    return retryLater("Saving the file — we'll retry.", "The file was downloaded but could not be added. Select Retry.");
  }
}

/** The job's "Who made this?", or the person who started the import (older jobs). */
async function jobCreatorsOrStarter(job: JobRow): Promise<CreatorDraft[] | undefined> {
  return (await jobCreators(job.creators)) ?? creatorsForPerson({ id: null, email: job.created_by_email }, job.uploaded_by);
}

async function finishJob(
  jobId: string,
  leaseId: string,
  status: "done" | "skipped",
  result: { contentSha256: string | null; duplicateOf: string | null },
): Promise<void> {
  // A skipped file keeps its link a while, so "Import anyway" can use it.
  await db().query(
    `update asset_library.dropbox_r2_jobs
        set status = $3, content_sha256 = coalesce($4, content_sha256), duplicate_of = $5::uuid,
            source_url_enc = case when $3 = 'done' then null else source_url_enc end,
            hash_state = null, lease_id = null, lease_until = null, error = null,
            finished_at = now(), updated_at = now()
      where id = $1::uuid and lease_id = $2::uuid`,
    [jobId, leaseId, status, result.contentSha256, result.duplicateOf],
  );
}

/**
 * Claims the oldest waiting file for this run, unless `DROPBOX_MAX_ACTIVE_JOBS` files are already
 * being copied (by anyone). `skip locked` keeps two runs off the same row.
 */
async function claimNextDue(leaseId: string): Promise<JobRow | null> {
  const { rows } = await db().query<JobRow>(
    `with next as (
       select j.id
         from asset_library.dropbox_r2_jobs j
        where j.status in ('queued', 'running')
          and (j.lease_until is null or j.lease_until < now())
          and (select count(*) from asset_library.dropbox_r2_jobs a
                where a.status = 'running' and a.lease_until > now()) < $2
        order by j.created_at, j.id
        limit 1
        for update skip locked
     )
     update asset_library.dropbox_r2_jobs j
        set status = 'running', lease_id = $1::uuid,
            lease_until = now() + (${LEASE_MS_SQL} * interval '1 millisecond'), updated_at = now()
       from next
      where j.id = next.id
      returning ${JOB_RETURNING}
                created_by_email, dropbox_file_id, filename, mime_type,
                size_bytes::text as size_bytes, j.asset_id::text as asset_id,
                target_asset_id::text as target_asset_id, facility_ids::text[] as facility_ids, tags,
                uploaded_by, expires_at::text as expires_at, expiry_action,
                upload_batch_id::text as upload_batch_id, preview_public_id, preview_url,
                preview_width, preview_height, r2_key, upload_id, part_size, parts,
                bytes_done::text as bytes_done, hash_state, source_url_enc,
                source_url_expires_at::text as source_url_expires_at, status, error, attempts,
                lease_until::text as lease_until, j.updated_at::text as updated_at`,
    [leaseId, DROPBOX_MAX_ACTIVE_JOBS],
  );
  return rows[0] ?? null;
}

/** Files being copied right now, and files waiting with nobody on them (everyone's). */
export async function dropboxWorkCounts(): Promise<{ active: number; due: number; soonestMs: number | null }> {
  try {
    const { rows } = await db().query<{ active: string; due: string; soonest_ms: string | null }>(
      `select count(*) filter (where status = 'running' and lease_until > now())::text as active,
              count(*) filter (where status in ('queued', 'running') and (lease_until is null or lease_until < now()))::text as due,
              (min(extract(epoch from lease_until - now()) * 1000)
                 filter (where status = 'queued' and lease_until > now()))::text as soonest_ms
         from asset_library.dropbox_r2_jobs
        where status in ('queued', 'running')`,
    );
    const row = rows[0];
    return {
      active: Number(row?.active ?? 0),
      due: Number(row?.due ?? 0),
      soonestMs: row?.soonest_ms == null ? null : Math.max(0, Number(row.soonest_ms)),
    };
  } catch (error) {
    if (pgErrorCode(error) === "42P01") return { active: 0, due: 0, soonestMs: null };
    throw error;
  }
}

export type DropboxWorkResult = {
  /** A big copy that used up its slice: start its next run by id. */
  continueJob: string | null;
  /** Files are still waiting: start another lane run. */
  more: boolean;
};

/**
 * One run of a lane: the given job first (a retry or a big copy's next slice), then the oldest
 * waiting files one after another until the slice is nearly used up. A few lanes per import
 * (`DROPBOX_IMPORT_LANES`) work through a big selection without one function per file.
 */
export async function runDropboxWork(input: { jobId?: string | null; budgetMs?: number } = {}): Promise<DropboxWorkResult> {
  const started = Date.now();
  const budgetMs = input.budgetMs ?? DROPBOX_JOB_TIME_BUDGET_MS;
  const left = () => budgetMs - (Date.now() - started);
  if (input.jobId) {
    const result = await runDropboxR2Job(input.jobId, budgetMs);
    if (result.continue) return { continueJob: input.jobId, more: false };
  }
  for (;;) {
    if (left() < DIRECT_JOB_RESERVE_MS) {
      const counts = await dropboxWorkCounts();
      return { continueJob: null, more: counts.due > 0 || counts.soonestMs != null };
    }
    const leaseId = randomUUID();
    let job: JobRow | null;
    try {
      job = await claimNextDue(leaseId);
    } catch (error) {
      if (pgErrorCode(error) === "42P01") return { continueJob: null, more: false };
      throw error;
    }
    if (!job) {
      // Nothing free: a file waiting out a short retry pause is worth waiting for in this run.
      const counts = await dropboxWorkCounts();
      if (counts.due > 0 && counts.active >= DROPBOX_MAX_ACTIVE_JOBS) return { continueJob: null, more: false };
      if (counts.soonestMs != null && counts.soonestMs < Math.min(45_000, left() - DIRECT_JOB_RESERVE_MS)) {
        await new Promise((resolve) => setTimeout(resolve, counts.soonestMs! + 250));
        continue;
      }
      return { continueJob: null, more: counts.soonestMs != null };
    }
    try {
      const result = await runClaimedJob(job, leaseId, left());
      if (result.continue && job.kind !== "direct") return { continueJob: job.id, more: false };
    } catch (error) {
      // The lease runs out and the file is picked up again; keep the lane going.
      console.error("[dropbox-import] run failed", job.id, error instanceof Error ? error.name : "error");
    }
  }
}

/**
 * Right after an import is created (inside that request's `after()`): starts the other lanes, and
 * works as one lane itself, so the import moves even if a hand-off to the run route is refused.
 */
export async function kickOffDropboxImport(origin: string): Promise<void> {
  try {
    await startDropboxLanes(origin, { want: DROPBOX_IMPORT_LANES - 1 });
  } catch (error) {
    console.error("[dropbox-import] could not start lanes", error instanceof Error ? error.name : "error");
  }
  const result = await runDropboxWork();
  if (result.continueJob) await triggerJobRun(origin, result.continueJob);
  else if (result.more) await triggerLaneRun(origin);
}

/** Starts one lane run (POST to the run route with the cron secret); true when it answered 202. */
export async function triggerLaneRun(origin: string): Promise<boolean> {
  return postRun(origin, { lane: true });
}

/**
 * Starts lane runs for waiting files: up to `want` (default `DROPBOX_IMPORT_LANES`), never more
 * than files are waiting, and never past `DROPBOX_MAX_ACTIVE_JOBS` files in progress. With
 * `topUp`, lanes already working count toward `want` (the progress poll and the cron).
 */
export async function startDropboxLanes(origin: string, options: { want?: number; topUp?: boolean } = {}): Promise<number> {
  const counts = await dropboxWorkCounts();
  const base = options.want ?? DROPBOX_IMPORT_LANES;
  const want = options.topUp ? base - counts.active : base;
  const n = lanesToStart({ due: counts.due, active: counts.active, want });
  let started = 0;
  for (let i = 0; i < n; i += 1) {
    if (await triggerLaneRun(origin)) started += 1;
  }
  return started;
}

// ---------------------------------------------------------------------------
// Retry, list, chaining
// ---------------------------------------------------------------------------

/**
 * Retry a failed (or stuck) job with a fresh Dropbox link. Parts already in R2 are kept, so it
 * continues where it stopped. If the R2 upload itself is gone, it starts over.
 */
export async function retryDropboxR2Job(input: {
  jobId: string;
  token: string | null;
  actor: { email: string; isAdmin: boolean };
  /** "Import anyway" on a file skipped as already in ALMDAM. */
  allowDuplicate?: boolean;
}): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  const { rows } = await db().query<JobRow>(
    `select j.id::text as id, created_by_email, dropbox_file_id, filename, status, r2_key, upload_id,
            lease_until::text as lease_until, size_bytes::text as size_bytes, mime_type,
            coalesce(to_jsonb(j)->>'kind', 'r2') as kind, source_url_enc,
            source_url_expires_at::text as source_url_expires_at
       from asset_library.dropbox_r2_jobs j where j.id = $1::uuid`,
    [input.jobId],
  );
  const job = rows[0];
  if (!job || (!input.actor.isAdmin && job.created_by_email.toLowerCase() !== input.actor.email.toLowerCase())) {
    return { ok: false, status: 404, error: "Not found" };
  }
  if (job.status === "done") return { ok: false, status: 400, error: "This copy already finished." };
  if (job.status === "skipped" && !input.allowDuplicate) {
    return { ok: false, status: 400, error: "This file is already in ALMDAM. Choose Import anyway to add it again." };
  }
  if (job.status === "running" && !jobStalled(job.lease_until, Date.now())) {
    return { ok: false, status: 409, error: "This copy is still running." };
  }
  if (job.kind === "direct") return retryDirectJob(job, input.token, Boolean(input.allowDuplicate));
  const source = await resolveSource({ id: job.dropbox_file_id, link: null, name: job.filename }, input.token);
  let uploadGone = !job.upload_id;
  if (job.upload_id) {
    try {
      await listParts(job.r2_key, job.upload_id);
    } catch (error) {
      if (error instanceof R2Error && (error.status === 410 || error.status === 404)) uploadGone = true;
      else throw error;
    }
  }
  if (uploadGone || source.size !== Number(job.size_bytes)) {
    // The file changed in Dropbox, or R2 dropped the unfinished upload: start the copy over.
    if (job.upload_id) await abortMultipart(job.r2_key, job.upload_id).catch(() => undefined);
    const uploadId = await createMultipart(job.r2_key, job.mime_type);
    await db().query(
      `update asset_library.dropbox_r2_jobs
          set size_bytes = $2, part_size = $3, upload_id = $4, parts = '[]'::jsonb, bytes_done = 0,
              hash_state = $5::jsonb, source_url_enc = $6, source_url_expires_at = $7::timestamptz,
              status = 'queued', error = null, attempts = 0, lease_id = null, lease_until = null,
              finished_at = null, updated_at = now()
        where id = $1::uuid`,
      [
        job.id,
        source.size,
        partSizeFor(source.size, DROPBOX_JOB_PART_SIZE),
        uploadId,
        JSON.stringify(new Sha256().save()),
        encryptLink(source.link),
        source.expiresAt.toISOString(),
      ],
    );
    return { ok: true };
  }
  await db().query(
    `update asset_library.dropbox_r2_jobs
        set source_url_enc = $2, source_url_expires_at = $3::timestamptz, status = 'queued',
            error = null, attempts = 0, lease_id = null, lease_until = null, finished_at = null,
            updated_at = now()
      where id = $1::uuid`,
    [job.id, encryptLink(source.link), source.expiresAt.toISOString()],
  );
  return { ok: true };
}

/**
 * A small file goes back in the queue with a fresh temporary link (a token and a Dropbox id), or
 * with the Chooser link it already has while that still works. Nothing it stored is kept, so it
 * starts from the download.
 */
async function retryDirectJob(
  job: JobRow,
  token: string | null,
  allowDuplicate: boolean,
): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  let link: string | null = null;
  let expiresAt: string | null = null;
  if (job.dropbox_file_id && token) {
    const source = await resolveSource({ id: job.dropbox_file_id, link: null, name: job.filename }, token);
    link = source.link;
    expiresAt = source.expiresAt.toISOString();
  } else if (job.source_url_enc && job.source_url_expires_at && Date.parse(job.source_url_expires_at) > Date.now() + 60_000) {
    link = decryptLink(job.source_url_enc);
    expiresAt = job.source_url_expires_at;
  }
  if (!link || !expiresAt) {
    if (job.dropbox_file_id) {
      const err = new Error("Dropbox is not connected. Connect Dropbox on /upload, then retry.");
      (err as Error & { code?: string }).code = "dropbox_auth";
      throw err;
    }
    return { ok: false, status: 409, error: "This Dropbox link has expired. Pick the file in Dropbox again." };
  }
  await db().query(
    `update asset_library.dropbox_r2_jobs
        set source_url_enc = $2, source_url_expires_at = $3::timestamptz, status = 'queued',
            allow_duplicate = allow_duplicate or $4, duplicate_of = null, bytes_done = 0,
            error = null, attempts = 0, lease_id = null, lease_until = null, finished_at = null,
            updated_at = now()
      where id = $1::uuid`,
    [job.id, encryptLink(link), expiresAt, allowDuplicate],
  );
  return { ok: true };
}

export type DropboxJobView = {
  id: string;
  kind: DropboxJobKind;
  /** The import this file came in with (one Dropbox pick). */
  batch_id: string | null;
  filename: string;
  size_bytes: number;
  bytes_done: number;
  percent: number;
  status: DropboxJobStatus;
  error: string | null;
  /** The new file (or the file that got a new version) once done; the file it matched when skipped. */
  asset_id: string | null;
  created_at: string;
  stalled: boolean;
};

/** Recent jobs for one person (admins see everyone's), newest import first. */
export async function listDropboxR2Jobs(
  actor: { email: string; isAdmin: boolean },
  options: { limit?: number } = {},
): Promise<DropboxJobView[]> {
  try {
    const { rows } = await db().query<{
      id: string;
      kind: DropboxJobKind;
      batch_id: string | null;
      filename: string;
      size_bytes: string;
      bytes_done: string;
      status: DropboxJobStatus;
      error: string | null;
      asset_id: string;
      target_asset_id: string | null;
      duplicate_of: string | null;
      created_at: string;
      lease_until: string | null;
      updated_at: string;
    }>(
      `select j.id::text as id, coalesce(to_jsonb(j)->>'kind', 'r2') as kind,
              upload_batch_id::text as batch_id, filename,
              size_bytes::text as size_bytes, bytes_done::text as bytes_done,
              status, error, asset_id::text as asset_id, target_asset_id::text as target_asset_id,
              to_jsonb(j)->>'duplicate_of' as duplicate_of,
              created_at::text as created_at, lease_until::text as lease_until, updated_at::text as updated_at
         from asset_library.dropbox_r2_jobs j
        where ($2::boolean or lower(created_by_email) = lower($1))
          and (status in ('queued', 'running', 'failed') or finished_at > now() - interval '1 day')
          and created_at > now() - interval '14 days'
        order by created_at desc, j.id
        limit $3`,
      [actor.email, actor.isAdmin, Math.max(1, Math.min(options.limit ?? 500, 1000))],
    );
    const now = Date.now();
    return rows.map((row) => {
      const size = Number(row.size_bytes);
      const done = Number(row.bytes_done);
      const open = row.status === "queued" || row.status === "running";
      return {
        id: row.id,
        kind: row.kind === "direct" ? "direct" : "r2",
        batch_id: row.batch_id,
        filename: row.filename,
        size_bytes: size,
        bytes_done: done,
        percent: row.status === "done" ? 100 : jobPercent(done, size),
        status: row.status,
        error: row.error,
        asset_id:
          row.status === "done" ? (row.target_asset_id ?? row.asset_id) : row.status === "skipped" ? row.duplicate_of : null,
        created_at: row.created_at,
        stalled: open && jobStalled(row.lease_until, now) && now - Date.parse(row.updated_at) > 60_000,
      };
    });
  } catch (error) {
    if (pgErrorCode(error) === "42P01") return [];
    throw error;
  }
}

/** Open jobs whose last run died or timed out (for the cron and the progress poll). */
export async function stalledJobIds(limit = 10): Promise<string[]> {
  try {
    const { rows } = await db().query<{ id: string }>(
      `select id::text as id from asset_library.dropbox_r2_jobs
        where status in ('queued', 'running')
          and (lease_until is null or lease_until < now())
          and updated_at < now() - interval '1 minute'
        order by updated_at
        limit $1`,
      [limit],
    );
    return rows.map((row) => row.id);
  } catch (error) {
    if (pgErrorCode(error) === "42P01") return [];
    throw error;
  }
}

/**
 * Starts the next run of one job: POST to the run route with the cron secret. The run route
 * answers 202 right away and works after the response, so this only waits for that answer. When
 * that job is done, the same run goes on with other waiting files (a lane).
 */
export async function triggerJobRun(origin: string, jobId: string): Promise<boolean> {
  return postRun(origin, { job_id: jobId });
}

async function postRun(origin: string, body: { job_id: string } | { lane: true }): Promise<boolean> {
  const secret = process.env.CRON_SECRET?.trim();
  if (!secret) return false;
  const headers: Record<string, string> = {
    Authorization: `Bearer ${secret}`,
    "Content-Type": "application/json",
  };
  // Lets the run reach a protected preview deployment (Vercel sets this when enabled).
  const bypass = process.env.VERCEL_AUTOMATION_BYPASS_SECRET?.trim();
  if (bypass) headers["x-vercel-protection-bypass"] = bypass;
  try {
    const res = await fetch(`${origin}/api/dropbox/r2-jobs/run`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
      cache: "no-store",
    });
    return res.status === 202;
  } catch {
    return false;
  }
}

/** The site's own origin for chaining: production URL when set, else the request's origin. */
export function selfOrigin(request: Request): string {
  return new URL(request.url).origin;
}
