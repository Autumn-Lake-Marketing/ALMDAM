/**
 * Engine warm-up (Cloudinary removal, part B) on a database built from every migration, with R2 as
 * an in-memory fake and the real image engine on small generated files: a run lists every live
 * file, makes every planned size under the key the live route reads, skips sizes already there
 * (a second run writes nothing), is resumable when time runs out mid-file, never touches a
 * deleted file, and only admins (or the lane secret) can drive it. Skips unless
 * ALMDAM_TEST_ADMIN_URL points at a disposable Postgres.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import sharp from "sharp";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, type RouteHarness } from "./test-support/route-harness";
import { multiPagePdf } from "./test-support/pdf-fixture";
import { seedAsset, seedKit, seedKitFile, seedUser, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();
type Handler = (request: Request, context?: unknown) => Promise<Response>;

describe("engine warm-up: every size ahead of time", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let boss: SeedUser;
  let viewer: SeedUser;
  const bucket = new Map<string, Buffer>();
  const puts: string[] = [];
  const reads: string[] = [];
  /** Makes the next PDF original read fail once (a passing R2 error). */
  let failNextPdfRead = false;
  /** Runs inside the next derived write (the warm-up holds FOR KEY SHARE on the row then). */
  let onPut: (() => void) | null = null;
  const ids = { photo: "", pdf: "", restricted: "", deleted: "", video: "" };

  async function fileWithOriginal(input: { filename: string; mime: string; bytes: Buffer; status?: string }): Promise<string> {
    const id = await seedAsset(admin, { filename: input.filename, mimeType: input.mime, status: input.status ?? "approved" });
    const key = `originals/${id}/${randomUUID()}`;
    const ext = input.filename.split(".").pop();
    bucket.set(key, input.bytes);
    await admin.query(
      `update asset_library.assets set original_storage = 'r2', original_storage_path = $2, original_bytes = $3,
              cloudinary_public_id = 'r2/' || id::text, cloudinary_url = 'https://res.cloudinary.com/almdam/image/upload/r2/' || id::text || '.' || $4
        where id = $1`,
      [id, key, input.bytes.length, ext],
    );
    await admin.query(
      `update asset_library.asset_versions set original_storage = 'r2', original_storage_path = $2, original_bytes = $3,
              cloudinary_public_id = 'r2/' || asset_id::text, cloudinary_url = 'https://res.cloudinary.com/almdam/image/upload/r2/' || asset_id::text || '.' || $4
        where asset_id = $1`,
      [id, key, input.bytes.length, ext],
    );
    return id;
  }

  /** Marks a file deleted the way the deletes do: FOR UPDATE on the row first (it waits for a write in flight). */
  async function purgeLikeADelete(id: string): Promise<void> {
    const client = await admin.connect();
    try {
      await client.query("begin");
      await client.query(`select 1 from asset_library.assets where id = $1 for update`, [id]);
      await client.query(`update asset_library.assets set purged_at = now() where id = $1`, [id]);
      await client.query("commit");
    } finally {
      client.release();
    }
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_media_warm");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    boss = await seedUser(admin, "ada.admin@autumnhc.net", "admin");
    viewer = await seedUser(admin, "vic.viewer@autumnhc.net", "viewer");
    process.env.MEDIA_SIGNING_SECRET = "a-long-test-secret-for-media-links";
    process.env.CRON_SECRET = "lane-secret-for-tests";
    harness = installRouteHarness(db.appUrl);

    const photo = await sharp({ create: { width: 640, height: 480, channels: 3, background: { r: 200, g: 120, b: 40 } } }).jpeg().toBuffer();
    ids.photo = await fileWithOriginal({ filename: "porch.jpg", mime: "image/jpeg", bytes: photo });
    ids.pdf = await fileWithOriginal({ filename: "brochure.pdf", mime: "application/pdf", bytes: multiPagePdf([["One"], ["Two"], ["Three"]]) });
    ids.restricted = await fileWithOriginal({ filename: "hall.jpg", mime: "image/jpeg", bytes: photo, status: "restricted" });
    ids.deleted = await fileWithOriginal({ filename: "gone.jpg", mime: "image/jpeg", bytes: photo });
    await admin.query(`update asset_library.assets set purged_at = now() where id = $1`, [ids.deleted]);
    ids.video = await seedAsset(admin, { filename: "tour.mp4", mimeType: "video/mp4" });

    const r2 = load<Record<string, unknown>>("lib/r2.ts");
    const derived = (key: string) => key.startsWith("derived/");
    fakeModule("lib/r2.ts", {
      ...r2,
      r2Configured: () => true,
      readObjectBytes: async (key: string) => {
        reads.push(key);
        if (failNextPdfRead && bucket.get(key)?.subarray(0, 4).toString() === "%PDF") {
          failNextPdfRead = false;
          throw Object.assign(new Error("R2 is down"), { status: 500 });
        }
        const found = bucket.get(key);
        if (!found) throw Object.assign(new Error("missing"), { status: 404 });
        return found;
      },
      derivedExists: async (key: string) => derived(key) && bucket.has(key),
      getDerivedStream: async (key: string) => {
        const found = bucket.get(key);
        return found ? { body: new Response(new Uint8Array(found)).body!, size: found.length, contentType: null } : null;
      },
      getTintObject: async (key: string) => bucket.get(key) ?? null,
      putOriginalObject: async (key: string, body: Buffer) => {
        assert.ok(key.startsWith("tints/"), key);
        if (!bucket.has(key)) bucket.set(key, body);
      },
      deleteDerivedPrefix: async (prefix: string) => {
        for (const key of [...bucket.keys()].filter((k) => k.startsWith(prefix))) bucket.delete(key);
        return 0;
      },
      putDerivedObject: async (key: string, body: Buffer) => {
        const hook = onPut;
        onPut = null;
        hook?.();
        assert.ok(derived(key), key);
        puts.push(key);
        bucket.set(key, body);
      },
    });
  });

  after(async () => {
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

  test("a run warms every planned size of every live file under the live key; deleted and video files are skipped", async () => {
    const batch = load<typeof import("./media-warm-batch")>("lib/media-warm-batch.ts");
    const { run, created } = await batch.startWarmRun({ startedBy: boss.email, lanes: 1 });
    assert.equal(created, true);
    const again = await batch.startWarmRun({ startedBy: boss.email });
    assert.equal(again.run.id, run.id, "a second start returns the running run");
    const now = Date.now();
    const slice = await batch.runWarmSlice(run.id, { stopClaimingAt: now + 120_000, hardStopAt: now + 120_000 });
    assert.equal(slice.more, false);
    const status = await batch.warmStatus(run.id);
    assert.ok(status);
    assert.equal(status.status, "done");
    assert.equal(status.files.total, 4, "every row that is not deleted (the video too: it is skipped)");
    assert.equal(status.files.done, 4);
    assert.equal(status.objects.failed, 0);
    assert.ok(status.objects.written > 40, `wrote ${status.objects.written}`);
    assert.equal(status.skipped.not_drawable, 1, "the video has nothing to warm yet");
    const { rows } = await admin.query<{ reason: string | null; status: string }>(
      `select status, reason from asset_library.media_warm_items where run_id = $1 and item_id = $2`,
      [run.id, ids.deleted],
    );
    assert.equal(rows.length, 0, "a deleted file is not listed");
    assert.equal(JSON.stringify(status).includes("originals/"), false, "no key leaves the server");

    // The live route reads exactly these keys: the grid picture, the guest mark, and a download size.
    const { mediaDeliveryFor } = load<typeof import("./media-delivery")>("lib/media-delivery.ts");
    const { presentForClient } = load<typeof import("./media-server")>("lib/media-server.ts");
    const { verifyMediaToken, mediaTokenKey } = load<typeof import("./media-token")>("lib/media-token.ts");
    const { parseDeliveryParts, parseCloudinaryChain, derivedObjectKey, sourceHash } = load<typeof import("./image-ops")>("lib/image-ops.ts");
    const { rows: [asset] } = await admin.query(
      `select id::text as id, cloudinary_public_id, cloudinary_url, filename, mime_type, status::text as status,
              original_storage, original_storage_path, original_bytes::text as original_bytes
         from asset_library.assets where id = $1`,
      [ids.photo],
    );
    const key = mediaTokenKey(process.env.MEDIA_SIGNING_SECRET)!;
    const media = mediaDeliveryFor({ backend: "r2", rows: [asset], key });
    for (const role of ["viewer", "guest"] as const) {
      const shown = presentForClient(role, asset, media);
      for (const variant of ["grid", "detail", "full"] as const) {
        const payload = verifyMediaToken(shown.media[variant].slice("/api/media/".length), key)!;
        const parts = parseDeliveryParts(payload.u)!;
        const job = parseCloudinaryChain(parts.chain, { mime: "image/jpeg", extension: parts.extension })!;
        const stored = derivedObjectKey(sourceHash(asset.original_storage_path), job);
        assert.equal(bucket.has(stored), true, `${role} ${variant} is warmed`);
      }
    }
    void viewer;
  });

  test("a second run writes nothing and reads no original: every size is already there", async () => {
    const batch = load<typeof import("./media-warm-batch")>("lib/media-warm-batch.ts");
    await batch.stopWarmRun();
    const before = puts.length;
    reads.length = 0;
    const { run } = await batch.startWarmRun({ startedBy: boss.email, lanes: 1 });
    const now = Date.now();
    await batch.runWarmSlice(run.id, { stopClaimingAt: now + 120_000, hardStopAt: now + 120_000 });
    const status = await batch.warmStatus(run.id);
    assert.equal(puts.length, before);
    assert.equal(reads.filter((key) => key.startsWith("originals/")).length, 0, "no original is read when every size is there (the PDF page count is remembered)");
    assert.equal(status?.objects.written, 0);
    assert.ok((status?.objects.already_there ?? 0) > 40);
  });

  test("time running out mid-file puts it back; the next pass finishes it and counts each size once", async () => {
    const batch = load<typeof import("./media-warm-batch")>("lib/media-warm-batch.ts");
    await batch.stopWarmRun();
    for (const key of [...bucket.keys()].filter((k) => k.startsWith("derived/"))) bucket.delete(key);
    const { run } = await batch.startWarmRun({ startedBy: boss.email, lanes: 1 });
    // Hard stop already passed: the first file with sizes is claimed, nothing is made, and it goes
    // back to the queue; the slice stops there instead of claiming it again.
    const first = await batch.runWarmSlice(run.id, { stopClaimingAt: Date.now() + 60_000, hardStopAt: Date.now() - 1 });
    assert.equal(first.more, true);
    const { rows } = await admin.query<{ status: string; attempts: number }>(
      `select status, attempts from asset_library.media_warm_items where run_id = $1 and attempts > 0 and status <> 'skipped'`,
      [run.id],
    );
    assert.deepEqual(rows, [{ status: "queued", attempts: 1 }]);
    const now = Date.now();
    await batch.runWarmSlice(run.id, { stopClaimingAt: now + 120_000, hardStopAt: now + 120_000 });
    const status = await batch.warmStatus(run.id);
    assert.equal(status?.status, "done");
    assert.equal(status?.objects.already_there, 0);
    assert.ok((status?.objects.written ?? 0) > 40, "each size counted once, as written");
  });

  test("a file deleted while it is warmed gets no more sizes", async () => {
    const batch = load<typeof import("./media-warm-batch")>("lib/media-warm-batch.ts");
    await batch.stopWarmRun();
    for (const key of [...bucket.keys()].filter((k) => k.startsWith("derived/"))) bucket.delete(key);
    const photo = await sharp({ create: { width: 320, height: 240, channels: 3, background: { r: 10, g: 140, b: 90 } } }).jpeg().toBuffer();
    const victim = await fileWithOriginal({ filename: "soon-gone.jpg", mime: "image/jpeg", bytes: photo });
    const { run } = await batch.startWarmRun({ startedBy: boss.email, lanes: 1 });
    // The delete lands during the first write: it waits for the write's row lock, then commits.
    let deleting: Promise<unknown> | null = null;
    const { rows: [{ key }] } = await admin.query<{ key: string }>(`select original_storage_path as key from asset_library.assets where id = $1`, [victim]);
    const { derivedPrefix } = load<typeof import("./image-ops")>("lib/image-ops.ts");
    const prefix = derivedPrefix(key);
    const putsBefore = puts.filter((k) => k.startsWith(prefix)).length;
    onPut = () => {
      deleting = purgeLikeADelete(victim);
    };
    const now = Date.now();
    await batch.runWarmSlice(run.id, { stopClaimingAt: now + 120_000, hardStopAt: now + 120_000 });
    await deleting;
    const written = puts.filter((k) => k.startsWith(prefix)).length - putsBefore;
    assert.equal(written, 1, "only the write already in flight when the delete came");
    const { rows: [item] } = await admin.query<{ status: string; reason: string | null }>(
      `select status, reason from asset_library.media_warm_items where run_id = $1 and item_id = $2`,
      [run.id, victim],
    );
    assert.deepEqual(item, { status: "skipped", reason: "deleted" });
  });

  test("two lanes starting together on a one-lane run: only one works; status starts nothing", async () => {
    const batch = load<typeof import("./media-warm-batch")>("lib/media-warm-batch.ts");
    await batch.stopWarmRun();
    for (const key of [...bucket.keys()].filter((k) => k.startsWith("derived/"))) bucket.delete(key);
    const { run } = await batch.startWarmRun({ startedBy: boss.email, lanes: 1 });
    const now = Date.now();
    const budget = { stopClaimingAt: now + 120_000, hardStopAt: now + 120_000 };
    const [a, b] = await Promise.all([batch.runWarmSlice(run.id, budget, { lane: true }), batch.runWarmSlice(run.id, budget, { lane: true })]);
    assert.equal([a, b].filter((slice) => slice.surplus).length, 1, "the second lane stops at its first claim");
    const control = load<typeof import("./media-warm-control")>("lib/media-warm-control.ts");
    const status = await control.warmControl({ action: "status", actorEmail: boss.email, origin: "http://127.0.0.1:9" });
    assert.ok(status.ok && !status.lanes_started, "status only reads");
  });

  test("a Branding kit: every swatch and size counted honestly; a second pass finds them all; a deleted file gets no more", async () => {
    const batch = load<typeof import("./media-warm-batch")>("lib/media-warm-batch.ts");
    await batch.stopWarmRun();
    const run = load<typeof import("./media-warm-run")>("lib/media-warm-run.ts");
    const logo = await sharp({ create: { width: 400, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: { create: { width: 300, height: 100, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }, left: 50, top: 50 }])
      .png()
      .toBuffer();
    const mono = await fileWithOriginal({ filename: "Alice Manor Black.png", mime: "image/png", bytes: logo });
    const kit = await seedKit(admin, "Facility · Alice Manor");
    await seedKitFile(admin, { kitId: kit, assetId: mono, label: "Black", position: 0, layout: null });
    const first = await run.warmKit(kit, Date.now() + 120_000);
    // Four colours at Original and four long edges, plus the file itself at the four long edges.
    assert.equal(first.jobs, 4 * 5 + 4);
    assert.equal(first.failed, 0);
    assert.equal(first.written, first.jobs, "a size the engine wrote counts as written (progress)");
    const second = await run.warmKit(kit, Date.now() + 120_000);
    assert.deepEqual({ written: second.written, existed: second.existed, failed: second.failed }, { written: 0, existed: second.jobs, failed: 0 });

    // The file is deleted during a kit write: that write lands, nothing after it does.
    for (const key of [...bucket.keys()].filter((k) => k.startsWith("derived/") || k.startsWith("tints/"))) bucket.delete(key);
    let deleting: Promise<unknown> | null = null;
    let putsWhenDeleted = -1;
    onPut = () => {
      // The delete waits for the write in flight (it holds the row lock while it writes).
      deleting = purgeLikeADelete(mono).then(() => {
        putsWhenDeleted = puts.length;
      });
    };
    const third = await run.warmKit(kit, Date.now() + 120_000);
    await deleting;
    assert.ok(putsWhenDeleted > 0);
    assert.equal(puts.length, putsWhenDeleted, "nothing is written once the delete has committed");
    // The write in flight lands (and is swept by the delete); the rest of that build and every
    // build after it is refused at its next write.
    assert.equal(third.written, 0);
    assert.equal(third.failed, third.jobs, "every build after the delete is refused");
  });

  test("every engine write passes the delete guard: a page view of a deleted file writes nothing", async () => {
    const photo = await sharp({ create: { width: 200, height: 150, channels: 3, background: { r: 90, g: 30, b: 160 } } }).jpeg().toBuffer();
    const id = await fileWithOriginal({ filename: "viewed.jpg", mime: "image/jpeg", bytes: photo });
    const engine = load<typeof import("./media-engine-server")>("lib/media-engine-server.ts");
    const { parseCloudinaryChain } = load<typeof import("./image-ops")>("lib/image-ops.ts");
    const { rows: [row] } = await admin.query<{ public_id: string }>(`select cloudinary_public_id as public_id from asset_library.assets where id = $1`, [id]);
    const source = (await engine.loadEngineSource(id, [row.public_id]))!;
    const job = parseCloudinaryChain("c_fill,w_120,h_90,f_jpg", { mime: "image/jpeg", extension: "jpg" })!;
    const made = await engine.openDerived(source, job);
    assert.equal(made.cache, "miss", "a live file's size is written as before");
    await purgeLikeADelete(id);
    const before = puts.length;
    const other = parseCloudinaryChain("c_fill,w_60,h_45,f_jpg", { mime: "image/jpeg", extension: "jpg" })!;
    const { FileDeletedError } = load<typeof import("./live-write")>("lib/live-write.ts");
    await assert.rejects(engine.openDerived(source, other), FileDeletedError);
    await assert.rejects(engine.derivedBytes(source, other), FileDeletedError);
    assert.equal(puts.length, before, "nothing is written for a deleted file, whoever asks");
  });

  test("a tint size is kept only while exactly its tint is still stored (checked under the delete guard)", async () => {
    const id = await fileWithOriginal({ filename: "Owner Black.png", mime: "image/png", bytes: await sharp({ create: { width: 40, height: 20, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer() });
    const engine = load<typeof import("./media-engine-server")>("lib/media-engine-server.ts");
    const { parseCloudinaryChain } = load<typeof import("./image-ops")>("lib/image-ops.ts");
    const tint = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="20"><rect width="40" height="20" fill="#ff6800"/></svg>');
    const job = parseCloudinaryChain("c_limit,w_20,h_20,f_png", { mime: "image/svg+xml", extension: "png" })!;
    const before = puts.length;
    // The tint is gone (a delete removed it, then failed and rolled back): the size is made, not kept.
    const gone = await engine.derivedFromBytes(tint, "image/svg+xml", job, null, id, async () => false);
    assert.ok(gone.bytes.length > 0);
    assert.equal(puts.length, before, "nothing is stored for a tint that is no longer kept");
    const kept = await engine.derivedFromBytes(tint, "image/svg+xml", job, null, id, async () => true);
    assert.equal(kept.cache, "miss");
    assert.equal(puts.length, before + 1, "stored while the tint is kept");
    const source = readFileSync(path.join(__dirname, "core-generate.ts"), "utf8");
    assert.match(source, /derivedFromBytes\(raster\.bytes, raster\.mime, job, raster\.kept \? null : NOT_STORED, raster\.owner, stillKept\)/);
    assert.match(source, /stored && stored\.equals\(bytes\)/);
    // Out of the later runs' totals.
    await purgeLikeADelete(id);
  });

  test("Stop: no lane claims anything once it has committed", async () => {
    const batch = load<typeof import("./media-warm-batch")>("lib/media-warm-batch.ts");
    await batch.stopWarmRun();
    const { run } = await batch.startWarmRun({ startedBy: boss.email, lanes: 2 });
    await batch.stopWarmRun(run.id);
    const now = Date.now();
    const slice = await batch.runWarmSlice(run.id, { stopClaimingAt: now + 60_000, hardStopAt: now + 60_000 }, { lane: true });
    assert.deepEqual(slice, { items: 0, more: false });
    const { rows } = await admin.query<{ n: number }>(`select count(*)::int as n from asset_library.media_warm_items where run_id = $1 and attempts > 0`, [run.id]);
    assert.equal(rows[0].n, 0);
  });

  test("a PDF whose page count could not be read is not saved as done; the next pass warms its pages", async () => {
    const batch = load<typeof import("./media-warm-batch")>("lib/media-warm-batch.ts");
    await batch.stopWarmRun();
    for (const key of [...bucket.keys()].filter((k) => k.startsWith("derived/"))) bucket.delete(key);
    const pdf = await fileWithOriginal({ filename: "fresh.pdf", mime: "application/pdf", bytes: multiPagePdf([["A"], ["B"]]) });
    const run = load<typeof import("./media-warm-run")>("lib/media-warm-run.ts");
    failNextPdfRead = true;
    const first = await run.warmFile(pdf, Date.now() + 120_000);
    assert.ok(first.failed >= 1, "the missing page count counts as a failure");
    const second = await run.warmFile(pdf, Date.now() + 120_000);
    assert.equal(second.failed, 0);
    assert.ok(second.jobs > first.jobs, "page 2's sizes are planned once the count is known");
  });

  test("only admins drive it from Settings; the lane route needs the secret", async () => {
    const control = load<Record<string, Handler>>("app/api/admin/media-warm/route.ts");
    harness.signInAs(viewer);
    assert.equal((await control.POST(jsonRequest("/api/admin/media-warm", "POST", { action: "status" }))).status, 403);
    harness.signInAs(boss);
    const res = await control.POST(jsonRequest("/api/admin/media-warm", "POST", { action: "status" }));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { status: { files: { total: number } } };
    assert.equal(body.status.files.total, 4);
    const lane = load<Record<string, Handler>>("app/api/admin/media-warm/run/route.ts");
    const refused = await lane.POST(new Request("http://localhost/api/admin/media-warm/run", { method: "POST", body: JSON.stringify({ run_id: randomUUID() }) }));
    assert.equal(refused.status, 401);
    harness.dropAfter();
  });
});
