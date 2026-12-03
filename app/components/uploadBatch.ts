import type { UploadSignResponse, UploadSignSlot } from "@/lib/upload-sign";
import {
  readResume,
  uploadOriginalToR2,
  type FileProgress,
  type UploadContext,
} from "@/app/components/r2Upload";
import { captureVideoPoster } from "@/app/components/videoPoster";
import { withinPosterBudget } from "@/lib/video-media-rules";

export type { FileProgress, UploadContext };

/** Files sent together upload this many at a time (each R2 upload sends 4 parts at once itself). */
export const UPLOAD_CONCURRENCY = 2;
/** New versions sent together upload this many at a time (they used to go one after another). */
export const VERSION_UPLOAD_CONCURRENCY = 2;

export type DirectUploadAsset = {
  id: string;
  filename: string;
  mime_type: string;
  file_size_bytes: number;
  content_sha256: string;
  /** R2 key of the original (every file). */
  original_storage_path: string;
  original_storage: "r2";
  /** Videos: a poster frame taken in this browser (small JPEG data URL), when it could decode the file. */
  video_poster?: string;
};

export type HashedFile = {
  file: File;
  content_sha256: string;
};

export async function mapPool<T, R>(
  items: T[],
  limit: number,
  fn: (item: T, i: number) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return out;
}

export const UPLOAD_FAILED = "Upload failed, please try again.";

/**
 * One file: the full original goes to R2 (multipart, resumable). The server reads its pixel size
 * and makes every preview from it; nothing goes to Cloudinary.
 */
async function uploadOne(
  item: HashedFile,
  slot: UploadSignSlot,
  ctx: UploadContext,
  onProgress?: (progress: FileProgress) => void,
): Promise<DirectUploadAsset> {
  const file = item.file;
  const original = slot.original;
  if (!original || original.storage !== "r2") throw new Error(UPLOAD_FAILED);
  // Videos: a poster frame from the local file, taken while the bytes go up (never fails the upload).
  const poster = captureVideoPoster(file).catch(() => null);
  await uploadOriginalToR2(file, original, ctx, (progress) => onProgress?.(progress));
  const videoPoster = await poster;
  onProgress?.({ phase: "done", loaded: file.size, total: file.size });
  return {
    id: slot.public_id,
    filename: file.name,
    mime_type: file.type || "application/octet-stream",
    file_size_bytes: file.size,
    content_sha256: item.content_sha256,
    original_storage_path: original.key,
    original_storage: "r2",
    ...(videoPoster ? { video_poster: videoPoster } : {}),
  };
}

export async function uploadFiles(
  files: HashedFile[],
  signed: UploadSignResponse,
  options: { ctx?: UploadContext; onProgress?: (index: number, progress: FileProgress) => void } = {},
): Promise<{
  succeeded: DirectUploadAsset[];
  failed: { name: string; error: string }[];
}> {
  const ctx = options.ctx ?? {};
  const outcomes = await mapPool(files, UPLOAD_CONCURRENCY, async (item, i) => {
    try {
      const slot = signed.uploads[i];
      if (!slot) throw new Error(UPLOAD_FAILED);
      return {
        ok: true as const,
        asset: await uploadOne(item, slot, ctx, (progress) => options.onProgress?.(i, progress)),
      };
    } catch (err) {
      const error = err instanceof Error ? err.message : UPLOAD_FAILED;
      options.onProgress?.(i, { phase: "failed", loaded: 0, total: item.file.size, note: error });
      return {
        ok: false as const,
        name: item.file.name,
        error,
      };
    }
  });
  return {
    // All of these go in one register request: posters past the budget are left out (lib/video-media-rules.ts).
    succeeded: withinPosterBudget(outcomes.filter((o) => o.ok).map((o) => o.asset)),
    failed: outcomes.filter((o) => !o.ok),
  };
}

/** `resume` for POST /api/upload/sign: unfinished R2 uploads this browser started for these files. */
export function resumeFor(files: File[], ctx: UploadContext): ({ key: string; upload_id: string } | null)[] {
  return files.map((file) => readResume(file, ctx));
}

/** Fields the register routes need (the server reads width, height, and transparency itself). */
export function registerFields(asset: DirectUploadAsset) {
  return {
    filename: asset.filename,
    mime_type: asset.mime_type,
    file_size_bytes: asset.file_size_bytes,
    content_sha256: asset.content_sha256,
    original_storage_path: asset.original_storage_path,
    original_storage: asset.original_storage,
    ...(asset.video_poster ? { video_poster: asset.video_poster } : {}),
  };
}

export async function uploadNewVersion(input: {
  assetId: string;
  file: File;
  content_sha256: string;
  uploadedBy?: string | null;
  uploadLinkToken?: string;
  onProgress?: (progress: FileProgress) => void;
}): Promise<void> {
  const ctx: UploadContext = { assetId: input.assetId, uploadLinkToken: input.uploadLinkToken };
  const signRes = await fetch("/api/upload/sign", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      count: 1,
      asset_id: input.assetId,
      mimes: [input.file.type],
      sizes: [input.file.size],
      resume: resumeFor([input.file], ctx),
      ...(input.uploadLinkToken ? { upload_link_token: input.uploadLinkToken } : {}),
    }),
  });
  const signed = (await signRes.json()) as UploadSignResponse;
  if (!signRes.ok) throw new Error(signed.error ?? UPLOAD_FAILED);
  const { succeeded, failed } = await uploadFiles(
    [{ file: input.file, content_sha256: input.content_sha256 }],
    signed,
    { ctx, onProgress: (_i, progress) => input.onProgress?.(progress) },
  );
  if (failed.length || succeeded.length === 0) {
    throw new Error(failed[0]?.error ?? UPLOAD_FAILED);
  }
  const asset = succeeded[0];
  input.onProgress?.({ phase: "finishing", loaded: input.file.size, total: input.file.size, note: "Checking the file…" });
  const completeRes = await fetch(`/api/assets/${input.assetId}/versions`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      ...registerFields(asset),
      uploaded_by: input.uploadedBy ?? undefined,
      ...(input.uploadLinkToken ? { upload_link_token: input.uploadLinkToken } : {}),
    }),
  });
  const complete = (await completeRes.json()) as { error?: string };
  if (!completeRes.ok) throw new Error(complete.error ?? "Could not record version.");
  input.onProgress?.({ phase: "done", loaded: input.file.size, total: input.file.size });
}
