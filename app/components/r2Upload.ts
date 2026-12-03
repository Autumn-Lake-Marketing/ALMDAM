import {
  R2_PART_MAX_ATTEMPTS,
  R2_PRESIGN_BATCH,
  R2_UPLOAD_CONCURRENCY,
} from "@/lib/originals-config";
import {
  backoffMs,
  completionParts,
  mergeResume,
  planParts,
  type PlannedPart,
  type UploadedPart,
} from "@/lib/r2-plan";

/**
 * Browser side of an R2 multipart upload. Parts go straight to R2 with presigned URLs (signed
 * in batches by /api/upload/multipart), several at a time, each retried with backoff. The
 * key and upload id are kept in localStorage so picking the same file again after a refresh
 * skips the parts R2 already has.
 */

export type UploadPhase = "waiting" | "checking" | "uploading" | "retrying" | "finishing" | "done" | "failed";

export type FileProgress = {
  phase: UploadPhase;
  loaded: number;
  total: number;
  /** Plain-English status line, e.g. "Connection dropped — we'll retry". */
  note?: string;
};

export type ProgressFn = (progress: FileProgress) => void;

export type UploadContext = { uploadLinkToken?: string; assetId?: string };

export const CONNECTION_DROPPED = "Connection dropped — we'll retry";
const STORAGE_CORS = "Large file storage is not accepting uploads from this site yet. Ask an admin.";
const UPLOAD_EXPIRED = "This upload took too long and expired. Start it again.";

type R2Slot = { key: string; upload_id: string; part_size: number; resumed?: boolean };

// ---------------------------------------------------------------------------
// Resume records (localStorage)
// ---------------------------------------------------------------------------

const RESUME_STORE = "almdam:r2-resume:v1";
/** R2 drops unfinished multipart uploads after about a week; forget ours a bit sooner. */
const RESUME_MAX_AGE_MS = 6 * 24 * 60 * 60 * 1000;

type ResumeRecord = { key: string; upload_id: string; part_size: number; saved_at: number };

function resumeId(file: File, ctx: UploadContext): string {
  const scope = ctx.uploadLinkToken ? `link:${ctx.uploadLinkToken.slice(0, 12)}` : "staff";
  return [scope, ctx.assetId ?? "new", file.name, file.size, file.lastModified].join("\u0000");
}

function readStore(): Record<string, ResumeRecord> {
  try {
    const raw = window.localStorage.getItem(RESUME_STORE);
    const parsed = raw ? (JSON.parse(raw) as Record<string, ResumeRecord>) : {};
    const now = Date.now();
    for (const [id, rec] of Object.entries(parsed)) {
      if (!rec || typeof rec !== "object" || now - Number(rec.saved_at) > RESUME_MAX_AGE_MS) delete parsed[id];
    }
    return parsed;
  } catch {
    return {};
  }
}

function writeStore(store: Record<string, ResumeRecord>): void {
  try {
    window.localStorage.setItem(RESUME_STORE, JSON.stringify(store));
  } catch {
    // Private mode or full storage: resume just won't be offered.
  }
}

/** The unfinished upload for this file, if this browser started one. */
export function readResume(file: File, ctx: UploadContext): { key: string; upload_id: string } | null {
  if (typeof window === "undefined") return null;
  const rec = readStore()[resumeId(file, ctx)];
  return rec ? { key: rec.key, upload_id: rec.upload_id } : null;
}

function saveResume(file: File, ctx: UploadContext, slot: R2Slot): void {
  const store = readStore();
  store[resumeId(file, ctx)] = { key: slot.key, upload_id: slot.upload_id, part_size: slot.part_size, saved_at: Date.now() };
  writeStore(store);
}

export function clearResume(file: File, ctx: UploadContext): void {
  const store = readStore();
  delete store[resumeId(file, ctx)];
  writeStore(store);
}

// ---------------------------------------------------------------------------
// Server calls
// ---------------------------------------------------------------------------

