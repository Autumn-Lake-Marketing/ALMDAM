/**
 * Dropbox import in the background (Nov 9, 2026), called directly (no browser): the import route,
 * the background runs, retry, and the progress list, with real permission checks and real SQL on a
 * database built from every migration (lib/test-support/pg-harness.ts). Faked: sign-in plumbing and
 * Next's request helpers (lib/test-support/route-harness.ts), Dropbox itself (a fake `fetch` for
 * dl.dropboxusercontent.com and the Dropbox API), and the byte storage (`intakeBuffer`: no
 * Cloudinary or R2 upload).
 *
 * What these prove:
 *   - The "Family Fun Day" bug: the form's descriptive tags, Creators, facilities, Uploaded by, and
 *     expiry land on every Dropbox-imported Pending file, on the background path and on the
 *     in-request path (before the migration / without CRON_SECRET).
 *   - Each Dropbox file is downloaded once: the check step reads metadata only.
 *   - The import answers before any download; a few lanes (never one per file) do the work, and no
 *     more than DROPBOX_MAX_ACTIVE_JOBS files are copied at once.
 *   - A re-pick of the same selection skips files already in ALMDAM (by Dropbox content hash
 *     without downloading, or by SHA-256 after the one download); "Upload anyway" keeps one.
 *   - Retry: a failed file gets a fresh temporary link and imports.
 *   - More than 50 files is fine; more than DROPBOX_MAX_FILES is refused with a plain sentence.
 *   - The migration runs twice.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, params, type RouteHarness } from "./test-support/route-harness";
import { seedUser, type SeedUser } from "./test-support/seed";
import { dropboxContentHash } from "./dropbox-content-hash";
import { DROPBOX_MAX_ACTIVE_JOBS, DROPBOX_IMPORT_LANES, duplicateDecision } from "./dropbox-import-rules";

const skip = dbSkipReason();

type Handler = (request: Request, context?: unknown) => Promise<Response>;
type Work = (input?: { jobId?: string | null; budgetMs?: number }) => Promise<{ continueJob: string | null; more: boolean }>;

describe("Dropbox import in the background: direct calls", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let importRoute: { POST: Handler };
  let runRoute: { POST: Handler };
  let jobsRoute: { GET: Handler };
  let retryRoute: { POST: Handler };
  let runDropboxWork: Work;
  let users: { contributor: SeedUser; studio: SeedUser };
  let facilityId = "";
  const realFetch = globalThis.fetch;

  // A tiny Dropbox: one Chooser direct link per file, plus ids for the API.
  const store = new Map<string, { name: string; bytes: Buffer; id: string }>();
  const downloads = new Map<string, number>();
  const broken = new Set<string>();
  let laneTriggers = 0;
  let metadataCalls = 0;
  let stored = 0;

  function addFile(name: string, size = 2000): { key: string; id: string; name: string; link: string; bytes: number } {
    const id = `id:${randomUUID().slice(0, 12)}`;
    const link = `https://dl.dropboxusercontent.com/s/${randomUUID().slice(0, 8)}/${encodeURIComponent(name)}`;
    const bytes = Buffer.alloc(size, 0);
    bytes.write(`${name}:${randomUUID()}`);
    store.set(link, { name, bytes, id });
    return { key: id, id, name, link, bytes: size };
  }

  function byId(id: string) {
    for (const [link, file] of store) if (file.id === id) return { link, ...file };
    return null;
  }

  async function fakeFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://dl.dropboxusercontent.com/")) {
      downloads.set(url, (downloads.get(url) ?? 0) + 1);
      const file = store.get(url);
      if (!file || broken.has(url)) return new Response("gone", { status: 404 });
      return new Response(new Uint8Array(file.bytes), { headers: { "content-type": "application/octet-stream", "content-length": String(file.bytes.length) } });
    }
    if (url === "https://api.dropboxapi.com/2/users/get_current_account") {
      return Response.json({ root_info: { ".tag": "user", root_namespace_id: "1", home_namespace_id: "1" } });
    }
    if (url === "https://api.dropboxapi.com/2/files/get_metadata" || url === "https://api.dropboxapi.com/2/files/get_temporary_link") {
      metadataCalls += 1;
      const { path: id } = JSON.parse(String(init?.body ?? "{}")) as { path: string };
      const file = byId(id);
      if (!file) return Response.json({ error_summary: "path/not_found/" }, { status: 409 });
      const meta = { ".tag": "file", name: file.name, size: file.bytes.length, content_hash: dropboxContentHash(file.bytes) };
      if (url.endsWith("get_metadata")) return Response.json(meta);
      // A fresh link to the same bytes (a retry after the first link stopped working).
      const fresh = `${file.link}?fresh=${randomUUID().slice(0, 6)}`;
      store.set(fresh, { name: file.name, bytes: file.bytes, id: `${file.id}-fresh` });
      return Response.json({ link: fresh, metadata: meta });
    }
    if (url.endsWith("/api/dropbox/r2-jobs/run")) {
      laneTriggers += 1;
      return new Response(null, { status: 202 });
    }
    return realFetch(input as RequestInfo, init);
  }

  async function call(handler: Handler, url: string, body: unknown): Promise<{ status: number; json: Record<string, unknown> }> {
    const res = await handler(jsonRequest(url, "POST", body));
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status, json };
  }

  /** The Upload page's two calls: the metadata check, then the import with the form's values. */
  async function pickAndImport(files: ReturnType<typeof addFile>[], form: Record<string, unknown>) {
    const checked = await call(importRoute.POST, "/api/upload/dropbox", { mode: "check", files });
    assert.equal(checked.status, 200, JSON.stringify(checked.json));
    const rows = checked.json.files as { key: string; bytes: number | null; match?: { kind: "hash" | "filename"; file_size_bytes: number } }[];
    const skipKeys = rows.filter((row) => duplicateDecision(row, row.match) === "skip").map((row) => row.key);
    const imported = await call(importRoute.POST, "/api/upload/dropbox", { mode: "import", files, skip: skipKeys, ...form });
    return { checked: rows, skipKeys, imported };
  }

  async function drain(): Promise<void> {
    for (let i = 0; i < 10; i += 1) {
      const result = await runDropboxWork({ budgetMs: 200_000 });
      harness.dropAfter();
      if (!result.more && !result.continueJob) return;
    }
  }

  async function assetFor(filename: string) {
    const rows = await adminQuery<{ id: string; status: string; source: string; uploaded_by: string | null; expiry_action: string; expires_at: string | null }>(
      db.adminUrl,
      `select id::text as id, status::text as status, source::text as source, uploaded_by, expiry_action, expires_at::text as expires_at
         from asset_library.assets where filename = $1 order by created_at`,
      [filename],
    );
    return rows;
  }

  async function tagsOf(assetId: string): Promise<string[]> {
    const rows = await adminQuery<{ name: string }>(
      db.adminUrl,
      `select t.name from asset_library.asset_descriptive_tags adt join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
        where adt.asset_id = $1 order by lower(t.name)`,
      [assetId],
    );
    return rows.map((row) => row.name);
  }

  async function creatorsOf(assetId: string) {
    return adminQuery<{ name: string; user_id: string | null }>(
      db.adminUrl,
      `select name, user_id::text as user_id from asset_library.asset_creators where asset_id = $1 order by position`,
      [assetId],
    );
  }

  async function facilitiesOf(assetId: string): Promise<string[]> {
    const rows = await adminQuery<{ facility_id: string }>(
      db.adminUrl,
      `select facility_id::text as facility_id from asset_library.asset_facilities where asset_id = $1`,
      [assetId],
    );
    return rows.map((row) => row.facility_id);
  }

  const familyForm = () => ({
    facility_ids: [facilityId],
    uploaded_by: "Ari W",
    // What the Upload page sends: chips plus the half-typed tag, as one comma list.
    tags: "Family Fun Day,Summer 2026",
    creators: [{ name: "Studio North" }, { user_id: users.studio.id, name: "Sam Studio" }],
    expires_on: "2027-01-31",
    expiry_action: "archive",
  });

  async function assertFamilyFunDay(filename: string) {
    const [asset] = await assetFor(filename);
    assert.ok(asset, `${filename} was imported`);
    assert.equal(asset.status, "pending");
    assert.equal(asset.source, "dropbox");
    assert.match(asset.uploaded_by ?? "", /Ari W/);
    assert.equal(asset.expiry_action, "archive");
    assert.ok(asset.expires_at?.startsWith("2027-01-31"));
    assert.deepEqual(await tagsOf(asset.id), ["Family Fun Day", "Summer 2026"]);
    const creators = await creatorsOf(asset.id);
    assert.deepEqual(
      creators.map((c) => [c.name, c.user_id]),
      [
        ["Studio North", null],
        ["Sam Studio", users.studio.id],
      ],
    );
    assert.deepEqual(await facilitiesOf(asset.id), [facilityId]);
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_dropbox_import");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    users = {
      contributor: await seedUser(admin, "cory.contributor@autumnlakemarketing.com", "contributor"),
      studio: await seedUser(admin, "sam.studio@autumnlakemarketing.com", "contributor"),
    };
    await admin.query(`update asset_library.app_users set display_name = 'Sam Studio' where id = $1`, [users.studio.id]);
    const [facility] = (await admin.query<{ id: string }>(`select id::text as id from asset_library.facilities order by name limit 1`)).rows;
    facilityId = facility.id;

    process.env.CRON_SECRET = "test-cron-secret-for-dropbox-import";
    process.env.DROPBOX_ACCESS_TOKEN = "dropbox-test-token";
    process.env.CLOUDINARY_CLOUD_NAME ||= "demo";
    process.env.CLOUDINARY_API_KEY ||= "key";
    process.env.CLOUDINARY_API_SECRET ||= "secret";
    globalThis.fetch = fakeFetch as typeof fetch;

    harness = installRouteHarness(db.appUrl);
    const intake = load<Record<string, unknown>>("lib/original-intake.ts");
    fakeModule("lib/original-intake.ts", {
      ...intake,
      // Stores nothing: the test is about the rows ALMDAM writes, not Cloudinary or R2.
      intakeBuffer: async (_state: unknown, input: { slotId: string; bytes: Buffer }) => {
        stored += 1;
        return {
          cloudinaryPublicId: `asset-library/test/${input.slotId}`,
          cloudinaryUrl: `https://res.cloudinary.com/demo/image/upload/v1/asset-library/test/${input.slotId}.jpg`,
          width: 10,
          height: 10,
          hasAlpha: false,
          original: null,
        };
      },
    });
    importRoute = load("app/api/upload/dropbox/route.ts");
    runRoute = load("app/api/dropbox/r2-jobs/run/route.ts");
    jobsRoute = load("app/api/dropbox/r2-jobs/route.ts");
    retryRoute = load("app/api/dropbox/r2-jobs/[id]/retry/route.ts");
    ({ runDropboxWork } = load<{ runDropboxWork: Work }>("lib/dropbox-r2-jobs.ts"));
  });

  beforeEach(() => {
    harness.signInAs(users.contributor);
    process.env.CRON_SECRET = "test-cron-secret-for-dropbox-import";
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

  test("the migration is safe to run twice", async () => {
    const sql = readFileSync(path.join(__dirname, "..", "supabase", "migrations", "20261109120000_dropbox_import_jobs.sql"), "utf8");
    await admin.query(sql);
    await admin.query(sql);
    const cols = await adminQuery<{ column_name: string }>(
      db.adminUrl,
      `select column_name from information_schema.columns
        where table_schema = 'asset_library' and table_name = 'dropbox_r2_jobs'
          and column_name in ('kind', 'dropbox_content_hash', 'allow_duplicate', 'duplicate_of') order by 1`,
    );
    assert.deepEqual(cols.map((c) => c.column_name), ["allow_duplicate", "dropbox_content_hash", "duplicate_of", "kind"]);
  });

  test("background: the import answers before any download, then tags and Creators land on every file", async () => {
    const files = ["fun-day-01.jpg", "fun-day-02.jpg", "fun-day-03.jpg"].map((name) => addFile(name));
    const before = stored;
    const { checked, imported } = await pickAndImport(files, familyForm());
    // The check read metadata only: nothing was downloaded, nothing stored.
    assert.equal(checked.length, 3);
    for (const file of files) assert.equal(downloads.get(file.link) ?? 0, 0);
    assert.equal(imported.status, 200, JSON.stringify(imported.json));
    assert.equal(imported.json.background, true);
    assert.equal(imported.json.jobs, 3, JSON.stringify(imported.json));
    assert.equal(stored, before, "the request itself stores nothing");
    for (const file of files) assert.equal(downloads.get(file.link) ?? 0, 0, "the request itself downloads nothing");

    // The jobs carry the form.
    const jobs = await adminQuery<{ kind: string; tags: string[]; creators: unknown; facility_ids: string[] }>(
      db.adminUrl,
      `select kind, tags, creators, facility_ids::text[] as facility_ids from asset_library.dropbox_r2_jobs
        where upload_batch_id = $1::uuid`,
      [imported.json.batch_id],
    );
    assert.equal(jobs.length, 3);
    for (const job of jobs) {
      assert.equal(job.kind, "direct");
      assert.deepEqual(job.tags, ["Family Fun Day", "Summer 2026"]);
      assert.deepEqual(job.facility_ids, [facilityId]);
      assert.ok(Array.isArray(job.creators) && job.creators.length === 2);
    }

    // A few lanes start, not one run per file; the import request works as one lane itself.
    laneTriggers = 0;
    await harness.flushAfter();
    assert.ok(laneTriggers >= 1 && laneTriggers < DROPBOX_IMPORT_LANES, `lanes started: ${laneTriggers}`);

    await drain();
    for (const file of files) {
      assert.equal(downloads.get(file.link), 1, `${file.name} downloaded once`);
      await assertFamilyFunDay(file.name);
    }
  });

  test("the progress list shows each file, done", async () => {
    const res = await jobsRoute.GET(jsonRequest("/api/dropbox/r2-jobs", "GET"));
    harness.dropAfter();
    const json = (await res.json()) as { jobs: { filename: string; status: string; kind: string; asset_id: string | null }[] };
    const mine = json.jobs.filter((job) => job.filename.startsWith("fun-day-"));
    assert.equal(mine.length, 3);
    for (const job of mine) {
      assert.equal(job.status, "done");
      assert.equal(job.kind, "direct");
      assert.ok(job.asset_id);
    }
  });

  test("a re-pick of the same files skips them: by Dropbox content hash, without downloading", async () => {
    const before = await adminQuery<{ n: string }>(db.adminUrl, `select count(*)::text as n from asset_library.assets`);
    const again = [...store.entries()]
      .filter(([, file]) => file.name.startsWith("fun-day-") && !file.id.endsWith("-fresh"))
      .map(([link, file]) => ({ key: file.id, id: file.id, name: file.name, link, bytes: file.bytes.length }));
    assert.equal(again.length, 3);
    const { checked, skipKeys, imported } = await pickAndImport(again, familyForm());
    assert.deepEqual(checked.map((row) => row.match?.kind), ["hash", "hash", "hash"]);
    assert.equal(skipKeys.length, 3);
    assert.equal(imported.json.jobs, 0);
    for (const file of again) assert.equal(downloads.get(file.link), 1, "not downloaded again");
    const afterCount = await adminQuery<{ n: string }>(db.adminUrl, `select count(*)::text as n from asset_library.assets`);
    assert.equal(afterCount[0].n, before[0].n);
  });

  test("a re-pick without a Dropbox id (no content hash) is downloaded once and skipped there; Upload anyway keeps it", async () => {
    const original = addFile("fun-day-copy.jpg");
    await pickAndImport([original], familyForm());
    await harness.flushAfter();
    await drain();
    const [first] = await assetFor("fun-day-copy.jpg");
    assert.ok(first);
    // The same bytes behind a Chooser link only: same name and size → imported and checked after the download.
    const link = `https://dl.dropboxusercontent.com/s/again/fun-day-copy.jpg`;
    store.set(link, { name: "fun-day-copy.jpg", bytes: store.get(original.link)!.bytes, id: "no-id" });
    const relink = { key: link, id: null, name: "fun-day-copy.jpg", link, bytes: original.bytes };
    const { checked, imported } = await pickAndImport([relink as never], familyForm());
    assert.equal(checked[0].match?.kind, "filename");
    assert.equal(duplicateDecision(checked[0], checked[0].match), "recheck");
    assert.equal(imported.json.jobs, 1);
    await harness.flushAfter();
    await drain();
    assert.equal(downloads.get(link), 1);
    assert.equal((await assetFor("fun-day-copy.jpg")).length, 1, "skipped: same bytes");
    const [skipped] = await adminQuery<{ id: string; status: string; duplicate_of: string }>(
      db.adminUrl,
      `select id::text as id, status, duplicate_of::text as duplicate_of from asset_library.dropbox_r2_jobs where upload_batch_id = $1::uuid`,
      [imported.json.batch_id],
    );
    assert.equal(skipped.status, "skipped");
    assert.equal(skipped.duplicate_of, first.id);

    // Import anyway: the person wants a second copy.
    const res = await retryRoute.POST(jsonRequest(`/api/dropbox/r2-jobs/${skipped.id}/retry`, "POST", { allow_duplicate: true }), params({ id: skipped.id }));
    assert.equal(res.status, 200, await res.clone().text());
    harness.dropAfter();
    await drain();
    assert.equal((await assetFor("fun-day-copy.jpg")).length, 2);
  });

  test("Retry: a file whose link stopped working fails, then imports with a fresh temporary link", async () => {
    const file = addFile("fun-day-retry.jpg");
    broken.add(file.link);
    const { imported } = await pickAndImport([file], familyForm());
    assert.equal(imported.json.jobs, 1);
    await harness.flushAfter();
    await drain();
    const [job] = await adminQuery<{ id: string; status: string; error: string | null }>(
      db.adminUrl,
      `select id::text as id, status, error from asset_library.dropbox_r2_jobs where upload_batch_id = $1::uuid`,
      [imported.json.batch_id],
    );
    assert.equal(job.status, "failed");
    assert.match(job.error ?? "", /Select Retry/);
    assert.equal((await assetFor("fun-day-retry.jpg")).length, 0);

    const res = await retryRoute.POST(jsonRequest(`/api/dropbox/r2-jobs/${job.id}/retry`, "POST", {}), params({ id: job.id }));
    assert.equal(res.status, 200, await res.clone().text());
    harness.dropAfter();
    await drain();
    await assertFamilyFunDay("fun-day-retry.jpg");
  });

  test("no more than DROPBOX_MAX_ACTIVE_JOBS files copy at once", async () => {
    const busy: string[] = [];
    for (let i = 0; i < DROPBOX_MAX_ACTIVE_JOBS; i += 1) {
      const [row] = (
        await admin.query<{ id: string }>(
          `insert into asset_library.dropbox_r2_jobs (kind, created_by_email, filename, mime_type, size_bytes, asset_id, part_size, status, lease_until)
           values ('direct', 'someone@autumnhc.net', 'busy.jpg', 'image/jpeg', 10, gen_random_uuid(), 10, 'running', now() + interval '2 minutes')
           returning id::text as id`,
        )
      ).rows;
      busy.push(row.id);
    }
    const file = addFile("fun-day-wait.jpg");
    const { imported } = await pickAndImport([file], familyForm());
    assert.equal(imported.json.jobs, 1);
    harness.dropAfter();
    await runDropboxWork({ budgetMs: 200_000 });
    harness.dropAfter();
    assert.equal(downloads.get(file.link) ?? 0, 0, "waits while the cap is reached");
    await admin.query(`update asset_library.dropbox_r2_jobs set status = 'failed', lease_until = null where id = any($1::uuid[])`, [busy]);
    await drain();
    assert.equal(downloads.get(file.link), 1);
    await assertFamilyFunDay("fun-day-wait.jpg");
  });

  test("the run route needs the cron secret and takes lane runs", async () => {
    const refused = await runRoute.POST(jsonRequest("/api/dropbox/r2-jobs/run", "POST", { lane: true }));
    assert.equal(refused.status, 401);
    const ok = await runRoute.POST(
      jsonRequest("/api/dropbox/r2-jobs/run", "POST", { lane: true }, { authorization: `Bearer ${process.env.CRON_SECRET}` }),
    );
    assert.equal(ok.status, 202);
    await harness.flushAfter();
  });

  test("more than 50 files is fine; more than the cap is refused in plain words", async () => {
    const many = Array.from({ length: 60 }, (_, i) => ({ key: `name:${i}`, name: `bulk-${i}.jpg`, link: `https://dl.dropboxusercontent.com/s/b/${i}.jpg`, bytes: 10 }));
    const ok = await call(importRoute.POST, "/api/upload/dropbox", { mode: "check", files: many });
    assert.equal(ok.status, 200);
    assert.equal((ok.json.files as unknown[]).length, 60);
    const tooMany = Array.from({ length: 1001 }, (_, i) => ({ name: `x-${i}.jpg`, link: `https://dl.dropboxusercontent.com/s/x/${i}.jpg`, bytes: 10 }));
    const refused = await call(importRoute.POST, "/api/upload/dropbox", { mode: "check", files: tooMany });
    assert.equal(refused.status, 400);
    assert.match(String(refused.json.error), /at most 1,000 files/);
  });

  test("in-request path (no CRON_SECRET): each file downloaded once, tags and Creators on every file", async () => {
    delete process.env.CRON_SECRET;
    const files = ["inline-01.jpg", "inline-02.jpg"].map((name) => addFile(name));
    const { imported } = await pickAndImport(files, familyForm());
    harness.dropAfter();
    assert.equal(imported.status, 200, JSON.stringify(imported.json));
    assert.equal(imported.json.background, false);
    assert.equal(imported.json.uploaded, 2);
    for (const file of files) {
      assert.equal(downloads.get(file.link), 1, `${file.name} downloaded once`);
      await assertFamilyFunDay(file.name);
    }
    // A re-pick skips the copies after their one download (no Dropbox job to remember them by).
    const again = files.map((file) => ({ ...file }));
    const second = await pickAndImport(again, familyForm());
    harness.dropAfter();
    assert.equal(second.imported.json.uploaded, 0);
    assert.equal(second.imported.json.duplicates, 2);
    for (const file of files) assert.equal((await assetFor(file.name)).length, 1);
  });

  test("the content hash of a stored file matches what Dropbox reports", async () => {
    const [row] = await adminQuery<{ dropbox_content_hash: string; content_sha256: string; filename: string }>(
      db.adminUrl,
      `select dropbox_content_hash, content_sha256, filename from asset_library.dropbox_r2_jobs where filename = 'fun-day-01.jpg' and status = 'done'`,
    );
    const file = [...store.values()].find((f) => f.name === "fun-day-01.jpg")!;
    assert.equal(row.dropbox_content_hash, dropboxContentHash(file.bytes));
    assert.equal(row.content_sha256, createHash("sha256").update(file.bytes).digest("hex"));
    assert.ok(metadataCalls > 0);
  });
});
