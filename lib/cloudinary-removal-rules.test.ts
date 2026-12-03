/**
 * Cloudinary removal (Nov 17, 2026), PR A: pure rules and source checks. No live code path may
 * call Cloudinary; the retired switches are read-only; files the engine cannot draw get a
 * file-type card; the Settings health row describes the engine, not Cloudinary.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileTypeCard } from "./file-type-card";
import { describeMediaHealth } from "./media-health-rules";
import { SETTINGS } from "./settings-registry";

const ROOT = path.join(__dirname, "..");

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (name === "node_modules" || name.startsWith(".")) continue;
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|tsx|mts|mjs)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(full);
  }
  return out;
}

function liveFiles(): string[] {
  return [...walk(path.join(ROOT, "app")), ...walk(path.join(ROOT, "lib")), ...walk(path.join(ROOT, "scripts"))].map((f) => path.relative(ROOT, f));
}

test("no module imports the Cloudinary SDK, posts to Cloudinary's API, or signs a Cloudinary URL", () => {
  // No exemptions since the migration tools were deleted (Nov 22, 2026): every app, lib, and
  // script module is checked.
  const files = liveFiles();
  const offenders: string[] = [];
  for (const file of files) {
    const text = readFileSync(path.join(ROOT, file), "utf8");
    if (/from "cloudinary"|require\("cloudinary"\)|import\("cloudinary"\)/.test(text)) offenders.push(`${file}: imports the SDK`);
    if (/api\.cloudinary\.com/.test(text)) offenders.push(`${file}: calls api.cloudinary.com`);
    if (/signCloudinaryUrl|signDeliveryUrl|deliverySignature/.test(text)) offenders.push(`${file}: signs a Cloudinary URL`);
    if (/process\.env(?:\.|\[\s*["'`])CLOUDINARY_API_(?:KEY|SECRET)/.test(text)) offenders.push(`${file}: reads a Cloudinary credential`);
  }
  assert.deepEqual(offenders, []);
  // The startup Admin API call, destroy, named transforms, the signing probe, the signer, and the
  // migration tools (originals copy, media parity) are gone.
  for (const gone of [
    "lib/cloudinary-named.ts",
    "lib/cloudinary-destroy.ts",
    "lib/cloudinary-signing-status.ts",
    "lib/uploaded-file.ts",
    "lib/cloudinary-sign.ts",
    "lib/cloudinary-signer.ts",
    "lib/cloudinary-originals-backfill.ts",
    "lib/cloudinary-originals-backfill-rules.ts",
    "lib/cloudinary-originals-backfill-run.ts",
    "lib/cloudinary-originals-copy-db.ts",
    "lib/cloudinary-originals-copy-job.ts",
    "lib/cloudinary-originals-copy-rules.ts",
    "lib/media-parity.ts",
    "lib/media-parity-batch.ts",
    "lib/media-parity-batch-rules.ts",
    "lib/media-parity-checks.ts",
    "lib/media-parity-handoff.ts",
    "lib/media-parity-lane.ts",
    "lib/media-parity-rules.ts",
    "lib/media-parity-run.ts",
    "app/api/admin/media-parity/run/route.ts",
    "scripts/backfill-cloudinary-originals.ts",
    "scripts/check-media-parity.ts",
    "scripts/check-cloudinary-signing.ts",
  ]) {
    assert.equal(files.includes(gone), false, gone);
  }
  // The SDK is not a dependency any more, and no npm script runs a deleted tool.
  const pkg = JSON.parse(readFileSync(path.join(ROOT, "package.json"), "utf8")) as { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; scripts: Record<string, string> };
  assert.equal(pkg.dependencies?.cloudinary, undefined);
  assert.equal(pkg.devDependencies?.cloudinary, undefined);
  for (const name of ["check:signing", "backfill:cloudinary-originals", "check:media-parity"]) assert.equal(pkg.scripts[name], undefined, name);
  assert.doesNotMatch(readFileSync(path.join(ROOT, "app/layout.tsx"), "utf8"), /ensureNamedTransforms/);
});

test("the share page offers Original only for files the engine cannot size; the lightbox shows a file card", () => {
  const share = readFileSync(path.join(ROOT, "app/s/[token]/page.tsx"), "utf8");
  assert.match(share, /media\.originalOnly\(asset\) \? presets\.filter\(\(preset\) => preset\.format === "original"\)/);
  const preview = readFileSync(path.join(ROOT, "app/components/AssetPreview.tsx"), "utf8");
  assert.match(preview, /if \(fullSrc\) preload\(fullSrc/);
  assert.match(preview, /const fullReady = Boolean\(fullSrc\) && loadedFull === fullSrc;/);
  assert.match(preview, /fullSrc \? decodeSrc\(fullSrc/);
  assert.match(preview, /<FileTypeTile name=\{filename\} \/>/);
  assert.match(preview, /<FileTypeTile name=\{filename \|\| alt\} \/>/);
});

test("the media route and server reads have no Cloudinary fallback", () => {
  const route = readFileSync(path.join(ROOT, "app/api/media/[token]/route.ts"), "utf8");
  assert.doesNotMatch(route, /signCloudinaryUrl|cloudinaryFallback/);
  const fetchMedia = readFileSync(path.join(ROOT, "lib/media-fetch.ts"), "utf8");
  assert.doesNotMatch(fetchMedia, /signCloudinaryUrl/);
});

test("the retired switches are read-only and say so; the health row is about the engine", () => {
  for (const id of ["r2_originals", "r2_image_engine_enabled"]) {
    const entry = SETTINGS.find((row) => row.id === id);
    assert.ok(entry, id);
    assert.equal(entry.readOnly, true, id);
    assert.match(entry.description, /Always on since Cloudinary was retired/);
  }
  const health = SETTINGS.find((row) => row.id === "image-links-status");
  assert.ok(health);
  assert.deepEqual(health.legacyAnchors, ["cloudinary-signing-status"]);
  assert.equal(describeMediaHealth({ r2Configured: true, r2Reachable: true, signingKey: true }).headline, "Working");
  assert.match(describeMediaHealth({ r2Configured: false, r2Reachable: false, signingKey: true }).headline, /R2 is not set up/);
  assert.match(describeMediaHealth({ r2Configured: true, r2Reachable: false, signingKey: true }).headline, /did not answer/);
  assert.match(describeMediaHealth({ r2Configured: true, r2Reachable: true, signingKey: false }).headline, /cannot be signed/);
});

test("file-type cards name the type for files the engine cannot draw", () => {
  assert.deepEqual(fileTypeCard("Layers.psd"), { ext: "PSD", kind: "image", label: "Photoshop file" });
  assert.deepEqual(fileTypeCard("IMG_0001.HEIC"), { ext: "HEIC", kind: "image", label: "HEIC photo" });
  assert.deepEqual(fileTypeCard("scan.bmp"), { ext: "BMP", kind: "image", label: "Bitmap image" });
  assert.deepEqual(fileTypeCard("kit.zip"), { ext: "ZIP", kind: "archive", label: "ZIP archive" });
  assert.deepEqual(fileTypeCard("tour.mov"), { ext: "MOV", kind: "video", label: "Video" });
  assert.deepEqual(fileTypeCard("notes"), { ext: "", kind: "document", label: "File" });
});

test("the migration tools are gone: no tool rule, tool, or public route is left for them", async () => {
  const { ALL_TOOL_NAMES } = await import("./mcp-tool-rules");
  for (const name of ["copy_originals_to_r2", "check_media_parity"]) {
    assert.equal((ALL_TOOL_NAMES as readonly string[]).includes(name), false, name);
    for (const file of liveFiles()) {
      assert.doesNotMatch(readFileSync(path.join(ROOT, file), "utf8"), new RegExp(`\\b${name}\\b`), `${file} names ${name}`);
    }
  }
  const { isPublicPath } = await import("./auth-rules");
  assert.equal(isPublicPath("/api/admin/media-parity/run"), false);
});
