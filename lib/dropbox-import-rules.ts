/**
 * Dropbox import in the background (Nov 9, 2026): pure rules shared by the Upload page, the
 * import route, and the job runs. No secrets, no I/O, safe in the browser.
 *
 * Every picked file becomes one row in `dropbox_r2_jobs`: `direct` (downloaded once, then stored
 * like any upload) or `r2` (big files, copied part by part into R2). A few runs ("lanes") work
 * through the rows at a time, so a big selection never starts one function per file.
 */

import { reviewGroupHref } from "./review-groups";

/** Above this many files the Upload page asks first: the import works, it just takes a while. */
export const DROPBOX_SOFT_LIMIT = 200;

/** Runs started for one import. Each run takes the next waiting file when it finishes one. */
export const DROPBOX_IMPORT_LANES = 4;

/** At most this many files are copied at once across everyone's imports (Dropbox and R2 limits). */
export const DROPBOX_MAX_ACTIVE_JOBS = 6;

/** A lane stops taking new small files when less than this is left of its time slice. */
export const DIRECT_JOB_RESERVE_MS = 70_000;

/** A small file's lease. Longer than one download (90 s) plus storing it. */
export const DIRECT_JOB_LEASE_MS = 180_000;

/** Metadata lookups (sizes, Dropbox content hashes, temporary links) run this many at a time. */
export const DROPBOX_METADATA_CONCURRENCY = 8;

/** Small files imported inside the request (before the migration, or without CRON_SECRET). */
export const DROPBOX_INLINE_CONCURRENCY = 3;

export type DropboxJobKind = "r2" | "direct";
export type DropboxJobState = "queued" | "running" | "done" | "failed" | "cancelled" | "skipped";

/** The Upload page's warning for a big selection (null when it is small enough to just start). */
export function largeSelectionWarning(count: number): string | null {
  if (count <= DROPBOX_SOFT_LIMIT) return null;
  return `You picked ${count.toLocaleString("en-US")} files. Imports of more than ${DROPBOX_SOFT_LIMIT} files work, but take a while: the files copy a few at a time in the background, and you can leave this page.`;
}

/** The hard cap message (requests above `max` are refused before any Dropbox work). */
export function tooManyFilesMessage(max: number): string {
  return `Pick at most ${max.toLocaleString("en-US")} files at a time. Import the rest in a second batch.`;
}

/**
 * What to do with a picked file that looks like one already in ALMDAM:
 * - `skip`: the same bytes are already there (known from an earlier Dropbox import): skipped quietly.
 * - `recheck`: same name and size: imported in the background, and skipped there if the bytes match.
 * - `ask`: same name, different size (maybe an edited copy): the person picks upload, skip, or version.
 * - `new`: nothing like it.
 */
export function duplicateDecision(
  file: { bytes: number | null },
  match: { kind: "hash" | "filename"; file_size_bytes: number | null } | null | undefined,
): "skip" | "recheck" | "ask" | "new" {
  if (!match) return "new";
  if (match.kind === "hash") return "skip";
  if (file.bytes != null && match.file_size_bytes != null && Number(match.file_size_bytes) === file.bytes) return "recheck";
  return "ask";
}

/** How many more lanes to start so `DROPBOX_IMPORT_LANES` work on the waiting files (never past the global cap). */
export function lanesToStart(input: { due: number; active: number; want?: number }): number {
  const want = input.want ?? DROPBOX_IMPORT_LANES;
  const room = Math.max(0, DROPBOX_MAX_ACTIVE_JOBS - input.active);
  return Math.max(0, Math.min(want, input.due, room));
}

/** The Upload page's note after a Dropbox pick was handed to the server. */
export function dropboxImportNotice(input: {
  jobs: number;
  alreadyThere: number;
  failed: readonly { name: string; error: string }[];
  /** False before the background import is set up: only big files copy in the background. */
  background?: boolean;
}): string {
  const parts: string[] = [];
  if (input.jobs > 0) {
    const files = input.jobs === 1 ? "1 file is" : `${input.jobs.toLocaleString("en-US")} files are`;
    parts.push(
      input.background === false
        ? `${input.jobs === 1 ? "1 big file is" : `${input.jobs.toLocaleString("en-US")} big files are`} copying from Dropbox below. Any smaller files are waiting for review.`
        : `${files} importing from Dropbox in the background (progress below). You can leave this page; each file waits for review as soon as it lands.`,
    );
  }
  if (input.alreadyThere > 0) {
    parts.push(
      `${input.alreadyThere === 1 ? "1 file was" : `${input.alreadyThere.toLocaleString("en-US")} files were`} already in ALMDAM and skipped.`,
    );
  }
  if (input.failed.length > 0) {
    const first = input.failed[0];
    const more = input.failed.length > 1 ? ` (and ${input.failed.length - 1} more)` : "";
    parts.push(`Could not start "${first.name}"${more}: ${first.error}`);
  }
  return parts.join(" ") || "Nothing to import.";
}

/**
 * Where "Go to Review" goes once a Dropbox pick was handed to the server: this pick's own upload in
 * Review once one of its files has landed there, else the Review list (null without the Review queue).
 */
export function dropboxReviewHref(input: { reviewHref: string | null; batchId: string | null; landed: number }): string | null {
  if (!input.reviewHref) return null;
  if (!input.batchId || input.landed <= 0) return input.reviewHref;
  return reviewGroupHref("upload", `batch:${input.batchId}`);
}

/**
 * What the files that were just sent carry, read back on the Upload page's "sent" view, so it is
 * plain that the form's values went with them (and that changing them now would not).
 */
