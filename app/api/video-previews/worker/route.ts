import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import {
  claimVideoJob,
  completeVideoJob,
  failVideoJob,
  moreVideoPartUrls,
  signVideoUpload,
  VideoJobError,
} from "@/lib/video-previews";
import { R2Error } from "@/lib/r2";
import { isMissingRelation } from "@/lib/pg-errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * The video worker's only way in (Cloudinary removal, part C; scripts/video-worker.mjs). Public
 * in proxy.ts (no session); every call needs `Authorization: Bearer $VIDEO_WORKER_SECRET`, a
 * secret of its own (never CRON_SECRET, which also keys media links). 503 while it is not set.
 *
 * Body `{ action, ... }`:
 * - `claim`: the next video, leased for 6 hours, with a presigned GET of its original (204 when
 *   there is nothing to do);
 * - `sign` `{ id, lease, kind: "preview" | "poster", bytes }`: opens a multipart upload in R2 and
 *   signs its first parts; `parts` `{ id, lease, kind, from, count }` signs more;
 * - `complete` `{ id, lease, preview: { parts, width, height, duration }, poster: { parts } }`:
 *   finishes both uploads inside the delete guard and records them (410 when the file was deleted);
 * - `fail` `{ id, lease, code }`: back to the queue, or failed after 3 tries.
 * Answers carry presigned links and counts only, never a key, a file name, or a person.
 */

function workerSecret(): string | null {
  const value = process.env.VIDEO_WORKER_SECRET?.trim() ?? "";
  return value.length >= 32 ? value : null;
}

function authorized(request: Request, secret: string): boolean {
  const header = request.headers.get("authorization") ?? "";
  const given = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(secret).digest();
  return given.length > 0 && timingSafeEqual(a, b);
}

export async function POST(request: Request) {
  const secret = workerSecret();
  if (!secret) return NextResponse.json({ error: "The video worker is not set up (VIDEO_WORKER_SECRET)." }, { status: 503 });
  if (!authorized(request, secret)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return NextResponse.json({ error: "Invalid JSON." }, { status: 400 });
  try {
    switch (body.action) {
      case "claim": {
        const job = await claimVideoJob();
        return job ? NextResponse.json({ job }) : new NextResponse(null, { status: 204 });
      }
      case "sign":
        return NextResponse.json(await signVideoUpload({ id: body.id, lease: body.lease, kind: body.kind, bytes: body.bytes }));
      case "parts":
        return NextResponse.json(
          await moreVideoPartUrls({ id: body.id, lease: body.lease, kind: body.kind, from: body.from, count: body.count }),
        );
      case "complete": {
        const result = await completeVideoJob({
          id: body.id,
          lease: body.lease,
          preview: body.preview as Parameters<typeof completeVideoJob>[0]["preview"],
          poster: body.poster as Parameters<typeof completeVideoJob>[0]["poster"],
        });
        return result.ok ? NextResponse.json({ ok: true }) : NextResponse.json({ ok: false, gone: true }, { status: 410 });
      }
      case "fail":
        return NextResponse.json(await failVideoJob({ id: body.id, lease: body.lease, code: body.code }));
      default:
        return NextResponse.json({ error: "Unknown action." }, { status: 400 });
    }
  } catch (error) {
    if (error instanceof VideoJobError) return NextResponse.json({ error: error.message }, { status: error.status });
    // Storage problems are 502 (503 tells the worker ALMDAM is not set up, and it stops); 4xx stay.
    if (error instanceof R2Error) return NextResponse.json({ error: error.message }, { status: error.status >= 400 && error.status < 500 ? error.status : 502 });
    if (isMissingRelation(error)) {
      return NextResponse.json({ error: "Apply the migration 20261119120000_video_previews.sql first." }, { status: 503 });
    }
    console.error("[video-worker] route failed", error instanceof Error ? error.name : "error");
    return NextResponse.json({ error: "Something went wrong. Try again." }, { status: 500 });
  }
}
