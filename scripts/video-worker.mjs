#!/usr/bin/env node
/**
 * ALMDAM video worker (Cloudinary removal, part C, Nov 18, 2026).
 *
 * Makes each video's 720p streaming preview (H.264/AAC MP4, faststart, a keyframe every 2 s so
 * seeking is quick) and a poster frame with ffmpeg, and hands them to ALMDAM, which keeps them in
 * R2 next to the original. Runs anywhere with Node 20+ and ffmpeg/ffprobe on the PATH: the GitHub
 * Actions workflow .github/workflows/video-previews.yml, or any computer.
 *
 * It holds no storage credentials. It talks only to POST <ALMDAM_ORIGIN>/api/video-previews/worker
 * with `Authorization: Bearer $VIDEO_WORKER_SECRET`, and reads and writes R2 only through the
 * short-lived presigned links that route hands out. ffmpeg reads the original over HTTPS with
 * Range requests, so a 60 GB original is never downloaded whole; only the preview (about 1 GB per
 * hour of video) and the poster are written to the local disk.
 *
 * Env: VIDEO_WORKER_SECRET (required), ALMDAM_ORIGIN (default https://assets.autumnlakemarketing.com),
 * VIDEO_WORKER_BUDGET_SECONDS (stop taking new videos after this; default 5 hours),
 * VIDEO_WORKER_PRESET (x264 preset; default veryfast).
 *
 * Logs name job ids and stages only: never a link, a key, or a file name.
 */

import { spawn } from "node:child_process";
import { mkdtemp, open, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ORIGIN = (process.env.ALMDAM_ORIGIN || "https://assets.autumnlakemarketing.com").replace(/\/+$/, "");
const SECRET = (process.env.VIDEO_WORKER_SECRET || "").trim();
const BUDGET_S = Number(process.env.VIDEO_WORKER_BUDGET_SECONDS || 5 * 60 * 60);
const PRESET = /^(ultrafast|superfast|veryfast|faster|fast|medium)$/.test(process.env.VIDEO_WORKER_PRESET || "")
  ? process.env.VIDEO_WORKER_PRESET
  : "veryfast";
const UPLOAD_CONCURRENCY = 4;
const started = Date.now();

function log(...parts) {
  console.log(`[video-worker ${new Date().toISOString()}]`, ...parts);
}

class JobFailure extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

async function call(action, body = {}) {
  const response = await fetch(`${ORIGIN}/api/video-previews/worker`, {
    method: "POST",
    headers: { Authorization: `Bearer ${SECRET}`, "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...body }),
    signal: AbortSignal.timeout(120_000),
  });
  if (response.status === 204) return null;
  const text = await response.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (!response.ok) {
    const error = new Error(`${action} answered ${response.status}${json?.error ? `: ${json.error}` : ""}`);
    error.status = response.status;
    throw error;
  }
  return json;
}

/** Runs a command; resolves with stdout, rejects with the exit code (stderr kept out of logs: it can echo the link). */
function run(command, args, { timeoutMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"] });
    const out = [];
    let tail = "";
    child.stdout.on("data", (chunk) => out.push(chunk));
    child.stderr.on("data", (chunk) => {
      tail = (tail + chunk.toString()).slice(-4000);
    });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      if (code === 0) return resolve(Buffer.concat(out).toString());
      // Only the last line, with any URL removed.
      const last = tail.trim().split("\n").pop()?.replace(/https?:\/\/\S+/g, "<link>") ?? "";
      const error = new Error(`${command} ${signal ? `killed (${signal})` : `exited ${code}`}${last ? `: ${last}` : ""}`);
      error.timedOut = signal === "SIGKILL";
      reject(error);
    });
  });
}

const HTTP_INPUT = ["-reconnect", "1", "-reconnect_streamed", "1", "-reconnect_on_network_error", "1", "-reconnect_delay_max", "30"];