async function multipart<T>(ctx: UploadContext, body: Record<string, unknown>): Promise<T> {
  let res: Response;
  try {
    res = await fetch("/api/upload/multipart", {
      method: "POST",
      credentials: "include",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        ...body,
        ...(ctx.uploadLinkToken ? { upload_link_token: ctx.uploadLinkToken } : {}),
        ...(ctx.assetId ? { asset_id: ctx.assetId } : {}),
      }),
    });
  } catch {
    throw new RetryableError(CONNECTION_DROPPED);
  }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    if (res.status === 410) throw new FatalError(UPLOAD_EXPIRED);
    if (res.status >= 500 || res.status === 429) throw new RetryableError(data.error ?? CONNECTION_DROPPED);
    throw new FatalError(data.error ?? "Upload failed, please try again.");
  }
  return data;
}

class RetryableError extends Error {}
class FatalError extends Error {}

// ---------------------------------------------------------------------------
// Part PUT with upload progress (fetch has no upload progress events)
// ---------------------------------------------------------------------------

function putPart(url: string, body: Blob, onBytes: (loaded: number) => void, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.upload.onprogress = (event) => onBytes(event.loaded);
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        const etag = xhr.getResponseHeader("ETag");
        // Without ETag exposed by the bucket's CORS rule the upload can never be completed.
        if (!etag) reject(new FatalError(STORAGE_CORS));
        else resolve(etag);
        return;
      }
      // 403: the signed URL expired (slow link); a fresh one is signed on retry.
      reject(new RetryableError(xhr.status === 403 ? "Upload link expired — signing a new one" : CONNECTION_DROPPED));
    };
    xhr.onerror = () => reject(new RetryableError(CONNECTION_DROPPED));
    xhr.ontimeout = () => reject(new RetryableError(CONNECTION_DROPPED));
    const abort = () => {
      xhr.abort();
      reject(new FatalError("Upload cancelled."));
    };
    if (signal.aborted) {
      abort();
      return;
    }
    signal.addEventListener("abort", abort, { once: true });
    xhr.send(body);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function waitForOnline(): Promise<void> {
  if (typeof navigator === "undefined" || navigator.onLine !== false) return Promise.resolve();
  return new Promise((resolve) => window.addEventListener("online", () => resolve(), { once: true }));
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

/**
 * Sends `file` into the multipart upload `slot` and completes it. Returns the stored size.
 * `onProgress` gets bytes sent so far (parts already in R2 count as sent).
 */
export async function uploadOriginalToR2(
  file: File,
  slot: R2Slot,
  ctx: UploadContext,
  onProgress?: ProgressFn,
  signal: AbortSignal = new AbortController().signal,
): Promise<number> {
  const plan = planParts(file.size, slot.part_size);
  saveResume(file, ctx, slot);

  let done: UploadedPart[] = [];
  let todo: PlannedPart[] = plan;
  if (slot.resumed) {
    onProgress?.({ phase: "checking", loaded: 0, total: file.size, note: "Picking up where it stopped…" });
    const listed = await withRetries(
      () => multipart<{ parts: { part_number: number; etag: string; size: number }[] }>(ctx, {
        action: "list",
        key: slot.key,
        upload_id: slot.upload_id,
      }),
      onProgress,
      () => ({ loaded: 0, total: file.size }),
    );
    ({ done, todo } = mergeResume(
      plan,
      listed.parts.map((p) => ({ partNumber: p.part_number, etag: p.etag, size: p.size })),
    ));
  }

  const finished = new Map<number, string>(done.map((p) => [p.partNumber, p.etag]));
  let confirmedBytes = done.reduce((sum, p) => sum + p.size, 0);
  const inFlight = new Map<number, number>();
  let note: string | undefined;
  const report = (phase: UploadPhase = "uploading") => {
    let loaded = confirmedBytes;
    for (const bytes of inFlight.values()) loaded += bytes;
    onProgress?.({ phase, loaded: Math.min(loaded, file.size), total: file.size, note });
  };
  report();

  // Presigned URLs, fetched in batches for the parts still to send.
  const urls = new Map<number, string>();
  let signing: Promise<void> | null = null;
  const queue = [...todo];
  async function urlFor(part: PlannedPart, fresh: boolean): Promise<string> {
    if (fresh) urls.delete(part.partNumber);
    while (!urls.has(part.partNumber)) {
      if (!signing) {
        const wanted = [part.partNumber, ...queue.map((p) => p.partNumber)]
          .filter((n, i, all) => !urls.has(n) && all.indexOf(n) === i)
          .slice(0, R2_PRESIGN_BATCH);
        signing = multipart<{ urls: { part_number: number; url: string }[] }>(ctx, {
          action: "sign",
          key: slot.key,
          upload_id: slot.upload_id,
          part_numbers: wanted,
        })
          .then((data) => {
            for (const row of data.urls) urls.set(row.part_number, row.url);
          })
          .finally(() => {
            signing = null;
          });
      }
      await signing;
    }
    return urls.get(part.partNumber)!;
  }

  async function sendPart(part: PlannedPart): Promise<void> {
    let fresh = false;
    for (let attempt = 1; ; attempt++) {
      try {
        await waitForOnline();
        const url = await urlFor(part, fresh);
        const etag = await putPart(
          url,
          file.slice(part.start, part.end),
          (loaded) => {
            inFlight.set(part.partNumber, loaded);
            report(note ? "retrying" : "uploading");
          },
          signal,
        );
        inFlight.delete(part.partNumber);
        urls.delete(part.partNumber);
        finished.set(part.partNumber, etag);
        confirmedBytes += part.size;
        note = undefined;
        report();
        return;
      } catch (error) {
        inFlight.delete(part.partNumber);
        if (error instanceof FatalError || signal.aborted || attempt >= R2_PART_MAX_ATTEMPTS) throw error;
        fresh = true;
        note = error instanceof Error && error.message ? error.message : CONNECTION_DROPPED;
        report("retrying");
        await sleep(backoffMs(attempt));
      }
    }
  }

  let failure: unknown = null;
  async function worker() {
    for (;;) {
      if (failure) return;
      const part = queue.shift();
      if (!part) return;
      try {
        await sendPart(part);
      } catch (error) {
        failure = failure ?? error;
        return;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(R2_UPLOAD_CONCURRENCY, Math.max(1, todo.length)) }, () => worker()));
  if (failure) {
    onProgress?.({ phase: "failed", loaded: confirmedBytes, total: file.size, note: messageOf(failure) });
    // Keep the resume record: picking the same file again continues from here.
    throw new Error(messageOf(failure));
  }

  const parts = completionParts(
    plan,
    [...finished.entries()].map(([partNumber, etag]) => ({ partNumber, etag })),
  );
  if (!parts) throw new Error("Some parts are missing. Try again.");
  onProgress?.({ phase: "finishing", loaded: file.size, total: file.size, note: "Finishing upload…" });
  const completed = await withRetries(
    () =>
      multipart<{ size: number }>(ctx, {
        action: "complete",
        key: slot.key,
        upload_id: slot.upload_id,
        parts: parts.map((p) => ({ part_number: p.PartNumber, etag: p.ETag })),
      }),
    onProgress,
    () => ({ loaded: file.size, total: file.size }),
  );
  clearResume(file, ctx);
  return completed.size;
}

async function withRetries<T>(
  fn: () => Promise<T>,
  onProgress: ProgressFn | undefined,
  at: () => { loaded: number; total: number },
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (error) {
      if (!(error instanceof RetryableError) || attempt >= R2_PART_MAX_ATTEMPTS) throw new Error(messageOf(error));
      onProgress?.({ phase: "retrying", ...at(), note: error.message || CONNECTION_DROPPED });
      await waitForOnline();
      await sleep(backoffMs(attempt));
    }
  }
}

function messageOf(error: unknown): string {
  if (error instanceof RetryableError) return "The connection kept dropping. Pick the file again to continue where it stopped.";
  return error instanceof Error && error.message ? error.message : "Upload failed, please try again.";
}
