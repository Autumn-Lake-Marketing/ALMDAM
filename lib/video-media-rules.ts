/**
 * Videos on R2 with no Cloudinary (Cloudinary removal, part C, Nov 18, 2026). Pure, and safe in
 * the browser (no Node modules): the transform keys a video's links carry, which original types
 * a browser may play, the worker's limits, and the poster a browser takes at upload.
 *
 * A video keeps the same Cloudinary-shaped delivery URL as every other file
 * (`…/video/upload/<chain>/<public id>.<ext>`). Nothing sends it to Cloudinary: it is the key
 * lib/media-delivery.ts signs into an `/api/media` link, and the route reads it back:
 * - no transform and a video extension: the stored original (played from R2 with Range, or saved
 *   as Original with `fl_attachment`);
 * - {@link VIDEO_PREVIEW_CHAIN}: the 720p H.264/AAC MP4 (faststart) the video worker made;
 * - any picture output (`.jpg`, `f_jpg`, the grid and detail sizes, the protected mark): that size
 *   of the poster frame, made by the image engine from the poster in R2. `so_` (start offset)
 *   tokens are dropped: there is one poster per version.
 */

/** The 720p streaming preview (the worker's output). Opaque: only this app reads it. */
export const VIDEO_PREVIEW_CHAIN = "vc_h264,ac_aac,sp_almdam_720";

/** Longest side and shorter side of the preview box: 1280 × 720 landscape, 720 × 1280 portrait. */
export const VIDEO_PREVIEW_LONG_EDGE = 1280;
export const VIDEO_PREVIEW_SHORT_EDGE = 720;

/** Largest preview the app accepts from the worker (a 720p preview of a 10-hour video is ~11 GB). */
export const VIDEO_PREVIEW_MAX_BYTES = 25 * 1024 * 1024 * 1024;
/** Largest poster frame the app accepts from the worker. */
export const VIDEO_POSTER_MAX_BYTES = 12 * 1024 * 1024;
/** Largest poster frame a browser may send with an upload (base64 in the register body). */
export const BROWSER_POSTER_MAX_BYTES = 400 * 1024;
/** What the browser aims under for one poster. */
export const BROWSER_POSTER_TARGET_BYTES = 160 * 1024;
/**
 * Posters in one register request, all together (base64 is a third bigger): Vercel refuses request
 * bodies over 4.5 MB, so files past this budget register without one (the worker's poster follows).
 */
export const BROWSER_POSTER_BUDGET_BYTES = 2 * 1024 * 1024;
/** Longest side of a browser poster (the browser aims under this; the server re-encodes to it). */
export const BROWSER_POSTER_MAX_EDGE = 960;
/** Longest side of a worker poster (the image engine sizes it down for every picture). */
export const WORKER_POSTER_MAX_EDGE = 1920;

/** A preview job is tried this many times before it is marked failed. */
export const VIDEO_JOB_MAX_ATTEMPTS = 3;
/** How long a worker holds a job (GitHub Actions jobs end after 6 hours). */
export const VIDEO_JOB_LEASE_SECONDS = 6 * 60 * 60;
/** The source link the worker reads lasts as long as its lease. */
export const VIDEO_SOURCE_URL_SECONDS = VIDEO_JOB_LEASE_SECONDS;
/** Preview upload parts: 64 MB, larger when needed to stay under 10,000 parts. */
export const VIDEO_PART_SIZE = 64 * 1024 * 1024;
export const VIDEO_MAX_PARTS = 10_000;

/**
 * Play links redirect to a presigned R2 URL that lasts at most 15 minutes (never past the page's
 * own link), so a file that is restricted, expires, or is sent back stops streaming within 15
 * minutes. The player asks the page's link again when R2 refuses an expired URL (AssetPreview),
 * and the media route re-checks the file then.
 */
/** Used only for a link with no expiry of its own. */
export const VIDEO_PLAY_MIN_SECONDS = 60;
export const VIDEO_PLAY_MAX_SECONDS = 15 * 60;

const PICTURE_EXTENSIONS = new Set(["jpg", "jpeg", "png", "webp", "avif", "gif"]);

function mimeBase(mime: string | null | undefined): string {
  return (mime ?? "").toLowerCase().split(";")[0]?.trim() ?? "";
}