async function probe(input, timeoutMs, http = true) {
  const json = await run(
    "ffprobe",
    ["-v", "error", ...(http ? ["-rw_timeout", "60000000"] : []), "-show_streams", "-show_format", "-of", "json", input],
    { timeoutMs },
  );
  const parsed = JSON.parse(json);
  const video = (parsed.streams || []).find((s) => s.codec_type === "video" && s.disposition?.attached_pic !== 1);
  const duration = Number(parsed.format?.duration ?? video?.duration ?? 0);
  return { video, duration: Number.isFinite(duration) ? duration : 0, width: Number(video?.width) || 0, height: Number(video?.height) || 0 };
}

/** 1280 × 720 landscape, 720 × 1280 portrait, never enlarged, even sizes, rotation applied. */
const SCALE =
  "scale=w='min(iw,if(gte(iw,ih),1280,720))':h='min(ih,if(gte(iw,ih),720,1280))':force_original_aspect_ratio=decrease:force_divisible_by=2,format=yuv420p";

async function transcode(sourceUrl, out, timeoutMs) {
  await run(
    "ffmpeg",
    [
      "-hide_banner", "-nostdin", "-y", "-loglevel", "error",
      ...HTTP_INPUT,
      "-i", sourceUrl,
      "-map", "0:v:0", "-map", "0:a:0?",
      "-vf", SCALE,
      "-c:v", "libx264", "-preset", PRESET, "-crf", "23", "-maxrate", "3500k", "-bufsize", "7000k",
      "-profile:v", "high", "-level:v", "4.1",
      "-force_key_frames", "expr:gte(t,n_forced*2)",
      "-c:a", "aac", "-b:a", "128k", "-ac", "2",
      "-movflags", "+faststart",
      "-map_metadata", "-1",
      "-f", "mp4", out,
    ],
    { timeoutMs },
  );
}

/** ffmpeg exits 0 without a file when the seek is past the last video frame: that counts as a failure. */
async function written(path) {
  const info = await stat(path).catch(() => null);
  if (!info || info.size === 0) throw new Error("no poster frame written");
}

async function poster(input, at, out, timeoutMs, http) {
  await rm(out, { force: true });
  await run(
    "ffmpeg",
    [
      "-hide_banner", "-nostdin", "-y", "-loglevel", "error",
      ...(http ? HTTP_INPUT : []),
      "-ss", String(at),
      "-i", input,
      "-frames:v", "1",
      "-vf", "scale=w='min(iw,1920)':h='min(ih,1920)':force_original_aspect_ratio=decrease,format=yuvj420p",
      "-q:v", "3",
      "-map_metadata", "-1",
      "-f", "image2", out,
    ],
    { timeoutMs },
  );
  await written(out);
}

async function upload(job, kind, path) {
  const { size } = await stat(path);
  const signed = await call("sign", { id: job.id, lease: job.lease, kind, bytes: size }).catch((error) => {
    throw error.status === 413 ? new JobFailure("too_big") : error;
  });
  const urls = new Map(signed.urls.map((u) => [u.part_number, u.url]));
  const parts = [];
  const file = await open(path, "r");
  try {
    let next = 1;
    const worker = async () => {
      for (;;) {
        const n = next++;
        if (n > signed.part_count) return;
        if (!urls.has(n)) {
          const more = await call("parts", { id: job.id, lease: job.lease, kind, from: n, count: 100 });
          for (const u of more.urls) urls.set(u.part_number, u.url);
        }
        const start = (n - 1) * signed.part_size;
        const length = Math.min(signed.part_size, size - start);
        const buffer = Buffer.alloc(length);
        await file.read(buffer, 0, length, start);
        let etag = null;
        for (let attempt = 1; attempt <= 5 && !etag; attempt++) {
          try {
            const response = await fetch(urls.get(n), { method: "PUT", body: buffer, signal: AbortSignal.timeout(15 * 60_000) });
            if (response.ok) etag = response.headers.get("etag");
            else if (response.status === 403) throw new JobFailure("upload_failed");
          } catch (error) {
            if (error instanceof JobFailure) throw error;
          }
          if (!etag) await new Promise((r) => setTimeout(r, attempt * 2000));
        }
        if (!etag) throw new JobFailure("upload_failed");
        parts.push({ part_number: n, etag });
      }
    };
    await Promise.all(Array.from({ length: Math.min(UPLOAD_CONCURRENCY, signed.part_count) }, worker));
  } finally {
    await file.close();
  }
  return parts.sort((a, b) => a.part_number - b.part_number);
}

