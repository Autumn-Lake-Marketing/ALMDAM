/**
 * Which picture sizes the in-house image engine makes right after an upload (Nov 12, 2026 speed
 * list, item 13), so the first person to open the Library or the file page gets a stored picture
 * instead of waiting for it to be drawn: the grid tile and the file-page preview. Pure.
 */
import { CLOUDINARY_DETAIL, CLOUDINARY_GRID, cloudinaryTransform, derivativeUrl } from "./cloudinary";

export const WARM_TRANSFORMS = [CLOUDINARY_GRID, CLOUDINARY_DETAIL] as const;

/** At most this many files are warmed per upload request (the rest are made on first view). */
export const WARM_MAX_FILES = 20;

/**
 * The delivery URLs to make for one stored version (clean pictures, the ones staff pages show):
 * the same `derivativeUrl` the pages build (lib/media.ts), so the cache key matches exactly.
 * Videos: nothing to warm here; their pictures are made from the poster frame on first view
 * (lib/video-media-server.ts), and the preview and poster come from the video worker.
 */
export function warmUrlsFor(input: {
  cloudinaryUrl: string;
  mime: string;
  filename?: string | null;
  width?: number | null;
  height?: number | null;
  /** The file is in a Branding kit (the only place the full-size 8-bit copy is read). */
  brandingKit?: boolean;
}): string[] {
  if (!input.cloudinaryUrl || !input.cloudinaryUrl.includes("/upload/")) return [];
  if (input.mime.toLowerCase().startsWith("video/")) return [];
  const urls = WARM_TRANSFORMS.map((transform) => derivativeUrl(input.cloudinaryUrl, input.mime, transform, input.filename ?? undefined));
  if (input.brandingKit && input.mime.toLowerCase() === "image/png" && (input.width ?? 0) * (input.height ?? 0) > WARM_PALETTE_MIN_PIXELS) {
    urls.push(cloudinaryTransform(input.cloudinaryUrl, CORE_PALETTE_TRANSFORM));
  }
  return urls;
}

/**
 * The full-size 8-bit palette copy Branding recolours a mono PNG from (lib/core-generate.ts
 * recoloredMonoPng), the same chain so the cache key matches.
 */
export const CORE_PALETTE_TRANSFORM = "fl_png8,f_png";

/**
 * Branding kit PNGs over this many pixels also get {@link CORE_PALETTE_TRANSFORM} made at upload
 * (Nov 16, 2026): the 16000 × 9000 Branding logos. Library PNGs never need it. The engine writes it a row at a time (a few seconds,
 * about 300 MB), and then Branding's first recolour and every later one read the stored copy.
 * The same threshold as the engine's streamed full-size jobs (lib/image-engine.ts STREAM_MIN_PIXELS).
 */
export const WARM_PALETTE_MIN_PIXELS = 40_000_000;

// ---------------------------------------------------------------------------
// The bulk warm-up (Cloudinary removal, part B): every size of every live file, ahead of time.
// ---------------------------------------------------------------------------

/** Lanes a run uses by default, and at most. Each lane works on one file at a time. */
export const WARM_LANES_DEFAULT = 2;
export const WARM_LANES_MAX = 4;
/** A lane's hold on one file; a lane that died lets another take it after this. */
export const WARM_LEASE_MS = 6 * 60 * 1000;
/** Passes a file may take (a pass that runs out of time continues next pass) before it is given up. */
export const WARM_ITEM_ATTEMPTS = 6;
/** A lane run (POST /api/admin/media-warm/run) stops claiming after this, and between sizes after the hard stop. */
export const WARM_LANE_CLAIM_MS = 200_000;
export const WARM_LANE_HARD_STOP_MS = 240_000;
/** It starts its next run by this time (Hobby functions end at 300 s). */
export const WARM_LANE_HANDOFF_BY_MS = 285_000;
/** An AI tool call or a Settings press answers in under a minute: it warms inline for this long. */
export const WARM_CALL_CLAIM_MS = 25_000;
export const WARM_CALL_HARD_STOP_MS = 35_000;