export function dropboxSentDetails(input: {
  facilityNames: readonly string[];
  tags: readonly string[];
  creatorNames: readonly string[];
  uploadedBy: string;
  expiresOn?: string;
  expiryAction?: "restrict" | "archive";
}): { label: string; value: string }[] {
  const list = (values: readonly string[], empty: string) => (values.length > 0 ? values.join(", ") : empty);
  const rows = [
    { label: "Facilities", value: list(input.facilityNames, "None") },
    { label: "Who made this", value: list(input.creatorNames, "You") },
    { label: "Tags", value: list(input.tags, "None") },
  ];
  if (input.uploadedBy.trim()) rows.push({ label: "Uploaded by", value: input.uploadedBy.trim() });
  if (input.expiresOn) {
    rows.push({ label: "Expires", value: `${input.expiresOn} (${input.expiryAction === "archive" ? "then archived" : "then restricted"})` });
  }
  return rows;
}

// ---------------------------------------------------------------------------
// Responses in the browser
// ---------------------------------------------------------------------------

/** Shown when the import request timed out or the server answered with an error page. */
export const IMPORT_INTERRUPTED_MESSAGE =
  "The Dropbox import stopped before ALMDAM could answer. Some files may already be in Review. Check Review (or the list below), then pick only the missing files again; files already in ALMDAM are skipped.";

/** Shown when the request never reached the server (offline, blocked). */
export const IMPORT_OFFLINE_MESSAGE =
  "ALMDAM could not be reached. Check your connection and try again. If you tried a moment ago, some files may already be in Review.";

export type ParsedResponse<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; error: string; code?: string };

/**
 * Reads a fetch answer as text first, then JSON. A plain-text error page (Vercel's "An error
 * occurred…" on a timeout) or a 5xx becomes a friendly sentence, never `Unexpected token`.
 */
export function parseImportResponse<T extends Record<string, unknown>>(
  status: number,
  text: string,
  fallbackError: string,
): ParsedResponse<T> {
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  const json = data && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>) : null;
  if (status >= 200 && status < 300 && json) return { ok: true, status, data: json as T };
  const code = typeof json?.code === "string" ? json.code : undefined;
  const serverError = typeof json?.error === "string" && json.error.trim() ? json.error.trim() : null;
  // Timeouts (504), crashes (500), and gateway pages: the work may have gone part of the way.
  if (!json || status >= 500 || status === 408) return { ok: false, status, error: IMPORT_INTERRUPTED_MESSAGE, code };
  return { ok: false, status, error: serverError ?? fallbackError, code };
}

// ---------------------------------------------------------------------------
// Progress panel
// ---------------------------------------------------------------------------

export type DropboxJobLine = {
  status: DropboxJobState;
  kind?: DropboxJobKind;
  size_bytes: number;
  bytes_done: number;
  percent: number;
  error: string | null;
};

function shortBytes(bytes: number): string {
  if (!(bytes > 0)) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value >= 10 || unit === 0 ? Math.round(value) : value.toFixed(1)} ${units[unit]}`;
}

/** One line under a file in the progress panel. */
export function dropboxJobStatusLine(job: DropboxJobLine): string {
  if (job.status === "done") return "Imported. Waiting for Review.";
  if (job.status === "skipped") return "Already in ALMDAM (same file). Skipped.";
  if (job.status === "failed") return job.error ?? "The import stopped.";
  if (job.status === "cancelled") return "Cancelled.";
  if (job.kind === "direct") {
    if (job.status === "queued") return job.error ? `Waiting · ${job.error}` : "Waiting to import…";
    return job.size_bytes > 0 && job.bytes_done >= job.size_bytes ? "Saving…" : "Downloading from Dropbox…";
  }
  if (job.status === "queued" && job.bytes_done === 0) return job.error ? `Waiting · ${job.error}` : "Waiting to copy…";
  const base = `${shortBytes(job.bytes_done)} of ${shortBytes(job.size_bytes)} (${job.percent}%)`;
  return job.error ? `${base} · ${job.error}` : base;
}

/** Bar fill for one file: real bytes for big copies, a step for small ones. */
export function dropboxJobPercent(job: DropboxJobLine): number {
  if (job.status === "done" || job.status === "skipped" || job.status === "failed") return 100;
  if (job.kind === "direct") {
    if (job.status === "queued") return 0;
    return job.size_bytes > 0 && job.bytes_done >= job.size_bytes ? 80 : 35;
  }
  return Math.max(0, Math.min(100, job.percent));
}

export type DropboxJobsSummary = {
  total: number;
  done: number;
  skipped: number;
  failed: number;
  open: number;
  /** "12 of 50 imported · 3 already in ALMDAM · 1 failed". */
  text: string;
};

export function dropboxJobsSummary(jobs: readonly { status: DropboxJobState }[]): DropboxJobsSummary {
  let done = 0;
  let skipped = 0;
  let failed = 0;
  let open = 0;
  for (const job of jobs) {
    if (job.status === "done") done += 1;
    else if (job.status === "skipped") skipped += 1;
    else if (job.status === "failed") failed += 1;
    else if (job.status === "queued" || job.status === "running") open += 1;
  }
  const total = jobs.length;
  const parts = [`${done} of ${total - skipped} imported`];
  if (skipped > 0) parts.push(`${skipped} already in ALMDAM`);
  if (failed > 0) parts.push(`${failed} failed`);
  if (open > 0) parts.push(`${open} to go`);
  return { total, done, skipped, failed, open, text: parts.join(" · ") };
}
