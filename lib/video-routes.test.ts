/**
 * Videos on R2 with no Cloudinary (Cloudinary removal, part C), on a database built from every
 * migration: a video upload is an `r2/` file with a video transform key and keeps the browser's
 * poster; the worker route claims it, uploads the 720p preview and poster in parts, and completes
 * inside the delete guard; pages play the preview (else a playable original) from R2 through a
 * 302 whose target answers Range with 206; pictures come from the poster; restricted and guest
 * views get only the marked poster and never a playable link; delete removes the original, the
 * preview, every poster, and every picture made from one, idempotently after a partial failure;
 * a file deleted while the worker runs keeps nothing.
 *
 * R2 is an in-memory fake (lib/r2.ts) that also answers presigned GETs (with Range) and part PUTs
 * over `https://r2.test/`; every network call to a Cloudinary host fails the test.
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import sharp from "sharp";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, params, type RouteHarness } from "./test-support/route-harness";
import { seedUser, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();
type Handler = (request: Request, context?: unknown) => Promise<Response>;
const WORKER_SECRET = "a-video-worker-secret-that-is-long-enough-0123";
const MIGRATION = "20261119120000_video_previews.sql";
const MIGRATION_PATH = path.join(__dirname, "..", "supabase", "migrations", MIGRATION);

describe("Videos on R2: upload, worker, play and seek, pictures, delete", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let contributor: SeedUser;
  let viewer: SeedUser;
  let guest: SeedUser;
  let adminUser: SeedUser;
  const bucket = new Map<string, { bytes: Buffer; type: string }>();
  const uploads = new Map<string, { key: string; type: string; parts: Map<number, Buffer> }>();
  const failNextDelete = new Set<string>();
  /** Runs once inside the next CompleteMultipartUpload (something that happens while a job completes). */
  let onComplete: (() => Promise<void>) | null = null;
  let failNextPresign = false;
  let failNextAbort = false;
  let failNextHead = false;
  const cloudinaryCalls: string[] = [];
  const realFetch = globalThis.fetch;
  let worker: Handler;
  let media: Handler;
  let uploadRoute: Handler;
  let ops: { derivedPrefix: (key: string) => string };
  let posterJpeg: Buffer;
  const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 0x18]), Buffer.from("ftypisom"), Buffer.alloc(4000, 7)]);

  before(async () => {
    db = await createTestDatabase("almdam_t_video_previews");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    contributor = await seedUser(admin, "cora.contributor@autumnhc.net", "contributor");
    viewer = await seedUser(admin, "vic.viewer@autumnhc.net", "viewer");
    guest = await seedUser(admin, "gus.guest@autumnhc.net", "guest");
    adminUser = await seedUser(admin, "ada.admin@autumnhc.net", "admin");
    process.env.CLOUDINARY_CLOUD_NAME = "democloud";
    process.env.MEDIA_SIGNING_SECRET = "a-long-test-secret-for-media-links";
    process.env.VIDEO_WORKER_SECRET = WORKER_SECRET;
    posterJpeg = await sharp({ create: { width: 640, height: 360, channels: 3, background: { r: 200, g: 80, b: 20 } } }).jpeg().toBuffer();

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (/cloudinary\.com/i.test(url)) {
        cloudinaryCalls.push(url);
        throw new Error("Cloudinary must never be called");
      }
      const parsed = new URL(url);
      if (parsed.host === "r2.test") return fakeR2Http(parsed, init);
      return realFetch(input, init);
    }) as typeof fetch;

    harness = installRouteHarness(db.appUrl);
    ops = load("lib/image-ops.ts");
    const plan = load<{ isDerivedKey: (key: string) => boolean }>("lib/r2-plan.ts");
    const r2 = load<Record<string, unknown>>("lib/r2.ts");
    const del = async (key: string) => {
      if (failNextDelete.delete(key)) throw Object.assign(new Error("R2 is down"), { name: "InternalError", $metadata: { httpStatusCode: 500 } });
      bucket.delete(key);
    };
    const missing = () => Object.assign(new (r2.R2Error as new (m: string, s: number) => Error)("The stored file was not found.", 404));
    fakeModule("lib/r2.ts", {
      ...r2,
      r2Configured: () => true,
      deleteObject: del,
      deleteDerivedPrefix: async (prefix: string) => {
        let n = 0;
        // Like R2: list the prefix, delete only well-formed derived keys.
        for (const key of [...bucket.keys()].filter((k) => k.startsWith(prefix) && plan.isDerivedKey(k))) {
          await del(key);
          n++;
        }
        return n;
      },
      getTintObject: async () => null,
      deleteTintPrefix: async () => 0,
      putDerivedObject: async (key: string, bytes: Buffer, type: string) => {
        bucket.set(key, { bytes, type });
      },
      getDerivedStream: async (key: string) => {
        const found = bucket.get(key);
        return found ? { body: new Response(new Uint8Array(found.bytes)).body, size: found.bytes.length, contentType: found.type } : null;
      },
      derivedExists: async (key: string) => bucket.has(key),
      headObject: async (key: string) => {
        if (failNextHead) {
          failNextHead = false;
          throw new (r2.R2Error as new (m: string) => Error)("Large file storage did not answer. Try again.");
        }
        const found = bucket.get(key);
        return found ? { size: found.bytes.length, contentType: found.type } : null;
      },
      getObjectStream: async (key: string, range?: [number, number]) => {
        const found = bucket.get(key);
        if (!found) throw missing();
        const bytes = range ? found.bytes.subarray(range[0], range[1] + 1) : found.bytes;
        return { body: new Response(new Uint8Array(bytes)).body, size: bytes.length };
      },
      readObjectBytes: async (key: string, max: number) => {
        const found = bucket.get(key);
        if (!found) throw missing();
        if (found.bytes.length > max) throw new Error("too big");
        return found.bytes;
      },
      createMultipart: async (key: string, type: string) => {
        const id = `up-${randomUUID()}`;
        uploads.set(id, { key, type, parts: new Map() });
        return id;
      },
      presignPart: async (input: { key: string; uploadId: string; partNumber: number }) =>
        `https://r2.test/part/${input.uploadId}/${input.partNumber}`,
      completeMultipart: async (key: string, uploadId: string, parts: { PartNumber: number; ETag: string }[]) => {
        const hook = onComplete;
        onComplete = null;
        await hook?.();
        const upload = uploads.get(uploadId);
        if (!upload || upload.key !== key) throw new (r2.R2Error as new (m: string, s: number) => Error)("That upload expired.", 410);
        const bytes = Buffer.concat(parts.map((p) => upload.parts.get(p.PartNumber) as Buffer));
        bucket.set(key, { bytes, type: upload.type });
        uploads.delete(uploadId);
      },
      abortMultipart: async (_key: string, uploadId: string) => {
        if (failNextAbort) {
          failNextAbort = false;
          throw new (r2.R2Error as new (m: string) => Error)("Large file storage did not answer. Try again.");
        }
        uploads.delete(uploadId);
      },
      presignGet: async (key: string, filename: string | null, ttl: number, options?: { contentType?: string; inline?: boolean }) => {
        if (failNextPresign) {
          failNextPresign = false;
          throw new (r2.R2Error as new (m: string) => Error)("Large file storage did not answer. Try again.");
        }
        const q = new URLSearchParams({ ttl: String(ttl), type: options?.contentType ?? "", name: filename ?? "" });
        return `https://r2.test/get/${encodeURIComponent(key)}?${q}`;
      },
    });
    fakeModule("lib/originals.ts", { ...load<Record<string, unknown>>("lib/originals.ts"), r2OriginalsActive: async () => true });
    const intake = load<{ intakeIdentity: (input: Record<string, unknown>) => { publicId: string; url: string } }>("lib/original-intake.ts");
    fakeModule("lib/upload-register.ts", {
      ...load<Record<string, unknown>>("lib/upload-register.ts"),
      verifyUploadedAsset: async (input: { originalPath: string; mimeType: string; filename: string; clientHex: unknown; declaredSize: number }) => {
        const slot = input.originalPath.split("/")[1];
        const identity = intake.intakeIdentity({ slotId: slot, filename: input.filename, mime: input.mimeType, size: input.declaredSize });
        return {
          cloudinaryPublicId: identity.publicId,
          cloudinaryUrl: identity.url,
          contentSha256: String(input.clientHex),
          embedded: null,
          fileSizeBytes: input.declaredSize,
          original: { storage: "r2", path: input.originalPath, bytes: input.declaredSize, width: null, height: null },
          pixels: null,
        };
      },
    });
    worker = load<{ POST: Handler }>("app/api/video-previews/worker/route.ts").POST;
    media = load<{ GET: Handler }>("app/api/media/[token]/route.ts").GET;
    uploadRoute = load<{ POST: Handler }>("app/api/upload/route.ts").POST;
  });

  after(async () => {
    globalThis.fetch = realFetch;
    harness?.dropAfter();
    if (admin) await admin.end();
    try {
      const { db: appDb } = load<{ db: () => Pool }>("lib/db.ts");
      await appDb().end();
    } catch {
      // never connected
    }
    if (db) await dropTestDatabase(db.name);
  });

  /** The fake R2 over HTTP: presigned GETs (Range → 206) and part PUTs. */
  async function fakeR2Http(url: URL, init?: RequestInit): Promise<Response> {
    const [, kind, a, b] = url.pathname.split("/");
    if (kind === "part" && init?.method === "PUT") {
      const upload = uploads.get(a);
      if (!upload) return new Response(null, { status: 404 });
      upload.parts.set(Number(b), Buffer.from(await new Response(init.body).arrayBuffer()));
      return new Response(null, { status: 200, headers: { ETag: `"etag-${b}"` } });
    }
    if (kind === "get") {
      const found = bucket.get(decodeURIComponent(a));
      if (!found) return new Response(null, { status: 404 });
      const range = new Headers(init?.headers).get("range");
      const match = range ? /^bytes=(\d+)-(\d*)$/.exec(range) : null;
      if (match) {
        const start = Number(match[1]);
        const end = match[2] ? Math.min(Number(match[2]), found.bytes.length - 1) : found.bytes.length - 1;
        return new Response(new Uint8Array(found.bytes.subarray(start, end + 1)), {
          status: 206,
          headers: { "Content-Range": `bytes ${start}-${end}/${found.bytes.length}`, "Accept-Ranges": "bytes", "Content-Type": url.searchParams.get("type") ?? "" },
        });
      }
      return new Response(new Uint8Array(found.bytes), { status: 200, headers: { "Accept-Ranges": "bytes" } });
    }
    return new Response(null, { status: 400 });
  }

  /** A video uploaded through the real register route (with the browser's poster when given). */
  async function uploadVideo(options: { poster?: string; mime?: string; filename?: string } = {}): Promise<{ id: string; key: string }> {
    const id = randomUUID();
    const key = `originals/${id}/${randomUUID()}`;
    bucket.set(key, { bytes: mp4, type: options.mime ?? "video/mp4" });
    harness.signInAs(contributor);
    const res = await uploadRoute(
      jsonRequest("/api/upload", "POST", {
        uploaded_by: "",
        facility_ids: [],
        assets: [
          {
            id,
            filename: options.filename ?? "clip.mp4",
            mime_type: options.mime ?? "video/mp4",
            file_size_bytes: mp4.length,
            content_sha256: randomUUID().replace(/-/g, "").padEnd(64, "a"),
            original_storage_path: key,
            original_storage: "r2",
            ...(options.poster ? { video_poster: options.poster } : {}),
          },
        ],
      }),
    );
    assert.equal(res.status, 200, await res.clone().text());
    // Queues the preview (scheduleAiTagging's after()); the AI reading's own work is dropped.
    const { queueVideoPreviews } = load<{ queueVideoPreviews: (ids: string[]) => Promise<number> }>("lib/video-previews.ts");
    await queueVideoPreviews([id]);
    harness.dropAfter();
    return { id, key };
  }

  async function approve(id: string): Promise<void> {
    await admin.query(`update asset_library.assets set status = 'approved' where id = $1`, [id]);
  }

  async function call(body: Record<string, unknown>, secret = WORKER_SECRET): Promise<Response> {
    return worker(
      new Request("http://localhost/api/video-previews/worker", {
        method: "POST",
        headers: { Authorization: `Bearer ${secret}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    );
  }

  /** Does what scripts/video-worker.mjs does over HTTP, with given bytes. */
  async function runWorker(previewBytes = mp4, posterBytes = posterJpeg): Promise<{ id: string; lease: string; complete: Response }> {
    const claim = await call({ action: "claim" });
    assert.equal(claim.status, 200, await claim.clone().text());
    const { job } = (await claim.json()) as { job: { id: string; lease: string; source_url: string } };
    // The source link reads the original with Range (ffmpeg seeks).
    const head = await fetch(job.source_url, { headers: { Range: "bytes=4-7" } });
    assert.equal(head.status, 206);
    assert.equal(Buffer.from(await head.arrayBuffer()).toString(), "ftyp");
    const put = async (kind: "preview" | "poster", bytes: Buffer) => {
      const signed = (await (await call({ action: "sign", id: job.id, lease: job.lease, kind, bytes: bytes.length })).json()) as {
        part_size: number;
        part_count: number;
        urls: { part_number: number; url: string }[];
      };
      const parts = [];
      for (const u of signed.urls) {
        const slice = bytes.subarray((u.part_number - 1) * signed.part_size, u.part_number * signed.part_size);
        const res = await fetch(u.url, { method: "PUT", body: new Uint8Array(slice) });
        parts.push({ part_number: u.part_number, etag: res.headers.get("etag") });
      }
      return parts;
    };
    const previewParts = await put("preview", previewBytes);
    const posterParts = await put("poster", posterBytes);
    const complete = await call({
      action: "complete",
      id: job.id,
      lease: job.lease,
      preview: { parts: previewParts, width: 1280, height: 720, duration: 12.5 },
      poster: { parts: posterParts },
    });
    return { id: job.id, lease: job.lease, complete };
  }

  async function presented(id: string, role: string) {
    const { mediaDelivery } = load<{ mediaDelivery: (input: unknown) => Promise<unknown> }>("lib/media-delivery.ts");
    const { presentForClient } = load<{ presentForClient: (role: string, item: unknown, media: unknown) => { cloudinary_url: string; media: Record<string, string> } }>(
      "lib/media-server.ts",
    );
    const { rows } = await admin.query(`select * from asset_library.assets where id = $1`, [id]);
    return presentForClient(role, rows[0], await mediaDelivery({ assetIds: [id] }));
  }

  async function open(link: string, headers: Record<string, string> = {}): Promise<Response> {
    const token = link.replace(/^\/api\/media\//, "");
    return media(new Request(`http://localhost${link}`, { headers }), params({ token }));
  }

  test("the migration is additive, safe to run twice; the app role cannot delete rows", async () => {
    await applyMigrations(db.adminUrl, [MIGRATION]);
    const { rows } = await admin.query<{ rls: boolean; upd: boolean; del: boolean; anon: boolean }>(
      `select c.relrowsecurity as rls,
              has_table_privilege('asset_library_app', 'asset_library.video_previews', 'update') as upd,
              has_table_privilege('asset_library_app', 'asset_library.video_previews', 'delete') as del,
              coalesce((select has_table_privilege(r.oid, 'asset_library.video_previews', 'select') from pg_roles r where r.rolname = 'anon'), false) as anon
         from pg_class c where c.oid = 'asset_library.video_previews'::regclass`,
    );
    assert.deepEqual(rows[0], { rls: true, upd: true, del: false, anon: false });
    assert.match(readFileSync(MIGRATION_PATH, "utf8"), /create table if not exists asset_library\.video_previews/);
  });

  test("a video upload is r2/ with a video key, keeps the browser's poster, and plays the original before the preview", async () => {
    const posterUrl = `data:image/jpeg;base64,${posterJpeg.toString("base64")}`;
    const { id, key } = await uploadVideo({ poster: posterUrl });
    const { rows } = await admin.query(`select cloudinary_public_id, cloudinary_url from asset_library.assets where id = $1`, [id]);
    assert.equal(rows[0].cloudinary_public_id, `r2/${id}`);
    assert.match(rows[0].cloudinary_url, new RegExp(`/video/upload/r2/${id}\\.mp4$`));
    const row = (await admin.query(`select status, poster_source, poster_key, preview_key from asset_library.video_previews where asset_id = $1`, [id])).rows[0];
    assert.equal(row.status, "queued");
    assert.equal(row.poster_source, "browser");
    assert.ok(row.poster_key.startsWith(ops.derivedPrefix(key)), "the poster sits under the original's prefix");
    assert.equal(row.preview_key, null);
    assert.ok(bucket.has(row.poster_key));
    // The uploader's (approver-free) view of a pending file is marked; an admin sees it clean.
    const shown = await presented(id, "admin");
    assert.match(shown.media.original, /^\/api\/media\//, "plays from R2");
    assert.ok(shown.media.grid, "the poster gives a picture");
    const play = await open(shown.media.original);
    assert.equal(play.status, 302);
    const target = new URL(play.headers.get("location") as string);
    assert.equal(decodeURIComponent(target.pathname.split("/")[2]), key, "no preview yet: the original");
    assert.equal(target.searchParams.get("type"), "video/mp4");
    assert.equal(Number(target.searchParams.get("ttl")), 15 * 60, "at most 15 minutes: the player asks the page's link again after that");
    // The browser's poster left a queued row: the worker is still started for this upload.
    const { queueVideoPreviews } = load<{ queueVideoPreviews: (ids: string[]) => Promise<number> }>("lib/video-previews.ts");
    assert.equal(await queueVideoPreviews([id]), 1);
    // Seeking: the redirect target answers Range with 206.
    const seek = await fetch(target, { headers: { Range: "bytes=100-199" } });
    assert.equal(seek.status, 206);
    assert.equal(seek.headers.get("content-range"), `bytes 100-199/${mp4.length}`);
    const grid = await open(shown.media.grid);
    assert.equal(grid.status, 200);
    assert.match(grid.headers.get("content-type") ?? "", /^image\//);
    assert.deepEqual(cloudinaryCalls, []);
  });

  test("the worker route needs its own secret", async () => {
    assert.equal((await call({ action: "claim" }, "wrong-secret-wrong-secret-wrong-secret")).status, 401);
    const saved = process.env.VIDEO_WORKER_SECRET;
    delete process.env.VIDEO_WORKER_SECRET;
    assert.equal((await call({ action: "claim" })).status, 503);
    process.env.VIDEO_WORKER_SECRET = "too-short";
    assert.equal((await call({ action: "claim" }, "too-short")).status, 503, "a short secret counts as not set");
    process.env.VIDEO_WORKER_SECRET = saved;
  });

  test("worker: claim, sign, upload parts, complete; the page then plays the preview, pictures come from the worker's poster", async () => {
    // Drain earlier jobs first so this claim takes this file.
    await admin.query(`update asset_library.video_previews set status = 'skipped'`);
    const { id, key } = await uploadVideo({ filename: "talk.mov", mime: "video/quicktime" });
    await approve(id);
    const ran = await runWorker();
    assert.equal(ran.complete.status, 200, await ran.complete.clone().text());
    const row = (await admin.query(`select * from asset_library.video_previews where asset_id = $1`, [id])).rows[0];
    assert.equal(row.status, "ready");
    assert.equal(row.poster_source, "worker");
    assert.equal(row.lease_token, null);
    assert.equal(Number(row.preview_width), 1280);
    for (const k of [row.preview_key, row.poster_key]) assert.ok(k.startsWith(ops.derivedPrefix(key)) && bucket.has(k), "preview and poster in R2 under the original's prefix");
    const shown = await presented(id, "viewer");
    assert.equal(shown.cloudinary_url, shown.media.original, "a clean video's url is its player source");
    const play = await open(shown.media.original);
    assert.equal(play.status, 302);
    const target = new URL(play.headers.get("location") as string);
    assert.equal(decodeURIComponent(target.pathname.split("/")[2]), row.preview_key, "the 720p preview, not the original");
    assert.equal(target.searchParams.get("type"), "video/mp4");
    const seek = await fetch(target, { headers: { Range: "bytes=0-11" } });
    assert.equal(seek.status, 206);
    // Pictures are made from the worker's poster and kept under the original's prefix.
    const before = [...bucket.keys()].length;
    const detail = await open(shown.media.detail);
    assert.equal(detail.status, 200);
    assert.equal(detail.headers.get("x-media-cache"), "miss");
    assert.equal([...bucket.keys()].length, before + 1);
    assert.equal((await open(shown.media.detail)).headers.get("x-media-cache"), "hit");
    // Server reads (AI apps, embeds) get the picture, never the video.
    const { fetchMedia } = load<{ fetchMedia: (m: unknown, url: string, ref: unknown) => Promise<Response> }>("lib/media-fetch.ts");
    const { mediaDelivery } = load<{ mediaDelivery: (input: unknown) => Promise<unknown> }>("lib/media-delivery.ts");
    const delivery = await mediaDelivery({ assetIds: [id] });
    const still = await fetchMedia(delivery, `https://res.cloudinary.com/democloud/video/upload/c_limit,w_768,h_768/r2/${id}.jpg`, { assetId: id, mime: "video/quicktime" });
    assert.equal(still.status, 200);
    const original = await fetchMedia(delivery, `https://res.cloudinary.com/democloud/video/upload/r2/${id}.mov`, { assetId: id, mime: "video/quicktime" });
    assert.equal(original.status, 404, "the server never streams a video original");
    // Download as Original still saves the original.
    const { rows } = await admin.query(`select cloudinary_url from asset_library.assets where id = $1`, [id]);
    const { mediaDelivery: md } = load<{ mediaDelivery: (input: unknown) => Promise<{ url: (u: string, ref: unknown, o: unknown) => string }> }>("lib/media-delivery.ts");
    const saveLink = (await md({ assetIds: [id] })).url(rows[0].cloudinary_url.replace("/upload/", "/upload/fl_attachment:talk/"), { assetId: id, mime: "video/quicktime" }, { audience: { kind: "link" } });
    const save = await open(saveLink);
    const saveTarget = new URL(save.headers.get("location") as string);
    assert.equal(decodeURIComponent(saveTarget.pathname.split("/")[2]), key);
    assert.equal(saveTarget.searchParams.get("name"), "talk.mov");
    assert.equal(Number(saveTarget.searchParams.get("ttl")), 300);
    assert.deepEqual(cloudinaryCalls, []);
  });

  test("restricted, expired, and guest views get only the marked poster; a clean link stops once the file is restricted", async () => {
    await admin.query(`update asset_library.video_previews set status = 'skipped' where status <> 'ready'`);
    const { id } = await uploadVideo();
    await approve(id);
    assert.equal((await runWorker()).complete.status, 200);
    const clean = await presented(id, "viewer");
    assert.ok(clean.media.original);
    for (const role of ["guest"]) {
      const shown = await presented(id, role);
      assert.equal(shown.media.original, "", `${role}: nothing to play`);
      assert.match(decodeURIComponent(Buffer.from(shown.media.detail.split("/").pop()!.split(".")[0], "base64url").toString()), /l_/, `${role}: marked`);
      assert.equal((await open(shown.media.detail)).status, 200);
    }
    await admin.query(`update asset_library.assets set status = 'restricted', restriction_reason = 'manual' where id = $1`, [id]);
    const restricted = await presented(id, "viewer");
    assert.equal(restricted.media.original, "");
    assert.equal(restricted.cloudinary_url.includes("/api/media/"), true);
    // The clean play link and clean pictures made before are refused now.
    assert.equal((await open(clean.media.original)).status, 403);
    assert.equal((await open(clean.media.detail)).status, 403);
    // Approvers still play it.
    const approverView = await presented(id, "approver");
    assert.equal((await open(approverView.media.original)).status, 302);
    await admin.query(`update asset_library.assets set status = 'approved', restriction_reason = null, expired_at = now() where id = $1`, [id]);
    assert.equal((await presented(id, "viewer")).media.original, "", "expired: nothing to play below Approver");
    assert.equal((await open(clean.media.original)).status, 403);
    void viewer;
    void guest;
  });

  test("an original a browser cannot play waits for the preview: no player source, the card", async () => {
    await admin.query(`update asset_library.video_previews set status = 'skipped' where status <> 'ready'`);
    const { id } = await uploadVideo({ filename: "old.avi", mime: "video/x-msvideo" });
    await approve(id);
    const shown = await presented(id, "viewer");
    assert.equal(shown.media.original, "");
    assert.equal(shown.media.grid, "", "no poster yet: the file-type card");
  });

  test("a failed job goes back to the queue, then fails after three tries; its uploads are aborted", async () => {
    await admin.query(`update asset_library.video_previews set status = 'skipped' where status <> 'ready'`);
    const { id } = await uploadVideo();
    for (let attempt = 1; attempt <= 3; attempt++) {
      const { job } = (await (await call({ action: "claim" })).json()) as { job: { id: string; lease: string } };
      await call({ action: "sign", id: job.id, lease: job.lease, kind: "preview", bytes: 10 });
      const open = uploads.size;
      const res = (await (await call({ action: "fail", id: job.id, lease: job.lease, code: "transcode_failed" })).json()) as { status: string };
      assert.equal(res.status, attempt < 3 ? "queued" : "failed");
      assert.equal(uploads.size, open - 1, "the unfinished upload is aborted");
      // An old lease can do nothing.
      assert.equal((await call({ action: "sign", id: job.id, lease: job.lease, kind: "preview", bytes: 10 })).status, 409);
    }
    assert.equal((await admin.query(`select status from asset_library.video_previews where asset_id = $1`, [id])).rows[0].status, "failed");
    assert.equal((await call({ action: "claim" })).status, 204);
    // A preview that is not an MP4 is refused and nothing is kept.
    await admin.query(`update asset_library.video_previews set status = 'queued', attempts = 0 where asset_id = $1`, [id]);
    const bad = await runWorker(Buffer.from("not a video at all"));
    assert.equal(bad.complete.status, 422);
    assert.equal((await admin.query(`select preview_key from asset_library.video_previews where asset_id = $1`, [id])).rows[0].preview_key, null);
  });

  test("leases: a takeover or a deleted file aborts the old uploads; a lost lease keeps nothing; a signing failure puts the job back", async () => {
    await admin.query(`update asset_library.video_previews set status = 'skipped' where status <> 'ready'`);
    assert.equal((await worker(new Request("http://localhost/api/video-previews/worker", { method: "POST", headers: { Authorization: `Bearer ${WORKER_SECRET}` }, body: "null" }))).status, 400);
    // A worker dies after opening an upload; the lease runs out and another worker takes the job.
    const first = await uploadVideo();
    const a = (await (await call({ action: "claim" })).json()) as { job: { id: string; lease: string } };
    const opened = (await (await call({ action: "sign", id: a.job.id, lease: a.job.lease, kind: "preview", bytes: 10 })).json()) as { upload_id: string };
    assert.ok(uploads.has(opened.upload_id));
    await admin.query(`update asset_library.video_previews set lease_until = now() - interval '1 second' where id = $1`, [a.job.id]);
    const b = (await (await call({ action: "claim" })).json()) as { job: { id: string; lease: string } };
    assert.equal(b.job.id, a.job.id);
    assert.notEqual(b.job.lease, a.job.lease);
    assert.equal(uploads.has(opened.upload_id), false, "the dead worker's upload is aborted");
    // The file is deleted while a worker holds it: the next claim aborts its upload and skips it.
    // When that abort fails, the row keeps the handle and the claim after it aborts it.
    const reopened = (await (await call({ action: "sign", id: b.job.id, lease: b.job.lease, kind: "poster", bytes: 10 })).json()) as { upload_id: string };
    await admin.query(`update asset_library.assets set purged_at = now() where id = $1`, [first.id]);
    failNextAbort = true;
    assert.equal((await call({ action: "claim" })).status, 204);
    assert.equal(uploads.has(reopened.upload_id), true, "the abort failed");
    assert.equal((await admin.query(`select poster_upload_id from asset_library.video_previews where asset_id = $1`, [first.id])).rows[0].poster_upload_id, reopened.upload_id, "its handle is kept");
    assert.equal((await call({ action: "claim" })).status, 204);
    assert.equal(uploads.has(reopened.upload_id), false, "a deleted file's unfinished upload is aborted");
    assert.deepEqual((await admin.query(`select status, error_code from asset_library.video_previews where asset_id = $1`, [first.id])).rows[0], { status: "skipped", error_code: "deleted" });
    // The lease ends while the job completes: nothing new is kept and the browser's poster stays.
    const second = await uploadVideo({ poster: `data:image/jpeg;base64,${posterJpeg.toString("base64")}` });
    const browserPoster = (await admin.query(`select poster_key from asset_library.video_previews where asset_id = $1`, [second.id])).rows[0].poster_key;
    onComplete = async () => {
      await admin.query(`update asset_library.video_previews set lease_token = gen_random_uuid() where asset_id = $1`, [second.id]);
    };
    const lost = await runWorker();
    assert.equal(lost.complete.status, 409);
    const prefix = ops.derivedPrefix(second.key);
    assert.deepEqual([...bucket.keys()].filter((k) => k.startsWith(prefix)), [browserPoster], "only the browser's poster is left");
    // Signing the source fails: the job goes back to the queue and the try counts (it cannot hold the queue's head).
    await admin.query(`update asset_library.video_previews set status = 'queued', attempts = 0, lease_token = null where asset_id = $1`, [second.id]);
    failNextPresign = true;
    assert.equal((await call({ action: "claim" })).status, 502);
    assert.deepEqual((await admin.query(`select status, attempts, error_code from asset_library.video_previews where asset_id = $1`, [second.id])).rows[0], { status: "queued", attempts: 1, error_code: "source_unreadable" });
    // A source that never signs ends failed after its third try, and the claim moves on to the next video.
    const blocked = await uploadVideo();
    await admin.query(`update asset_library.video_previews set attempts = 2 where asset_id = $1`, [second.id]);
    await admin.query(`update asset_library.video_previews set created_at = now() + interval '1 hour' where asset_id = $1`, [blocked.id]);
    failNextPresign = true;
    const moved = (await (await call({ action: "claim" })).json()) as { job: { id: string; lease: string } };
    assert.deepEqual((await admin.query(`select status, attempts, error_code from asset_library.video_previews where asset_id = $1`, [second.id])).rows[0], { status: "failed", attempts: 3, error_code: "source_unreadable" });
    assert.equal((await admin.query(`select asset_id::text as id from asset_library.video_previews where id = $1`, [moved.job.id])).rows[0].id, blocked.id);
    // A storage error after both uploads finished keeps nothing new.
    await admin.query(`update asset_library.video_previews set status = 'queued', attempts = 0 where asset_id = $1`, [blocked.id]);
    await call({ action: "fail", id: moved.job.id, lease: moved.job.lease, code: "transcode_failed" });
    await admin.query(`update asset_library.video_previews set status = 'queued', attempts = 0 where asset_id = $1`, [blocked.id]);
    failNextHead = true;
    const broken = await runWorker();
    assert.equal(broken.complete.status, 502);
    assert.deepEqual([...bucket.keys()].filter((k) => k.startsWith(ops.derivedPrefix(blocked.key))), [], "nothing new kept");
    await call({ action: "fail", id: broken.id, lease: broken.lease, code: "no_video_stream" });
    await admin.query(`update asset_library.video_previews set status = 'failed', error_code = 'transcode_failed', attempts = 3, updated_at = now() - interval '2 days' where asset_id = $1`, [second.id]);
    // A failure that may pass now is tried again once, a day later; a file with no video, or a timeout, is not.
    await admin.query(`update asset_library.video_previews set status = 'failed', error_code = 'transcode_failed', attempts = 3, updated_at = now() - interval '2 days' where asset_id = $1`, [second.id]);
    const third = await uploadVideo();
    await admin.query(`update asset_library.video_previews set status = 'failed', error_code = 'no_video_stream', attempts = 1, updated_at = now() - interval '2 days' where asset_id = $1`, [third.id]);
    const again = (await (await call({ action: "claim" })).json()) as { job: { id: string; lease: string } };
    assert.equal((await admin.query(`select asset_id::text as id from asset_library.video_previews where id = $1`, [again.job.id])).rows[0].id, second.id);
    assert.equal((await admin.query(`select status from asset_library.video_previews where asset_id = $1`, [third.id])).rows[0].status, "failed");
    await call({ action: "fail", id: again.job.id, lease: again.job.lease, code: "transcode_failed" });
    await admin.query(`update asset_library.video_previews set status = 'failed', attempts = 3, updated_at = now() - interval '2 days' where asset_id = $1`, [second.id]);
    assert.equal((await call({ action: "claim" })).status, 204, "only once: a second failure stays failed");
    // An older video version still plays when the current version is a picture.
    const fourth = await uploadVideo();
    await approve(fourth.id);
    const shownBefore = await presented(fourth.id, "viewer");
    assert.ok(shownBefore.media.original);
    await admin.query(
      `update asset_library.assets set mime_type = 'image/jpeg', cloudinary_public_id = $2, cloudinary_url = $3, current_version_id = null where id = $1`,
      [fourth.id, `r2/${randomUUID()}`, "https://res.cloudinary.com/democloud/image/upload/r2/x.jpg"],
    );
    const { mediaDelivery } = load<{ mediaDelivery: (input: unknown) => Promise<{ url: (u: string, ref: unknown, o: unknown) => string }> }>("lib/media-delivery.ts");
    const oldVersionUrl = `https://res.cloudinary.com/democloud/video/upload/r2/${fourth.id}.mp4`;
    assert.ok((await mediaDelivery({ assetIds: [fourth.id] })).url(oldVersionUrl, { assetId: fourth.id, mime: "video/mp4" }, { audience: { kind: "role", role: "viewer" } }), "the older version's original still plays");
  });

  test("delete removes the original, preview, posters, and pictures, finishing after a partial failure; nothing lands for a file deleted mid-job", async () => {
    await admin.query(`update asset_library.video_previews set status = 'skipped' where status <> 'ready'`);
    const { deleteAssetStoredCopies } = load<{
      deleteAssetStoredCopies: (id: string, actor: { id: string | null; email: string }) => Promise<{ ok: boolean }>;
    }>("lib/asset-delete.ts");
    const { id, key } = await uploadVideo({ poster: `data:image/jpeg;base64,${posterJpeg.toString("base64")}` });
    await approve(id);
    assert.equal((await runWorker()).complete.status, 200);
    await open((await presented(id, "viewer")).media.grid);
    const prefix = ops.derivedPrefix(key);
    const copies = [...bucket.keys()].filter((k) => k.startsWith(prefix));
    assert.ok(copies.length >= 3, "preview, poster, and at least one picture");
    assert.ok(copies.some((k) => k.endsWith(".mp4")));
    const other = await uploadVideo();
    failNextDelete.add(copies.find((k) => k.endsWith(".mp4")) as string);
    assert.equal((await deleteAssetStoredCopies(id, { id: adminUser.id, email: adminUser.email })).ok, false, "a partial failure is not done");
    assert.equal((await admin.query(`select purged_at from asset_library.assets where id = $1`, [id])).rows[0].purged_at, null);
    assert.equal((await deleteAssetStoredCopies(id, { id: adminUser.id, email: adminUser.email })).ok, true, "the next try finishes");
    assert.equal(bucket.has(key), false);
    assert.deepEqual([...bucket.keys()].filter((k) => k.startsWith(prefix)), [], "no copy of the deleted video is left");
    assert.ok(bucket.has(other.key), "other files are untouched");
    // Deleted while the worker runs: complete keeps nothing and the job is skipped.
    await admin.query(`update asset_library.video_previews set status = 'skipped' where status <> 'ready'`);
    await admin.query(`update asset_library.video_previews set status = 'queued' where asset_id = $1`, [other.id]);
    const claim = (await (await call({ action: "claim" })).json()) as { job: { id: string; lease: string } };
    const signed = (await (await call({ action: "sign", id: claim.job.id, lease: claim.job.lease, kind: "preview", bytes: mp4.length })).json()) as { urls: { url: string }[] };
    await fetch(signed.urls[0].url, { method: "PUT", body: new Uint8Array(mp4) });
    const signedPoster = (await (await call({ action: "sign", id: claim.job.id, lease: claim.job.lease, kind: "poster", bytes: posterJpeg.length })).json()) as { urls: { url: string }[] };
    await fetch(signedPoster.urls[0].url, { method: "PUT", body: new Uint8Array(posterJpeg) });
    await approve(other.id);
    assert.equal((await deleteAssetStoredCopies(other.id, { id: adminUser.id, email: adminUser.email })).ok, true);
    const done = await call({
      action: "complete",
      id: claim.job.id,
      lease: claim.job.lease,
      preview: { parts: [{ part_number: 1, etag: '"etag-1"' }] },
      poster: { parts: [{ part_number: 1, etag: '"etag-1"' }] },
    });
    assert.equal(done.status, 410);
    assert.deepEqual([...bucket.keys()].filter((k) => k.startsWith(ops.derivedPrefix(other.key))), [], "nothing kept");
    assert.equal((await admin.query(`select status from asset_library.video_previews where asset_id = $1`, [other.id])).rows[0].status, "skipped");
    assert.deepEqual(cloudinaryCalls, []);
  });
});