export function isVideoMime(mime: string | null | undefined): boolean {
  return mimeBase(mime).startsWith("video/");
}

/**
 * Original types a browser can usually play as they are (MP4/M4V/QuickTime with H.264 or HEVC,
 * WebM, Ogg). Others (AVI, WMV, MKV, MPEG-2, ProRes in some browsers) wait for the preview; the
 * player falls back to the file-type card when a browser refuses a file anyway.
 */
const BROWSER_VIDEO_MIMES = new Set(["video/mp4", "video/x-m4v", "video/m4v", "video/webm", "video/ogg", "video/quicktime"]);

export function browserMayPlayVideo(mime: string | null | undefined): boolean {
  return BROWSER_VIDEO_MIMES.has(mimeBase(mime));
}

/** Delivery extension for a video file: the filename's, else one for its type. */
export function videoExtension(filename: string | null | undefined, mime: string | null | undefined): string {
  const fromName = /\.([a-z0-9]{2,5})$/i.exec((filename ?? "").trim())?.[1]?.toLowerCase();
  if (fromName && !PICTURE_EXTENSIONS.has(fromName)) return fromName;
  const base = mimeBase(mime);
  if (base === "video/webm") return "webm";
  if (base === "video/quicktime") return "mov";
  if (base === "video/ogg") return "ogv";
  if (base === "video/x-msvideo") return "avi";
  return "mp4";
}

