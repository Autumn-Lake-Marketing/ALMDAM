/**
 * Cloudinary removal (Nov 17, 2026), PR A, on a database built from every migration: deleting a
 * file (the rejected-file cleanup and the admin delete) never calls Cloudinary, removes the R2
 * original with every engine copy of it and its Core tint sources, and is counted done whether
 * CLOUDINARY_* is set or not; a partial R2 failure is retried safely. /api/media never redirects
 * to Cloudinary, uploads are signed for R2 only, and the register step refuses the old flows.
 *
 * R2 is an in-memory fake (lib/r2.ts) and every network call to a Cloudinary host fails the test.
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres.
 */
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, params, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedUser, setSetting, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();
type Handler = (request: Request, context?: unknown) => Promise<Response>;

describe("Cloudinary removal: deletes, media, uploads", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let staff: SeedUser;
  let adminUser: SeedUser;
  /** Every object in the fake bucket. */
  const bucket = new Map<string, Buffer>();
  /** Keys whose next delete fails once (a partial failure). */
  const failNextDelete = new Set<string>();
  /** Runs once right after this key is deleted (something written between two sweeps). */
  const afterDelete = new Map<string, () => void | Promise<void>>();
  const cloudinaryCalls: string[] = [];
  const realFetch = globalThis.fetch;
  let ops: {
    derivedPrefix: (key: string) => string;
    derivedObjectKey: (source: string, job: unknown) => string;
    sourceHash: (key: string) => string;
    bytesSourceId: (mime: string, hex: string) => string;
  };

  before(async () => {
    db = await createTestDatabase("almdam_t_cloudinary_removal");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    staff = await seedUser(admin, "cora.contributor@autumnhc.net", "contributor");
    adminUser = await seedUser(admin, "ada.admin@autumnhc.net", "admin");
    // Cloudinary is "configured" but must never be reached.
    process.env.CLOUDINARY_CLOUD_NAME = "democloud";
    process.env.CLOUDINARY_API_KEY = "test-key";
    process.env.CLOUDINARY_API_SECRET = "test-secret";
    process.env.MEDIA_SIGNING_SECRET = "a-long-test-secret-for-media-links";
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (/cloudinary\.com/i.test(url)) {
        cloudinaryCalls.push(url);
        throw new Error("Cloudinary must never be called");
      }
      return realFetch(input, init);
    }) as typeof fetch;
    // The Cloudinary SDK is no longer installed (Nov 22, 2026), so nothing can call it; every
    // other way out (fetch to *.cloudinary.com) fails the test above.
    assert.throws(() => require.resolve("cloudinary"), /Cannot find module/);

    harness = installRouteHarness(db.appUrl);
    ops = load("lib/image-ops.ts");
    const r2 = load<Record<string, unknown>>("lib/r2.ts");
    const del = async (key: string) => {
      if (failNextDelete.delete(key)) throw Object.assign(new Error("R2 is down"), { name: "InternalError", $metadata: { httpStatusCode: 500 } });
      bucket.delete(key);
      const hook = afterDelete.get(key);
      afterDelete.delete(key);
      await hook?.();
    };
    const deletePrefix = async (prefix: string) => {
      let n = 0;
      for (const key of [...bucket.keys()].filter((k) => k.startsWith(prefix))) {
        await del(key);
        n++;
      }
      return n;
    };
    fakeModule("lib/r2.ts", {
      ...r2,
      r2Configured: () => true,
      deleteObject: async (key: string) => del(key),
      deleteDerivedPrefix: deletePrefix,
      getTintObject: async (key: string) => bucket.get(key) ?? null,
      deleteTintPrefix: async (prefix: string, derivedPrefixOf?: (key: string, bytes: Buffer) => string) => {
        let n = 0;
        for (const key of [...bucket.keys()].filter((k) => k.startsWith(prefix))) {
          if (derivedPrefixOf) n += await deletePrefix(derivedPrefixOf(key, bucket.get(key) as Buffer));
          await del(key);
          n++;
        }
        return n;
      },
      createMultipart: async () => "upload-" + randomUUID(),
      listParts: async () => [],
    });
    fakeModule("lib/originals.ts", { ...load<Record<string, unknown>>("lib/originals.ts"), r2OriginalsActive: async () => true });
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

  /** A file uploaded before the removal: a Cloudinary public id, its original in R2, engine sizes and tints made. */
  async function storedFile(status: "approved" | "rejected"): Promise<{ id: string; keys: string[] }> {
    const id = await seedAsset(admin, { status });
    const original = `originals/${id}/${randomUUID()}`;
    await admin.query(
      `update asset_library.assets set original_storage = 'r2', original_storage_path = $2,
              rejected_at = case when status = 'rejected' then now() - interval '40 days' else rejected_at end
        where id = $1`,
      [id, original],
    );
    await admin.query(`update asset_library.asset_versions set original_storage = 'r2', original_storage_path = $2 where asset_id = $1`, [id, original]);
    const derivedGrid = `${ops.derivedPrefix(original)}${"a".repeat(64)}.webp`;
    const derivedMark = `${ops.derivedPrefix(original)}${"b".repeat(64)}.jpg`;
    const tintBytes = Buffer.from(`<svg id="${id}"/>`);
    const tint = `tints/${id}/0123456789abcdef-ff6800.svg`;
    const tintSize = `${ops.derivedPrefix(ops.bytesSourceId("image/svg+xml", createHash("sha256").update(tintBytes).digest("hex")))}${"c".repeat(64)}.png`;
    for (const key of [original, derivedGrid, derivedMark, tintSize]) bucket.set(key, Buffer.from("x"));
    bucket.set(tint, tintBytes);
    return { id, keys: [original, derivedGrid, derivedMark, tint, tintSize] };
  }

  test("the rejected-file cleanup deletes the R2 original, every engine copy, and tints; done without Cloudinary", async () => {
    const { runRejectedFileCleanup } = load<{ runRejectedFileCleanup: () => Promise<{ purged: number; failed: number }> }>("lib/rejected-purge-db.ts");
    await setSetting(admin, "rejected_auto_delete_enabled", true);
    const file = await storedFile("rejected");
    const report = await runRejectedFileCleanup();
    assert.equal(report.failed, 0);
    assert.equal(report.purged, 1);
    for (const key of file.keys) assert.equal(bucket.has(key), false, `${key} is gone`);
    const { rows } = await admin.query<{ purged: boolean }>(`select purged_at is not null as purged from asset_library.assets where id = $1`, [file.id]);
    assert.equal(rows[0].purged, true);
    assert.deepEqual(cloudinaryCalls, [], "Cloudinary is never called");
  });

  test("a partial R2 failure is counted failed, not purged, and the next run finishes it", async () => {
    const { runRejectedFileCleanup } = load<{ runRejectedFileCleanup: () => Promise<{ purged: number; failed: number }> }>("lib/rejected-purge-db.ts");
    const file = await storedFile("rejected");
    failNextDelete.add(file.keys[0]);
    const first = await runRejectedFileCleanup();
    assert.equal(first.failed, 1);
    const { rows } = await admin.query<{ purged: boolean }>(`select purged_at is not null as purged from asset_library.assets where id = $1`, [file.id]);
    assert.equal(rows[0].purged, false, "not marked deleted while the original is still there");
    assert.equal(bucket.has(file.keys[0]), true);
    const second = await runRejectedFileCleanup();
    assert.equal(second.purged, 1);
    for (const key of file.keys) assert.equal(bucket.has(key), false, `${key} is gone`);
    assert.deepEqual(cloudinaryCalls, []);
  });

  test("a size made after the first sweep is removed by the last one; if that sweep fails the file is not marked deleted", async () => {
    const { runRejectedFileCleanup } = load<{ runRejectedFileCleanup: () => Promise<{ purged: number; failed: number }> }>("lib/rejected-purge-db.ts");
    const { deleteAssetStoredCopies } = load<{
      deleteAssetStoredCopies: (id: string, actor: { id: string | null; email: string }) => Promise<{ ok: boolean; status?: string; reason?: string }>;
    }>("lib/asset-delete.ts");
    const purged = async (id: string) =>
      (await admin.query<{ purged: boolean }>(`select purged_at is not null as purged from asset_library.assets where id = $1`, [id])).rows[0].purged;
    for (const via of ["cleanup", "admin"] as const) {
      const file = await storedFile(via === "cleanup" ? "rejected" : "approved");
      const late = `${ops.derivedPrefix(file.keys[0])}${"d".repeat(64)}.webp`;
      // A page view or the warm-up writes a size after the first sweep, and the last sweep fails once.
      afterDelete.set(file.keys[0], () => {
        bucket.set(late, Buffer.from("late"));
        failNextDelete.add(late);
      });
      if (via === "cleanup") assert.equal((await runRejectedFileCleanup()).failed, 1);
      else assert.equal((await deleteAssetStoredCopies(file.id, { id: adminUser.id, email: adminUser.email })).ok, false);
      assert.equal(await purged(file.id), false, `${via}: not marked deleted while a copy is left`);
      assert.equal(bucket.has(late), true);
      if (via === "cleanup") assert.equal((await runRejectedFileCleanup()).purged, 1);
      else assert.equal((await deleteAssetStoredCopies(file.id, { id: adminUser.id, email: adminUser.email })).ok, true);
      assert.equal(await purged(file.id), true, `${via}: the next try finishes`);
      assert.equal(bucket.has(late), false, `${via}: the late size is gone`);
    }
    assert.deepEqual(cloudinaryCalls, []);
  });

  test("a swatch size made from a kept tint between the first sweep and the mark is still found and removed", async () => {
    const { runRejectedFileCleanup } = load<{ runRejectedFileCleanup: () => Promise<{ purged: number; failed: number }> }>("lib/rejected-purge-db.ts");
    const { deleteAssetStoredCopies } = load<{
      deleteAssetStoredCopies: (id: string, actor: { id: string | null; email: string }) => Promise<{ ok: boolean; status?: string; reason?: string }>;
    }>("lib/asset-delete.ts");
    for (const via of ["cleanup", "admin"] as const) {
      const file = await storedFile(via === "cleanup" ? "rejected" : "approved");
      const tintBytes = bucket.get(file.keys[3]) as Buffer;
      const swatchPrefix = ops.derivedPrefix(ops.bytesSourceId("image/svg+xml", createHash("sha256").update(tintBytes).digest("hex")));
      const late = `${swatchPrefix}${"e".repeat(64)}.png`;
      // Written in the real gap (after the first pass deleted the original, while the tint is
      // still stored and the file not yet marked): the last sweep finds it by hashing the tint.
      const gap = `${swatchPrefix}${"f".repeat(64)}.png`;
      afterDelete.set(file.keys[0], () => {
        assert.equal(bucket.has(file.keys[3]), true, `${via}: the tint source is still there after the first pass`);
        bucket.set(gap, Buffer.from("swatch"));
      });
      // A Branding download that read the tint earlier writes its size right after the tint source
      // is deleted, through the delete guard (lib/live-write.ts): only while it can share the row
      // and the file is not deleted. Under the delete's own lock (the last sweep) it is refused.
      afterDelete.set(file.keys[3], async () => {
        const client = await admin.connect();
        try {
          await client.query("begin");
          const { rows } = await client.query<{ purged: boolean }>(
            `select purged_at is not null as purged from asset_library.assets where id = $1 for key share nowait`,
            [file.id],
          );
          if (!rows[0].purged) bucket.set(late, Buffer.from("swatch"));
          await client.query("commit");
        } catch {
          await client.query("rollback").catch(() => undefined);
        } finally {
          client.release();
        }
      });
      if (via === "cleanup") assert.equal((await runRejectedFileCleanup()).purged, 1);
      else assert.equal((await deleteAssetStoredCopies(file.id, { id: adminUser.id, email: adminUser.email })).ok, true);
      assert.equal(bucket.has(late), false, `${via}: the late swatch size is gone`);
      assert.equal(bucket.has(gap), false, `${via}: the swatch size written in the gap is gone`);
      for (const key of file.keys) assert.equal(bucket.has(key), false, `${via}: ${key} is gone`);
    }
  });

  test("the admin delete removes every R2 copy and is done with Cloudinary configured or not", async () => {
    const { deleteAssetStoredCopies } = load<{
      deleteAssetStoredCopies: (id: string, actor: { id: string | null; email: string }) => Promise<{ ok: boolean; status?: string; reason?: string }>;
    }>("lib/asset-delete.ts");
    for (const configured of [true, false]) {
      if (!configured) delete process.env.CLOUDINARY_API_SECRET;
      const file = await storedFile("approved");
      const out = await deleteAssetStoredCopies(file.id, { id: adminUser.id, email: adminUser.email });
      assert.deepEqual(out, { ok: true, status: "archived" }, `Cloudinary configured: ${configured}`);
      for (const key of file.keys) assert.equal(bucket.has(key), false, `${key} is gone`);
      process.env.CLOUDINARY_API_SECRET = "test-secret";
    }
    assert.deepEqual(cloudinaryCalls, []);
  });

  test("/api/media: a file the engine cannot draw gets the placeholder, never a Cloudinary redirect", async () => {
    const { mediaSigningKey } = load<{ mediaSigningKey: () => Buffer }>("lib/media-delivery.ts");
    const { makeMediaPayload, signMediaToken } = load<{
      makeMediaPayload: (input: Record<string, unknown>) => unknown;
      signMediaToken: (payload: unknown, key: Buffer) => string;
    }>("lib/media-token.ts");
    const id = await seedAsset(admin, { filename: "layers.psd", mimeType: "image/vnd.adobe.photoshop" });
    const original = `originals/${id}/${randomUUID()}`;
    await admin.query(`update asset_library.assets set original_storage = 'r2', original_storage_path = $2 where id = $1`, [id, original]);
    await admin.query(`update asset_library.asset_versions set original_storage = 'r2', original_storage_path = $2 where asset_id = $1`, [id, original]);
    const url = `https://res.cloudinary.com/demo/image/upload/t_almdam_grid/asset-library/unassigned/${id}.jpg`;
    const token = signMediaToken(makeMediaPayload({ assetId: id, url, audience: { kind: "role", role: "admin" }, expiresAt: Math.floor(Date.now() / 1000) + 600 }), mediaSigningKey());
    const route = load<Record<string, Handler>>("app/api/media/[token]/route.ts");
    const res = await route.GET(new Request(`http://localhost/api/media/${token}`), params({ token }));
    assert.equal(res.status, 410);
    assert.equal(res.headers.get("location"), null);
    assert.equal(res.headers.get("content-type"), "image/png");
    assert.deepEqual(cloudinaryCalls, []);
  });

  test("fetchMedia never fetches a delivery URL the engine cannot make", async () => {
    const { fetchMedia } = load<{ fetchMedia: (media: unknown, url: string, ref: unknown) => Promise<Response> }>("lib/media-fetch.ts");
    const { mediaDeliveryFor } = load<{ mediaDeliveryFor: (input: unknown) => unknown }>("lib/media-delivery.ts");
    const id = randomUUID();
    const url = `https://res.cloudinary.com/demo/video/upload/asset-library/unassigned/${id}.mp4`;
    for (const backend of ["r2", "cloudinary"]) {
      const res = await fetchMedia(mediaDeliveryFor({ backend, rows: [], key: Buffer.alloc(32, 1) }), url, { assetId: id, mime: "video/mp4" });
      assert.equal(res.status, 404, backend);
      // A Cloudinary URL the delivery parser does not know is not fetched either.
      const odd = await fetchMedia(mediaDeliveryFor({ backend, rows: [], key: Buffer.alloc(32, 1) }), "https://res.cloudinary.com/demo/image/private/s--x--/a", { assetId: id, mime: "image/jpeg" });
      assert.equal(odd.status, 404, `${backend} odd`);
    }
    assert.deepEqual(cloudinaryCalls, []);
  });

  test("POST /api/upload/sign gives an R2 slot for every file and no Cloudinary signature", async () => {
    const route = load<Record<string, Handler>>("app/api/upload/sign/route.ts");
    harness.signInAs(staff);
    const res = await route.POST(
      jsonRequest("/api/upload/sign", "POST", { count: 3, mimes: ["image/jpeg", "video/mp4", "image/vnd.adobe.photoshop"], sizes: [1000, 50_000_000, 2000] }),
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown> & { uploads: Record<string, unknown>[] };
    assert.equal(body.uploads.length, 3);
    for (const slot of body.uploads) {
      assert.deepEqual(Object.keys(slot).sort(), ["original", "public_id"]);
      assert.equal((slot.original as { storage: string }).storage, "r2");
    }
    assert.equal("api_key" in body || "cloud_name" in body || "signature" in body, false);
    assert.doesNotMatch(JSON.stringify(body), /cloudinary/i);
  });

  test("register refuses the old Cloudinary and Supabase flows; new files are r2/ or storage-only/", async () => {
    const { verifyUploadedAsset, OLD_UPLOAD_FLOW } = load<{
      verifyUploadedAsset: (input: Record<string, unknown>) => Promise<unknown>;
      OLD_UPLOAD_FLOW: string;
    }>("lib/upload-register.ts");
    const base = { mimeType: "image/jpeg", clientHex: "0".repeat(64), originalWidth: null, originalHeight: null, maxBytes: 1e9, strictMime: false };
    const slot = randomUUID();
    await assert.rejects(
      verifyUploadedAsset({ ...base, publicId: `asset-library/unassigned/${slot}`, url: `https://res.cloudinary.com/democloud/image/upload/asset-library/unassigned/${slot}.jpg`, originalPath: null }),
      { message: OLD_UPLOAD_FLOW },
    );
    await assert.rejects(verifyUploadedAsset({ ...base, publicId: "", url: "", originalPath: `originals/${slot}/x.jpg`, originalStorage: "supabase" }), {
      message: OLD_UPLOAD_FLOW,
    });
    await assert.rejects(
      verifyUploadedAsset({
        ...base,
        publicId: `asset-library/unassigned/${slot}`,
        url: "https://res.cloudinary.com/x",
        originalPath: `originals/${slot}/${randomUUID()}`,
        originalStorage: "r2",
      }),
      { message: OLD_UPLOAD_FLOW },
      "an R2 upload that also claims a Cloudinary copy",
    );
    const { intakeIdentity } = load<{ intakeIdentity: (input: Record<string, unknown>) => { publicId: string; url: string } }>("lib/original-intake.ts");
    assert.match(intakeIdentity({ slotId: slot, filename: "a.jpg", mime: "image/jpeg", size: 1000 }).publicId, /^r2\//);
    for (const [mime, size] of [["image/vnd.adobe.photoshop", 1000], ["image/heic", 1000], ["image/jpeg", 200 * 1024 * 1024]] as const) {
      assert.deepEqual(intakeIdentity({ slotId: slot, filename: "f", mime, size }), { publicId: `storage-only/${slot}`, url: "" }, `${mime} ${size}`);
    }
    // Videos of any size are r2/ with a video transform key (Cloudinary removal, part C): played from R2.
    for (const size of [1000, 60 * 1024 * 1024 * 1024]) {
      const video = intakeIdentity({ slotId: slot, filename: "clip.MOV", mime: "video/quicktime", size });
      assert.equal(video.publicId, `r2/${slot}`);
      assert.match(video.url, new RegExp(`/video/upload/r2/${slot}\\.mov$`));
    }
    assert.deepEqual(cloudinaryCalls, []);
  });
});