export type WarmStatus = {
  run_id: string;
  status: "running" | "done" | "stopped";
  engine_version: number;
  current_engine_version: number;
  lanes: number;
  lanes_working: number;
  started_at: string;
  finished_at: string | null;
  files: { total: number; done: number };
  kits: { total: number; done: number };
  /** Sizes made now, sizes already in R2, and sizes the engine could not make. */
  objects: { written: number; already_there: number; failed: number };
  /** Files with nothing to warm, by reason (deleted, not_drawable: videos, PSD, HEIC, ...; not_in_r2). */
  skipped: Record<string, number>;
  gave_up: number;
  problems: { kind: string; id: string; reason: string | null; failed_sizes: number }[];
  eta_minutes: number | null;
};

/** Minutes left at the pace so far; null when nothing is finished yet or the run is over. */
export function warmEta(input: { total: number; finished: number; elapsedMs: number; status: string }): number | null {
  if (input.status !== "running") return null;
  if (input.finished >= input.total) return 0;
  if (input.finished <= 0) return null;
  const perItem = input.elapsedMs / input.finished;
  return Math.ceil(((input.total - input.finished) * perItem) / 60_000);
}

/** A lane may run only while the run has fewer live lanes than it asked for (a late duplicate stops). */
export function laneIsSurplus(input: { lanes: number; liveOtherLanes: number }): boolean {
  return input.liveOtherLanes >= input.lanes;
}

// ---------------------------------------------------------------------------
// What a start lists (Vercel savings, Nov 22, 2026): only what changed, unless asked for everything.
// ---------------------------------------------------------------------------

/**
 * `full`: every live file and Branding kit (the first run for an ENGINE_VERSION, or an admin's
 * explicit full re-warm). `changes`: only files and kits that changed since the last finished run
 * for this ENGINE_VERSION started (new uploads, new versions, edits, new share links and embeds,
 * kit edits, and items the last run could not finish).
 */
export type WarmScope = "full" | "changes";

/**
 * How far before the last finished run's start the change window opens. A change committed just
 * after that run listed its items can carry an earlier timestamp (it was written inside a
 * transaction that began before the listing); the overlap catches it. Listing a file twice costs
 * only a check that its sizes are there.
 */
export const WARM_CHANGE_OVERLAP_MS = 60 * 60 * 1000;

/**
 * Item reasons from the last finished run that are tried again by the next changes run: the file
 * gave up, the engine failed on it, or its original was not in R2 yet (a later copy to R2 does not
 * change the file's own timestamps).
 */
export const WARM_RETRY_REASONS = ["gave_up", "engine_error", "not_in_r2"] as const;

/**
 * Download-size edits leave no timestamp on the size itself (`download_presets` has only
 * `created_at`), so a changes run reads them from Activity: any of these after the window opens
 * means every file's download sizes may be new, and every file is listed. Reordering changes no
 * picture and is not here.
 */
export const WARM_RECIPE_AUDIT_ACTIONS = ["preset.create", "preset.edit", "preset.deactivate"] as const;

/**
 * Pure: what a start lists. Full when asked, or when no run for this ENGINE_VERSION has finished
 * (a new engine version changes every key, so everything is new). Otherwise changes since the
 * last finished run's start, less the overlap.
 */
export function warmStartPlan(input: { full: boolean; lastDoneStartedAt: string | null }): { scope: WarmScope; since: string | null } {
  if (input.full) return { scope: "full", since: null };
  const started = input.lastDoneStartedAt ? Date.parse(input.lastDoneStartedAt) : Number.NaN;
  if (!Number.isFinite(started)) return { scope: "full", since: null };
  return { scope: "changes", since: new Date(started - WARM_CHANGE_OVERLAP_MS).toISOString() };
}

/** Pure: reads a request's `full` flag. Only a real `true` asks for everything. */
export function parseWarmFull(value: unknown): boolean {
  return value === true;
}
