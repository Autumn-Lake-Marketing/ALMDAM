/**
 * Videos on R2 with no Cloudinary (Cloudinary removal, part C): the pure rules, the keys, what a
 * page gets for each role, and source checks (no Cloudinary video call is left; the worker and
 * its workflow hold no secret).
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { parseDeliveryParts, sourceHash } from "./image-ops";
import { mediaDeliveryFor } from "./media-delivery";
import { presentForClient } from "./media-server";
import { isDerivedKey, isVideoUploadKey } from "./r2-plan";
import { belongsToOriginal, parsePosterDataUrl, videoPosterKey, videoPreviewKey, videoStillKey } from "./video-keys";
import {
  afterFailedAttempt,
  browserMayPlayVideo,
  classifyVideoDelivery,
  fitPoster,
  parseFailureCode,
  posterTime,
  VIDEO_PREVIEW_CHAIN,
  videoExtension,
  videoPartCount,
  videoPartSize,
  videoPlaySeconds,
  videoPreviewUrl,
  withinPosterBudget,
} from "./video-media-rules";
import { protectedPreviewUrl } from "./cloudinary";

const ID = "6e481567-e440-4472-821e-7acdc477a119";
const URL_VIDEO = `https://res.cloudinary.com/democloud/video/upload/r2/${ID}.mp4`;
const KEY = `originals/${ID}/447f4729-bd82-43f1-85cb-ed9e15a7f6fa`;
const REV = "0d6f0a3e-6c8f-4a55-9d56-5a4f4f2f8e11";

function kindOf(url: string) {
  const parts = parseDeliveryParts(url);
  assert.ok(parts, url);
  return classifyVideoDelivery(parts.chain, parts.extension);
}

test("a video URL is the original, the preview, or a picture of the poster", () => {
  assert.deepEqual(kindOf(URL_VIDEO), { kind: "original" });
  assert.deepEqual(kindOf(URL_VIDEO.replace("/upload/", "/upload/fl_attachment:clip/")), { kind: "original" });
  assert.deepEqual(kindOf(videoPreviewUrl(URL_VIDEO)), { kind: "preview" });
  assert.match(videoPreviewUrl(URL_VIDEO), new RegExp(`/upload/${VIDEO_PREVIEW_CHAIN}/r2/${ID}\\.mp4$`));
  assert.equal(videoPreviewUrl(URL_VIDEO.replace("/video/", "/image/")), "", "only videos have a preview");
  assert.equal(classifyVideoDelivery(VIDEO_PREVIEW_CHAIN, "mov"), null, "the preview is always MP4");
  // The poster and its sizes: so_ is dropped; the poster itself is drawn in the URL's format.
  assert.deepEqual(kindOf(URL_VIDEO.replace(".mp4", ".jpg")), { kind: "still", chain: "f_jpg" });
  assert.deepEqual(kindOf(URL_VIDEO.replace("/upload/", "/upload/t_almdam_grid/").replace(".mp4", ".jpg")), { kind: "still", chain: "t_almdam_grid" });
  const marked = protectedPreviewUrl(URL_VIDEO, "video/mp4", { assetId: ID });
  const still = kindOf(marked);
  assert.equal(still?.kind, "still");
  assert.doesNotMatch((still as { chain: string }).chain, /so_/);
  assert.match((still as { chain: string }).chain, /^f_jpg,c_limit,w_1200,q_auto:low\/l_/);
  // Anything else is refused.
  assert.equal(classifyVideoDelivery("vc_h265,w_100", "mp4"), null);
});

test("types a browser may play as they are, extensions, play link lifetime, parts, attempts, poster sizing", () => {
  for (const mime of ["video/mp4", "video/quicktime", "video/webm", "video/x-m4v", "video/mp4; codecs=avc1"]) assert.equal(browserMayPlayVideo(mime), true, mime);
  for (const mime of ["video/x-msvideo", "video/x-ms-wmv", "video/x-matroska", "image/jpeg", ""]) assert.equal(browserMayPlayVideo(mime), false, mime);
  assert.equal(videoExtension("Clip.MOV", "video/quicktime"), "mov");
  assert.equal(videoExtension("noext", "video/webm"), "webm");
  assert.equal(videoExtension("still.jpg", "video/mp4"), "mp4", "a picture extension on a video falls back to its type");
  const now = 1_000_000;
  // At most 15 minutes, never past the page's own link: a restricted file stops streaming within 15 minutes.
  assert.equal(videoPlaySeconds(now + 9 * 3600, now), 15 * 60);
  assert.equal(videoPlaySeconds(now + 300, now), 300);
  assert.equal(videoPlaySeconds(now + 10, now), 10, "never past the page's link");
  assert.equal(videoPlaySeconds(null, now), 60);
  // Posters in one register request stay under 2 MB of data URLs (Vercel's 4.5 MB body limit).
  const many = Array.from({ length: 30 }, (_, i) => ({ id: String(i), video_poster: "x".repeat(200_000) }));
  const kept = withinPosterBudget(many);
  assert.equal(kept.length, 30, "every file still registers");
  const total = kept.reduce((sum, a) => sum + (a.video_poster?.length ?? 0), 0);
  assert.ok(total <= 2 * 1024 * 1024 && total > 0, String(total));
  assert.equal(kept[0].video_poster?.length, 200_000);
  assert.equal(kept[29].video_poster, undefined);
  assert.equal(videoPartSize(1000), 64 * 1024 * 1024);
  assert.equal(videoPartCount(1000), 1);
  const huge = 25 * 1024 ** 3;
  assert.ok(videoPartCount(huge) <= 10_000);
  assert.ok(videoPartSize(1024 ** 4) * 10_000 >= 1024 ** 4, "a terabyte still fits in 10,000 parts");
  assert.equal(afterFailedAttempt({ attempts: 1, permanent: false }), "queued");
  assert.equal(afterFailedAttempt({ attempts: 3, permanent: false }), "failed");
  assert.equal(afterFailedAttempt({ attempts: 1, permanent: true }), "failed");
  assert.equal(parseFailureCode("no_video_stream"), "no_video_stream");
  assert.equal(parseFailureCode("ffmpeg said: /secret/path"), "transcode_failed", "never free text");
  assert.equal(posterTime(30), 1);
  assert.equal(posterTime(4), 0.4);
  assert.equal(posterTime(Number.NaN), 0);
  assert.deepEqual(fitPoster(3840, 2160), { width: 960, height: 540 });
  assert.deepEqual(fitPoster(640, 480), { width: 640, height: 480 });
});

test("every video copy sits under the original's derived/ prefix; a new poster never reuses an old picture's key", () => {
  const prefix = `derived/${sourceHash(KEY)}/`;
  const preview = videoPreviewKey(KEY, REV);
  const poster = videoPosterKey(KEY, REV);
  const job = { page: null, steps: [], format: "jpg", quality: 80, palette: null, dpi: null } as unknown as Parameters<typeof videoStillKey>[2];
  const still = videoStillKey(KEY, REV, job);
  for (const key of [preview, poster, still]) {
    assert.ok(key.startsWith(prefix), key);
    assert.equal(isDerivedKey(key), true, `${key} is swept by the delete (deleteDerivedPrefix keeps only derived keys)`);
    assert.equal(belongsToOriginal(key, KEY), true);
  }
  assert.ok(preview.endsWith(".mp4"));
  assert.equal(isVideoUploadKey(preview), true);
  assert.equal(isVideoUploadKey(poster), true);
  assert.notEqual(videoStillKey(KEY, "1d6f0a3e-6c8f-4a55-9d56-5a4f4f2f8e11", job), still);
  assert.notEqual(videoPreviewKey(KEY, "1d6f0a3e-6c8f-4a55-9d56-5a4f4f2f8e11"), preview);
  assert.equal(belongsToOriginal(preview, `originals/${ID}/00000000-0000-4000-8000-000000000000`), false);
  assert.throws(() => videoPosterKey(KEY, "../x"));
});

test("browser posters: small JPEG/PNG/WebP data URLs only", () => {
  const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]);
  assert.deepEqual(parsePosterDataUrl(`data:image/jpeg;base64,${jpeg.toString("base64")}`), jpeg);
  assert.equal(parsePosterDataUrl("data:image/svg+xml;base64,PHN2Zz4="), null);
  assert.equal(parsePosterDataUrl("https://example.com/x.jpg"), null);
  assert.equal(parsePosterDataUrl(`data:image/jpeg;base64,${Buffer.alloc(500 * 1024).toString("base64")}`), null, "too big");
  assert.equal(parsePosterDataUrl(42), null);
});

test("pages: clean viewers play from R2 (preview first), marked views get only the marked poster", () => {
  const key = Buffer.alloc(32, 9);
  const row = (video: unknown) => ({
    id: ID,
    cloudinary_public_id: `r2/${ID}`,
    original_storage: "r2",
    original_storage_path: KEY,
    original_bytes: "60000000000",
    mime_type: "video/mp4",
    video,
  });
  const item = { id: ID, cloudinary_public_id: `r2/${ID}`, cloudinary_url: URL_VIDEO, mime_type: "video/mp4", filename: "clip.mp4", status: "approved" };
  const decode = (link: string) => JSON.parse(Buffer.from(link.replace(/^\/api\/media\//, "").split(".")[0], "base64url").toString()) as { u: string; r?: string };

  // Nothing made yet: the original plays; no picture.
  const bare = mediaDeliveryFor({ backend: "r2", rows: [row({})], key });
  const first = presentForClient("viewer", item, bare);
  assert.match(decode(first.media.original).u, /\/video\/upload\/r2\/.*\.mp4$/);
  assert.equal(first.media.grid, "");
  assert.equal(first.cloudinary_url, first.media.original);
  // A 60 GB original is still playable (no engine size cap for video).
  assert.equal(bare.originalOnly(item), true, "downloads: Original only");

  // Preview and poster ready: the preview plays, pictures come from the poster.
  const ready = mediaDeliveryFor({ backend: "r2", rows: [row({ [`r2/${ID}`]: { p: true, r: REV } })], key });
  const clean = presentForClient("viewer", item, ready);
  assert.match(decode(clean.media.original).u, new RegExp(`/${VIDEO_PREVIEW_CHAIN}/`));
  assert.match(decode(clean.media.grid).u, /\/video\/upload\/t_almdam_grid\/r2\/.*\.jpg$/);

  // Guests, and viewers of a restricted or expired file: the marked poster, nothing to play.
  for (const [role, state] of [
    ["guest", {}],
    ["viewer", { status: "restricted", restriction_reason: "manual" }],
    ["viewer", { expired_at: "2026-11-01T00:00:00Z" }],
    ["contributor", { status: "pending" }],
  ] as const) {
    const shown = presentForClient(role, { ...item, ...state }, ready);
    assert.equal(shown.media.original, "", `${role} ${JSON.stringify(state)}: no player source`);
    assert.match(decode(shown.media.detail).u, /\/l_/, `${role}: marked`);
    assert.doesNotMatch(shown.cloudinary_url, /sp_almdam_720|\.mp4/);
  }
  // Approvers see restricted files clean (as for pictures).
  assert.ok(presentForClient("approver", { ...item, status: "restricted", restriction_reason: "manual" }, ready).media.original);

  // Nothing looked up for this file: no link is signed.
  assert.equal(presentForClient("viewer", item, mediaDeliveryFor({ backend: "r2", rows: [], key })).media.original, "");
  // A preview whose row is not ready (a retry running) is not offered.
  const running = mediaDeliveryFor({ backend: "r2", rows: [row({ [`r2/${ID}`]: { p: false, r: REV } })], key });
  assert.match(decode(presentForClient("viewer", item, running).media.original).u, /\/video\/upload\/r2\/.*\.mp4$/);
  // A file whose original is not in R2: nothing.
  const elsewhere = mediaDeliveryFor({ backend: "r2", rows: [{ ...row({}), original_storage: null, original_storage_path: null }], key });
  assert.equal(presentForClient("viewer", item, elsewhere).media.original, "");
  // A video stored before part C (storage-only/, no URL) gets the same playback.
  const legacy = { ...item, cloudinary_public_id: `storage-only/${ID}`, cloudinary_url: "" };
  const legacyDelivery = mediaDeliveryFor({ backend: "r2", rows: [{ ...row({}), cloudinary_public_id: `storage-only/${ID}` }], key });
  assert.match(decode(presentForClient("viewer", legacy, legacyDelivery).media.original).u, /\/video\/upload\/storage-only\/.*\.mp4$/);
});

const ROOT = path.join(__dirname, "..");

function files(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    if (name === "node_modules" || name.startsWith(".")) continue;
    if (statSync(full).isDirectory()) files(full, out);
    else if (/\.(ts|tsx|mjs)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(full);
  }
  return out;
}

test("no live code calls Cloudinary for video; the retired helper is gone", () => {
  const live = [...files(path.join(ROOT, "app")), ...files(path.join(ROOT, "lib")), ...files(path.join(ROOT, "scripts"))];
  for (const file of live) {
    const text = readFileSync(file, "utf8");
    assert.doesNotMatch(text, /api\.cloudinary\.com/, `${path.relative(ROOT, file)} calls the Cloudinary API`);
    assert.doesNotMatch(text, /isPlayableOriginal/, `${path.relative(ROOT, file)} still uses isPlayableOriginal`);
    assert.doesNotMatch(text, /eager_async|eager:\s*\[/, `${path.relative(ROOT, file)} asks Cloudinary for eager video copies`);
  }
});

test("the worker script parses, holds no secret, and logs no links; the workflow reads its secret from GitHub", () => {
  const script = path.join(ROOT, "scripts", "video-worker.mjs");
  execFileSync(process.execPath, ["--check", script]);
  const text = readFileSync(script, "utf8");
  assert.match(text, /process\.env\.VIDEO_WORKER_SECRET/);
  assert.doesNotMatch(text, /R2_ACCESS_KEY_ID|R2_SECRET_ACCESS_KEY|CRON_SECRET|cloudinary\.com/i);
  assert.match(text, /-movflags", "\+faststart"/);
  assert.match(text, /libx264/);
  assert.ok(text.includes('replace(/https?:\\/\\/\\S+/g, "<link>")'), "links are scrubbed from logs");
  const workflow = readFileSync(path.join(ROOT, ".github", "workflows", "video-previews.yml"), "utf8");
  assert.match(workflow, /secrets\.VIDEO_WORKER_SECRET/);
  assert.match(workflow, /repository_dispatch:\s*\n\s*types: \[video-previews\]/);
  assert.match(workflow, /permissions:\s*\n\s*contents: read/);
});
