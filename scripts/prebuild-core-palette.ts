/**
 * Full-size 8-bit palette copies (`fl_png8,f_png`) of big PNG originals, made once and kept in R2
 * where the image engine looks for them (lib/core-palette-prebuild.ts). For the 16000 × 9000
 * Branding logos: with the copy stored, Branding's recolour and the media route read a few
 * hundred KB instead of drawing a 144 MP picture. Dry run by default.
 *
 *   npm run prebuild:core-palette                          # dry run: every big Branding kit PNG in R2
 *   npm run prebuild:core-palette -- --apply
 *   npm run prebuild:core-palette -- --apply --asset <id>  # one file (repeat --asset for more)
 *   npm run prebuild:core-palette -- --apply --r2-key <key> # no database: an R2 original's key
 *                                                          # (PNG; repeat for more)
 *
 * Idempotent: copies already there are left alone; nothing is deleted and originals are only read.
 * Run it again after a deploy that bumps ENGINE_VERSION (the key includes it), and after a
 * Branding import (the folder import does not warm new files). Needs DATABASE_URL
 * and the R2 settings (`--r2-key` needs only R2). Prints asset ids, sizes, and outcomes only, never
 * keys.
 */
import { loadEnvConfig } from "@next/env";

const USAGE = `Usage: npm run prebuild:core-palette -- [--apply] [--asset <asset id>]... [--r2-key <key>]...

Makes and stores the full-size 8-bit palette copy of every live Branding kit PNG original in R2 over
40 MP (or
of the files given with --asset, or of the PNG originals at the R2 keys given with --r2-key, which
needs no database). Without --apply it only lists what it would make.`;

function args(name: string): string[] {
  const out: string[] = [];
  process.argv.forEach((value, index) => {
    if (value === name && process.argv[index + 1]) out.push(process.argv[index + 1]);
  });
  return out;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function main() {
  if (process.argv.includes("--help") || process.argv.includes("-h")) {
    console.log(USAGE);
    return;
  }
  const apply = process.argv.includes("--apply");
  const assets = args("--asset");
  if (assets.some((id) => !UUID.test(id))) {
    console.error(`--asset needs an asset id.\n\n${USAGE}`);
    process.exitCode = 1;
    return;
  }
  const keys = args("--r2-key");
  loadEnvConfig(process.cwd());
  const { db } = await import("../lib/db");
  const { prebuildCorePalette } = await import("../lib/core-palette-prebuild");
  const { WARM_PALETTE_MIN_PIXELS } = await import("../lib/media-warm-rules");
  const { runImageJob } = await import("../lib/image-engine");
  const { DERIVED_SOURCE_MAX_BYTES } = await import("../lib/image-ops");
  const { derivedExists, putDerivedObject, readObjectBytes } = await import("../lib/r2");
  const { isR2Key } = await import("../lib/r2-plan");
  const { writeWhileLive } = await import("../lib/live-write");
  try {
    const ports = {
      exists: derivedExists,
      readOriginal: (key: string) => readObjectBytes(key, DERIVED_SOURCE_MAX_BYTES),
      render: (bytes: Buffer, mime: string, job: Parameters<typeof runImageJob>[2]) => runImageJob(bytes, mime, job),
      // A file deleted while its copy is made gets none (the delete guard, lib/live-write.ts).
      put: (key: string, bytes: Buffer, contentType: string, target: { assetId?: string }) =>
        target.assetId ? writeWhileLive([target.assetId], () => putDerivedObject(key, bytes, contentType)) : putDerivedObject(key, bytes, contentType),
    };
    if (keys.length > 0) {
      if (keys.some((key) => !isR2Key(key))) {
        console.error(`--r2-key needs an originals/ key.\n\n${USAGE}`);
        process.exitCode = 1;
        return;
      }
      // Labelled by position: nothing from the key is printed.
      const targets = keys.map((key, index) => ({ label: `key ${index + 1}`, r2Key: key, mime: "image/png" }));
      report(await prebuildCorePalette(targets, ports, { apply }), apply);
      return;
    }
    // Every live version kept in R2 (not only current ones: older versions are still served).
    // Sizes are often missing on big files, so those are read and measured too.
    const { rows } = await db().query<{ asset_id: string; version: number | null; path: string; mime_type: string }>(
      `select a.id::text as asset_id, v.version_number as version, v.original_storage_path as path, v.mime_type
         from asset_library.asset_versions v
         join asset_library.assets a on a.id = v.asset_id
        where (to_jsonb(a)->>'purged_at') is null
          and v.original_storage = 'r2'
          and v.original_storage_path is not null
          and lower(v.mime_type) = 'image/png'
          -- Only Branding kit files: Branding's recolour is the only reader of this copy.
          and exists (select 1 from asset_library.core_kit_variants k where k.asset_id = a.id)
          and ($1::uuid[] is null or a.id = any($1::uuid[]))
          and ($1::uuid[] is not null
               or coalesce(v.original_width, v.width) is null
               or coalesce(v.original_height, v.height) is null
               or coalesce(v.original_width, v.width)::bigint * coalesce(v.original_height, v.height)::bigint > $2)
        order by a.id, v.version_number`,
      [assets.length > 0 ? assets : null, WARM_PALETTE_MIN_PIXELS],
    );
    const targets = rows
      .filter((row) => isR2Key(row.path))
      .map((row) => ({ label: `${row.asset_id} v${row.version ?? "?"}`, r2Key: row.path, mime: row.mime_type, assetId: row.asset_id }));
    console.log(`${targets.length} PNG version(s) to look at${apply ? "" : " (dry run)"}.`);
    report(await prebuildCorePalette(targets, ports, { apply }), apply);
  } finally {
    if (process.env.DATABASE_URL) await db().end().catch(() => undefined);
  }
}

function report(results: { label: string; outcome: string; width?: number; height?: number; bytes?: number; ms?: number; reason?: string }[], apply: boolean) {
  for (const result of results) {
    const size = result.width ? ` ${result.width}×${result.height}` : "";
    const extra = result.bytes ? ` ${Math.round(result.bytes / 1024)} KB in ${result.ms} ms` : result.reason ? ` (${result.reason})` : "";
    console.log(`${result.label}: ${result.outcome}${size}${extra}`);
  }
  const count = (outcome: string) => results.filter((result) => result.outcome === outcome).length;
  console.log(
    `${apply ? "" : "dry run: "}made ${count("made")}, already there ${count("exists")}, would make ${count("would_make")}, small ${count("skipped_small")}, not PNG ${count("skipped_not_png")}, failed ${count("failed")}`,
  );
  if (count("failed") > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error("[prebuild-core-palette]", error instanceof Error ? error.name : "failed");
  process.exitCode = 1;
});
