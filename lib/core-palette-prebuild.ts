import { PALETTE_FULL_MAX_PIXELS } from "./image-engine";
import { derivedObjectKey, ENGINE_MAX_PIXELS, parseCloudinaryChain, sourceHash, type ImageJob } from "./image-ops";
import { CORE_PALETTE_TRANSFORM, WARM_PALETTE_MIN_PIXELS } from "./media-warm-rules";
import { colourCounts, readPngHeader, readPalette, rowStreamable, TooManyColours } from "./png-stream";

/**
 * Makes the full-size 8-bit palette copy (`fl_png8,f_png`) of big PNG originals ahead of time and
 * keeps it in R2 under `derived/`, at the exact key the media route and Branding's recolour look
 * up (`derivedKeyFor`: the original's R2 key and the job, which includes ENGINE_VERSION), so a
 * real request reads a stored copy of a few hundred KB instead of drawing a 144 MP picture
 * (Nov 16, 2026). Idempotent: a copy already there is left alone. Never deletes, never touches
 * the original. Reports labels and sizes only, never keys.
 */

export type PrebuildTarget = { label: string; r2Key: string; mime: string; /** The file, when known: its delete guard applies to the write. */ assetId?: string };

export type PrebuildPorts = {
  exists(key: string): Promise<boolean>;
  readOriginal(key: string): Promise<Buffer>;
  render(bytes: Buffer, mime: string, job: ImageJob): Promise<{ bytes: Buffer; contentType: string; width: number; height: number }>;
  put(key: string, bytes: Buffer, contentType: string, target: PrebuildTarget): Promise<void>;
};

export type PrebuildOutcome =
  | "exists"
  | "made"
  | "would_make"
  | "skipped_not_png"
  | "skipped_small"
  | "failed";

export type PrebuildResult = {
  label: string;
  outcome: PrebuildOutcome;
  width?: number;
  height?: number;
  bytes?: number;
  ms?: number;
  /**
   * Why it failed: `not_a_png`, `over_engine_limit` (over ENGINE_MAX_PIXELS), `not_row_streamable`
   * or `too_many_colours` (over 100 MP the engine
   * makes this copy only for a plain few-colour PNG, so it would refuse this one),
   * `unexpected_output`, or an error name.
   */
  reason?: string;
};

/** The job Branding's recolour and the media route run for `fl_png8,f_png` on a PNG. */
export function corePaletteJob(): ImageJob {
  const job = parseCloudinaryChain(CORE_PALETTE_TRANSFORM, { mime: "image/png", extension: "png" });
  if (!job) throw new Error("The palette chain does not parse.");
  return job;
}

/** Where the copy of the original at `r2Key` is kept (the media route's own key). */
export function corePaletteKey(r2Key: string): string {
  return derivedObjectKey(sourceHash(r2Key), corePaletteJob());
}

export async function prebuildCorePalette(
  targets: readonly PrebuildTarget[],
  ports: PrebuildPorts,
  options: { apply: boolean; minPixels?: number },
): Promise<PrebuildResult[]> {
  const minPixels = options.minPixels ?? WARM_PALETTE_MIN_PIXELS;
  const job = corePaletteJob();
  const results: PrebuildResult[] = [];
  for (const target of targets) {
    if (target.mime.toLowerCase() !== "image/png") {
      results.push({ label: target.label, outcome: "skipped_not_png" });
      continue;
    }
    const key = corePaletteKey(target.r2Key);
    try {
      if (await ports.exists(key)) {
        results.push({ label: target.label, outcome: "exists" });
        continue;
      }
      const original = await ports.readOriginal(target.r2Key);
      const header = readPngHeader(original);
      if (!header) {
        results.push({ label: target.label, outcome: "failed", reason: "not_a_png" });
        continue;
      }
      const size = { width: header.width, height: header.height };
      if (header.width * header.height <= minPixels) {
        results.push({ label: target.label, outcome: "skipped_small", ...size });
        continue;
      }
      // A file the engine would refuse shows in a dry run already: over PALETTE_FULL_MAX_PIXELS
      // only the row-by-row path makes it, and only for a plain few-colour PNG.
      if (header.width * header.height > PALETTE_FULL_MAX_PIXELS) {
        let refusal: string | null =
          header.width * header.height > ENGINE_MAX_PIXELS ? "over_engine_limit" : rowStreamable(header) ? null : "not_row_streamable";
        if (!refusal) {
          try {
            await colourCounts(header);
          } catch (error) {
            if (!(error instanceof TooManyColours)) throw error;
            refusal = "too_many_colours";
          }
        }
        if (refusal) {
          results.push({ label: target.label, outcome: "failed", reason: refusal, ...size });
          continue;
        }
      }
      if (!options.apply) {
        results.push({ label: target.label, outcome: "would_make", width: header.width, height: header.height });
        continue;
      }
      const started = Date.now();
      const made = await ports.render(original, target.mime, job);
      // Never store something that is not the full-size palette copy of this original.
      if (made.width !== header.width || made.height !== header.height || !readPalette(made.bytes)) {
        results.push({ label: target.label, outcome: "failed", reason: "unexpected_output" });
        continue;
      }
      await ports.put(key, made.bytes, made.contentType, target);
      results.push({ label: target.label, outcome: "made", width: made.width, height: made.height, bytes: made.bytes.length, ms: Date.now() - started });
    } catch (error) {
      results.push({ label: target.label, outcome: "failed", reason: error instanceof Error ? error.name : "unknown" });
    }
  }
  return results;
}