async function processJob(job) {
  const dir = await mkdtemp(join(tmpdir(), "almdam-video-"));
  const leaseEnds = Date.now() + Math.max(600, job.lease_seconds - 300) * 1000;
  const left = () => Math.max(60_000, leaseEnds - Date.now());
  try {
    log(job.id, "probing");
    let source;
    try {
      source = await probe(job.source_url, 5 * 60_000);
    } catch {
      throw new JobFailure("source_unreadable");
    }
    if (!source.video) throw new JobFailure("no_video_stream");
    const previewPath = join(dir, "preview.mp4");
    const posterPath = join(dir, "poster.jpg");
    log(job.id, "transcoding", `${Math.round(source.duration)} s`);
    try {
      await transcode(job.source_url, previewPath, left());
    } catch (error) {
      throw new JobFailure(error.timedOut ? "timeout" : "transcode_failed");
    }
    const preview = await probe(previewPath, 5 * 60_000, false);
    const at = Math.min(1, (preview.duration || source.duration) / 10);
    log(job.id, "poster");
    // The source at its full size, else the preview, else the very first frame.
    const attempts = [
      () => poster(job.source_url, at, posterPath, 10 * 60_000, true),
      () => poster(previewPath, at, posterPath, 5 * 60_000, false),
      () => poster(previewPath, 0, posterPath, 5 * 60_000, false),
    ];
    let made = false;
    for (const attempt of attempts) {
      try {
        await attempt();
        made = true;
        break;
      } catch {
        // next
      }
    }
    if (!made) throw new JobFailure("poster_failed");
    log(job.id, "uploading");
    const previewParts = await upload(job, "preview", previewPath);
    const posterParts = await upload(job, "poster", posterPath);
    const done = await call("complete", {
      id: job.id,
      lease: job.lease,
      preview: { parts: previewParts, width: preview.width, height: preview.height, duration: preview.duration },
      poster: { parts: posterParts },
    }).catch((error) => {
      if (error.status === 410) return { gone: true };
      throw error;
    });
    log(job.id, done?.gone ? "file was deleted meanwhile; nothing kept" : "ready");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function main() {
  if (!SECRET) {
    log("VIDEO_WORKER_SECRET is not set; nothing to do.");
    return;
  }
  let made = 0;
  let claimErrors = 0;
  for (;;) {
    if ((Date.now() - started) / 1000 > BUDGET_S) {
      log("time budget used; the next run takes the rest");
      break;
    }
    let job;
    try {
      const claimed = await call("claim");
      job = claimed?.job;
      claimErrors = 0;
    } catch (error) {
      if (error.status === 503) {
        log("ALMDAM is not ready for the video worker:", error.message);
        return;
      }
      if (error.status === 401) throw error;
      // A passing problem (ALMDAM or storage did not answer): try again a few times, then stop.
      if (++claimErrors >= 3) throw error;
      log("could not ask for work; trying again:", error.message.replace(/https?:\/\/\S+/g, "<link>"));
      await new Promise((r) => setTimeout(r, 15_000 * claimErrors));
      continue;
    }
    if (!job) break;
    try {
      await processJob(job);
      made++;
    } catch (error) {
      const code = error instanceof JobFailure ? error.code : "transcode_failed";
      log(job.id, "failed:", code, error instanceof JobFailure ? "" : error.message.replace(/https?:\/\/\S+/g, "<link>"));
      await call("fail", { id: job.id, lease: job.lease, code }).catch((e) => log(job.id, "could not report the failure:", e.message));
    }
  }
  log(`done: ${made} preview${made === 1 ? "" : "s"} made`);
}

main().catch((error) => {
  log("stopped:", String(error?.message || error).replace(/https?:\/\/\S+/g, "<link>"));
  process.exit(1);
});