/** The preview's URL for a video delivery URL (`…/video/upload/<preview chain>/<id>.mp4`). "" otherwise. */
export function videoPreviewUrl(url: string): string {
  if (!/\/video\/upload\//.test(url)) return "";
  const withChain = url.replace(/\/upload\/(?:s--[A-Za-z0-9_-]{8,32}--\/)?/, `/upload/${VIDEO_PREVIEW_CHAIN}/`);
  return /\.[a-z0-9]{2,5}$/i.test(withChain) ? withChain.replace(/\.[a-z0-9]{2,5}$/i, ".mp4") : `${withChain}.mp4`;
}

export type VideoDelivery =
  | { kind: "original" }
  | { kind: "preview" }
  /** A picture of the poster frame: `chain` is the image chain to run on the poster. */
  | { kind: "still"; chain: string };

function isPictureFormatToken(token: string): boolean {
  return /^f_(?:auto|jpg|jpeg|png|webp|avif|gif)$/.test(token);
}

function isStartOffset(token: string): boolean {
  return /^so_(?:auto|\d{1,6}(?:\.\d{1,3})?|\d{1,3}p)$/.test(token);
}

function isAttachmentOrSrgb(part: string): boolean {
  return part.startsWith("fl_attachment:") || part === "cs_srgb";
}

/**
 * What a video delivery URL asks for, from its chain and extension (lib/image-ops.ts
 * parseDeliveryParts). Null for anything else (the route answers "unavailable").
 */
export function classifyVideoDelivery(chain: string, extension: string | null): VideoDelivery | null {
  const parts = chain.split("/").filter(Boolean);
  const ext = (extension ?? "").toLowerCase();
  if (parts.length === 1 && parts[0] === VIDEO_PREVIEW_CHAIN) return ext === "mp4" ? { kind: "preview" } : null;
  if (parts.some((part) => part === VIDEO_PREVIEW_CHAIN)) return null;
  // Drop start offsets: one poster per version.
  const stripped = parts
    .map((part) =>
      part.startsWith("l_") || part.startsWith("fl_attachment:")
        ? part
        : part
            .split(",")
            .filter((token) => !isStartOffset(token))
            .join(","),
    )
    .filter(Boolean);
  const picture =
    PICTURE_EXTENSIONS.has(ext) ||
    stripped.some((part) => !part.startsWith("l_") && part.split(",").some(isPictureFormatToken)) ||
    stripped.some((part) => part.startsWith("t_almdam_"));
  if (picture) {
    // The poster itself (`<id>.jpg` with no size) is drawn in the URL's own format.
    const imageChain = stripped.length === 0 || stripped.every(isAttachmentOrSrgb) ? [`f_${ext === "jpeg" ? "jpg" : ext || "jpg"}`, ...stripped] : stripped;
    return { kind: "still", chain: imageChain.join("/") };
  }
  if (stripped.every(isAttachmentOrSrgb)) return { kind: "original" };
  return null;
}

/** Presigned play URL lifetime: at most 15 minutes, and never past the page's own link (at least 1 s). */
export function videoPlaySeconds(linkExpiresAt: number | null, nowSeconds: number): number {
  if (linkExpiresAt == null) return VIDEO_PLAY_MIN_SECONDS;
  const left = Math.floor(linkExpiresAt - nowSeconds);
  return Math.min(VIDEO_PLAY_MAX_SECONDS, Math.max(1, left));
}

/** Part size for a worker upload of `bytes`: 64 MB, larger when needed to stay under 10,000 parts. */
export function videoPartSize(bytes: number): number {
  const needed = Math.ceil(bytes / VIDEO_MAX_PARTS);
  const mb = 1024 * 1024;
  return Math.max(VIDEO_PART_SIZE, Math.ceil(needed / mb) * mb);
}

export function videoPartCount(bytes: number): number {
  return Math.max(1, Math.ceil(bytes / videoPartSize(bytes)));
}

export type VideoJobStatus = "queued" | "running" | "ready" | "failed" | "skipped";

/** After a failed attempt: back to the queue, or failed for good. */
export function afterFailedAttempt(input: { attempts: number; permanent: boolean }): "queued" | "failed" {
  if (input.permanent) return "failed";
  return input.attempts >= VIDEO_JOB_MAX_ATTEMPTS ? "failed" : "queued";
}

/** Short failure codes the worker may report (never error text). */
export const VIDEO_FAILURE_CODES = [
  "source_unreadable",
  "no_video_stream",
  "transcode_failed",
  "poster_failed",
  "upload_failed",
  "too_big",
  "timeout",
] as const;
export type VideoFailureCode = (typeof VIDEO_FAILURE_CODES)[number];

export function parseFailureCode(value: unknown): VideoFailureCode {
  return (VIDEO_FAILURE_CODES as readonly string[]).includes(value as string) ? (value as VideoFailureCode) : "transcode_failed";
}

/** Where the browser takes the poster frame: one second in, or a tenth of a short clip. */
export function posterTime(durationSeconds: number): number {
  if (!Number.isFinite(durationSeconds) || durationSeconds <= 0) return 0;
  return Math.min(1, durationSeconds / 10);
}

/** Size of a poster that fits inside `maxEdge` (never enlarged). */
export function fitPoster(width: number, height: number, maxEdge: number = BROWSER_POSTER_MAX_EDGE): { width: number; height: number } {
  if (!(width > 0) || !(height > 0)) return { width: 0, height: 0 };
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}

/** Settings → Integrations → Video previews, in plain words. */
export function describeVideoPreviews(input: {
  migrated: boolean;
  queued: number;
  running: number;
  ready: number;
  failed: number;
  workerSecretSet: boolean;
  dispatchSet: boolean;
}): { state: string; detail: string } {
  if (!input.migrated) {
    return {
      state: "Waiting for a database update",
      detail: "Apply 20261119120000_video_previews.sql. Until then videos play their original from R2 when the browser can, with no poster.",
    };
  }
  const counts = `${input.ready} ready, ${input.queued} waiting, ${input.running} being made, ${input.failed} failed.`;
  if (!input.workerSecretSet) {
    return {
      state: "Worker not set up",
      detail: `Videos play their original from R2 when the browser can, with the poster the browser took at upload. To make 720p previews, set VIDEO_WORKER_SECRET in Vercel and as a GitHub Actions secret. ${counts}`,
    };
  }
  return {
    state: input.dispatchSet ? "Worker set up (starts on each upload)" : "Worker set up (runs once a day, or Run workflow in GitHub)",
    detail: counts,
  };
}

/** Keeps posters (data URLs) in order until their total passes {@link BROWSER_POSTER_BUDGET_BYTES}; the rest are dropped. */
export function withinPosterBudget<T extends { video_poster?: string }>(assets: readonly T[]): T[] {
  let used = 0;
  return assets.map((asset) => {
    if (!asset.video_poster) return asset;
    used += asset.video_poster.length;
    if (used <= BROWSER_POSTER_BUDGET_BYTES) return asset;
    const rest = { ...asset };
    delete rest.video_poster;
    return rest;
  });
}
