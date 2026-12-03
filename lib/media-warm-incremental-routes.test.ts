/**
 * Vercel savings (Nov 22, 2026): a warm-up start lists only files and Branding kits that changed
 * since the last finished run for this ENGINE_VERSION; `full: true` (admins only) or no finished
 * run for this ENGINE_VERSION lists everything; nothing starts a run on its own. On a database
 * built from every migration; listing only (no sizes are made here, see media-warm-routes.test.ts).
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres.
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { after, before, beforeEach, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, type RouteHarness } from "./test-support/route-harness";
import { seedAiTag, seedAsset, seedKit, seedKitFile, seedUser, type SeedUser } from "./test-support/seed";
import { WARM_CHANGE_OVERLAP_MS, parseWarmFull, warmStartPlan } from "./media-warm-rules";

const skip = dbSkipReason();
type Handler = (request: Request, context?: unknown) => Promise<Response>;
const HOUR = 60 * 60 * 1000;

describe("warm-up start: pure plan", () => {
  test("full when asked or when no run finished for this engine version; else changes since its start less the overlap", () => {
    assert.deepEqual(warmStartPlan({ full: true, lastDoneStartedAt: "2026-11-20T10:00:00.000Z" }), { scope: "full", since: null });
    assert.deepEqual(warmStartPlan({ full: false, lastDoneStartedAt: null }), { scope: "full", since: null });
    assert.deepEqual(warmStartPlan({ full: false, lastDoneStartedAt: "garbage" }), { scope: "full", since: null });
    assert.deepEqual(warmStartPlan({ full: false, lastDoneStartedAt: "2026-11-20T10:00:00.000Z" }), {
      scope: "changes",
      since: new Date(Date.parse("2026-11-20T10:00:00.000Z") - WARM_CHANGE_OVERLAP_MS).toISOString(),
    });
    assert.equal(WARM_CHANGE_OVERLAP_MS, HOUR);
  });

  test("only a real true asks for a full re-warm", () => {
    assert.equal(parseWarmFull(true), true);
    for (const value of ["true", 1, "yes", null, undefined, {}, false]) assert.equal(parseWarmFull(value), false, String(value));
  });

  test("nothing starts a run on its own: only the admin route and the admin AI tool call the control, and no cron points at it", () => {
    const ROOT = path.join(__dirname, "..");
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.(ts|tsx|mjs)$/.test(entry.name) && !/\.test\.ts$/.test(entry.name)) files.push(full);
      }
    };
    for (const dir of ["app", "lib", "scripts"]) walk(path.join(ROOT, dir));
    const callers = (pattern: RegExp) =>
      files.filter((file) => pattern.test(readFileSync(file, "utf8"))).map((file) => path.relative(ROOT, file)).sort();
    assert.deepEqual(callers(/\bstartWarmRun\(/), ["lib/media-warm-batch.ts", "lib/media-warm-control.ts"]);
    assert.deepEqual(callers(/\bwarmControl\(/), ["app/api/admin/media-warm/route.ts", "lib/mcp-admin-ops-tools.ts", "lib/media-warm-control.ts"]);
    const vercel = JSON.parse(readFileSync(path.join(ROOT, "vercel.json"), "utf8")) as { crons: { path: string }[] };
    assert.equal(vercel.crons.some((cron) => cron.path.includes("warm")), false);
    // The lane route continues a run an admin started; it never makes one.
    assert.equal(/startWarmRun|warmControl/.test(readFileSync(path.join(ROOT, "app/api/admin/media-warm/run/route.ts"), "utf8")), false);
  });

  test("the AI tool stays Admin only and takes `full`", () => {
    const { toolRuleFor } = load<typeof import("./mcp-tool-rules")>("lib/mcp-tool-rules.ts");
    const rule = toolRuleFor("warm_engine_sizes");
    assert.equal(rule?.minRole, "admin");
    assert.equal(rule?.level, "admin");
    const source = readFileSync(path.join(__dirname, "mcp-admin-ops-tools.ts"), "utf8");
    assert.match(source, /full: z\.boolean\(\)\.optional\(\)/);
    assert.match(source, /full: args\.full === true/);
  });
});

describe("warm-up start: incremental listing", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let boss: SeedUser;
  let approver: SeedUser;
  let engineVersion = 0;
  const ids = {
    old: "",
    oldInKit: "",
    deleted: "",
    kitOld: "",
    kitEdited: "",
    kitFileChanged: "",
    kitFile: "",
    collection: "",
  };

  /** Writes without the updated_at trigger (to put rows in the past). */
  async function backdated(sql: string, params: unknown[] = []): Promise<void> {
    const client = await admin.connect();
    try {
      await client.query("begin");
      await client.query("set local session_replication_role = replica");
      await client.query(sql, params);
      await client.query("commit");
    } finally {
      client.release();
    }
  }

  /** Puts every file, version, kit, AI tag and reading, share link, embed, and preset a day in the past. */
  async function everythingOld(): Promise<void> {
    const day = "now() - interval '1 day'";
    await backdated(`update asset_library.assets set created_at = ${day}, updated_at = ${day}`);
    await backdated(`update asset_library.asset_versions set created_at = ${day}`);
    await backdated(`update asset_library.core_kits set created_at = ${day}, updated_at = ${day}`);
    await backdated(`update asset_library.asset_ai_tags set created_at = ${day}`);
    await backdated(`update asset_library.library_share_links set created_at = ${day}`);
    await backdated(`update asset_library.embed_links set created_at = ${day}`);
    await backdated(`update asset_library.download_presets set created_at = ${day}`);
    await backdated(`update asset_library.asset_ai_analysis set updated_at = ${day}`);
    await backdated(`update asset_library.asset_ai_tag_removals set removed_at = ${day}`);
    await backdated(`delete from asset_library.audit_log where action like 'preset.%'`);
  }

  /** A finished run for this ENGINE_VERSION that started `agoMs` ago (the change window opens an hour before). */
  async function finishedRun(agoMs: number, version = engineVersion): Promise<string> {
    await admin.query(`update asset_library.media_warm_runs set status = 'stopped', finished_at = now() where status = 'running'`);
    const { rows } = await admin.query<{ id: string }>(
      `insert into asset_library.media_warm_runs (engine_version, lanes, status, started_at, finished_at, started_by_email)
       values ($1, 1, 'done', now() - ($2::bigint * interval '1 millisecond'), now(), 'seed@test') returning id::text as id`,
      [version, agoMs],
    );
    return rows[0].id;
  }

  async function listed(runId: string): Promise<{ files: Set<string>; kits: Set<string> }> {
    const { rows } = await admin.query<{ kind: string; item_id: string }>(`select kind, item_id::text as item_id from asset_library.media_warm_items where run_id = $1`, [runId]);
    return {
      files: new Set(rows.filter((row) => row.kind === "file").map((row) => row.item_id)),
      kits: new Set(rows.filter((row) => row.kind === "kit").map((row) => row.item_id)),
    };
  }

  async function liveFileIds(): Promise<string[]> {
    const { rows } = await admin.query<{ id: string }>(`select id::text as id from asset_library.assets where purged_at is null`);
    return rows.map((row) => row.id);
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_media_warm_incr");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    boss = await seedUser(admin, "ada.admin@autumnhc.net", "admin");
    approver = await seedUser(admin, "abe.approver@autumnhc.net", "approver");
    process.env.CRON_SECRET = "lane-secret-for-tests";
    harness = installRouteHarness(db.appUrl);
    engineVersion = load<typeof import("./image-ops")>("lib/image-ops.ts").ENGINE_VERSION;

    ids.old = await seedAsset(admin, { filename: "old.jpg" });
    ids.oldInKit = await seedAsset(admin, { filename: "Kit Black.png", mimeType: "image/png" });
    ids.deleted = await seedAsset(admin, { filename: "deleted.jpg" });
    await admin.query(`update asset_library.assets set purged_at = now() where id = $1`, [ids.deleted]);
    ids.kitFile = await seedAsset(admin, { filename: "Edited Black.png", mimeType: "image/png" });
    ids.kitOld = await seedKit(admin, "Facility · Old Manor");
    await seedKitFile(admin, { kitId: ids.kitOld, assetId: ids.oldInKit, label: "Black", position: 0, layout: null });
    ids.kitEdited = await seedKit(admin, "Facility · Edited Manor");
    await seedKitFile(admin, { kitId: ids.kitEdited, assetId: ids.kitFile, label: "Black", position: 0, layout: null });
    const changingKitFile = await seedAsset(admin, { filename: "Changing Black.png", mimeType: "image/png" });
    ids.kitFileChanged = await seedKit(admin, "Facility · Changing Manor");
    await seedKitFile(admin, { kitId: ids.kitFileChanged, assetId: changingKitFile, label: "Black", position: 0, layout: null });
    const { rows } = await admin.query<{ id: string }>(`insert into asset_library.collections (name) values ('Shared later') returning id::text as id`);
    ids.collection = rows[0].id;
  });

  beforeEach(async () => {
    await admin.query(`update asset_library.media_warm_runs set status = 'stopped', finished_at = now() where status = 'running'`);
    await everythingOld();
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

  test("no finished run for this engine version (only an older one): everything is listed", async () => {
    await admin.query(`update asset_library.media_warm_runs set status = 'stopped' where status = 'done'`);
    await finishedRun(2 * HOUR, engineVersion - 1);
    const batch = load<typeof import("./media-warm-batch")>("lib/media-warm-batch.ts");
    const started = await batch.startWarmRun({ startedBy: boss.email });
    assert.equal(started.created, true);
    assert.equal(started.scope, "full");
    const got = await listed(started.run.id);
    assert.deepEqual([...got.files].sort(), (await liveFileIds()).sort(), "every live file, never a deleted one");
    assert.deepEqual([...got.kits].sort(), [ids.kitOld, ids.kitEdited, ids.kitFileChanged].sort());
  });

  test("after a finished run: only new uploads, new versions, edits, AI tags, shares, embeds, kit changes, and unfinished items", async () => {
    const base = await finishedRun(3 * HOUR);
    // Unfinished in the last finished run: tried again. Finished ones are not.
    const gaveUp = await seedAsset(admin, { filename: "gave-up.jpg" });
    const notInR2 = await seedAsset(admin, { filename: "not-in-r2.jpg" });
    const fine = await seedAsset(admin, { filename: "fine.jpg" });
    const skippedVideo = await seedAsset(admin, { filename: "tour.mp4", mimeType: "video/mp4" });
    await everythingOld();
    await admin.query(
      `insert into asset_library.media_warm_items (run_id, kind, item_id, seq, status, reason) values
         ($1, 'file', $2, 1, 'failed', 'gave_up'), ($1, 'file', $3, 2, 'skipped', 'not_in_r2'),
         ($1, 'file', $4, 3, 'done', null), ($1, 'file', $5, 4, 'skipped', 'not_drawable'),
         ($1, 'file', $6, 5, 'done', null), ($1, 'kit', $7, 6, 'done', null)`,
      [base, gaveUp, notInR2, fine, skippedVideo, ids.old, ids.kitOld],
    );

    // Changes after the window opened (now − 4 h).
    const fresh = await seedAsset(admin, { filename: "fresh-upload.jpg" });
    const versioned = await seedAsset(admin, { filename: "versioned.jpg" });
    const edited = await seedAsset(admin, { filename: "edited.jpg" });
    const tagged = await seedAsset(admin, { filename: "tagged.jpg" });
    const shared = await seedAsset(admin, { filename: "shared.jpg" });
    const embedded = await seedAsset(admin, { filename: "embedded.jpg" });
    const freshButDeleted = await seedAsset(admin, { filename: "fresh-deleted.jpg" });
    const untagged = await seedAsset(admin, { filename: "untagged.jpg" });
    const reread = await seedAsset(admin, { filename: "reread.jpg" });
    await admin.query(`insert into asset_library.asset_ai_analysis (asset_id, status) values ($1, 'done')`, [reread]);
    await everythingOld();
    await backdated(`update asset_library.assets set created_at = now() where id = $1`, [fresh]);
    await admin.query(
      `insert into asset_library.asset_versions (asset_id, version_number, cloudinary_public_id, cloudinary_url, filename, mime_type, file_size_bytes)
       values ($1, 2, 'r2/' || gen_random_uuid()::text, 'https://res.cloudinary.com/almdam/image/upload/r2/x.jpg', 'versioned.jpg', 'image/jpeg', 10)`,
      [versioned],
    );
    await admin.query(`update asset_library.assets set status = 'restricted' where id = $1`, [edited]);
    await seedAiTag(admin, tagged, "logo");
    // A person removed an AI tag; the reading ran again (its tags are replaced, some removed).
    await admin.query(`insert into asset_library.asset_ai_tag_removals (asset_id, name_key) values ($1, 'logo')`, [untagged]);
    await admin.query(`update asset_library.asset_ai_analysis set status = status where asset_id = $1`, [reread]);
    await admin.query(`insert into asset_library.collection_assets (collection_id, asset_id, position) values ($1, $2, 0)`, [ids.collection, shared]);
    await admin.query(
      `insert into asset_library.library_share_links (collection_id, token, access_mode, created_by_email) values ($1, $2, 'full', 'abe@test')`,
      [ids.collection, randomUUID()],
    );
    await admin.query(`insert into asset_library.embed_links (token, asset_id, created_by_email) values ($1, $2, 'abe@test')`, [randomUUID(), embedded]);
    await backdated(`update asset_library.assets set created_at = now(), purged_at = now() where id = $1`, [freshButDeleted]);
    // Kits: one edited, one whose file got a new status.
    await admin.query(`update asset_library.core_kits set description = 'Edited in Kit settings' where id = $1`, [ids.kitEdited]);
    const { rows: [{ asset_id: changingFile }] } = await admin.query<{ asset_id: string }>(`select asset_id::text from asset_library.core_kit_variants where kit_id = $1`, [ids.kitFileChanged]);
    await admin.query(`update asset_library.assets set status = 'restricted' where id = $1`, [changingFile]);

    const batch = load<typeof import("./media-warm-batch")>("lib/media-warm-batch.ts");
    const started = await batch.startWarmRun({ startedBy: boss.email });
    assert.equal(started.scope, "changes");
    assert.equal(started.download_sizes_changed, false);
    const got = await listed(started.run.id);
    // The edited kit's files too (the kit editor can add an older file; its logo sizes are per file).
    assert.deepEqual([...got.files].sort(), [fresh, versioned, edited, tagged, untagged, reread, shared, embedded, gaveUp, notInR2, changingFile, ids.kitFile].sort());
    for (const unchanged of [ids.old, ids.oldInKit, fine, skippedVideo, freshButDeleted, ids.deleted]) assert.equal(got.files.has(unchanged), false, unchanged);
    assert.deepEqual([...got.kits].sort(), [ids.kitEdited, ids.kitFileChanged].sort(), "an untouched kit is not listed");
    assert.equal(started.run.items_total, got.files.size + got.kits.size);
    // The whole library would have been 3× bigger: the point of this change.
    assert.ok(got.files.size < (await liveFileIds()).length);
  });

  test("the window opens an hour before the last finished run started", async () => {
    const inside = await seedAsset(admin, { filename: "inside-overlap.jpg" });
    const outside = await seedAsset(admin, { filename: "before-window.jpg" });
    await everythingOld();
    await finishedRun(3 * HOUR);
    await backdated(`update asset_library.assets set updated_at = now() - interval '3 hours 30 minutes' where id = $1`, [inside]);
    await backdated(`update asset_library.assets set updated_at = now() - interval '4 hours 30 minutes' where id = $1`, [outside]);
    const batch = load<typeof import("./media-warm-batch")>("lib/media-warm-batch.ts");
    const got = await listed((await batch.startWarmRun({ startedBy: boss.email })).run.id);
    assert.equal(got.files.has(inside), true);
    assert.equal(got.files.has(outside), false);
  });

  test("a new or edited download size lists every file (every file's download sizes change)", async () => {
    const batch = load<typeof import("./media-warm-batch")>("lib/media-warm-batch.ts");
    await finishedRun(3 * HOUR);
    await admin.query(
      `insert into asset_library.download_presets (name, slug, format, max_width, quality) values ('Poster', $1, 'jpg', 2400, 80)`,
      [`poster-${randomUUID().slice(0, 8)}`],
    );
    let started = await batch.startWarmRun({ startedBy: boss.email });
    assert.equal(started.scope, "changes");
    assert.equal(started.download_sizes_changed, true);
    let got = await listed(started.run.id);
    assert.deepEqual([...got.files].sort(), (await liveFileIds()).sort());
    assert.equal(got.kits.size, 0, "kit downloads do not use download sizes");

    await batch.stopWarmRun();
    await everythingOld();
    await finishedRun(3 * HOUR);
    await admin.query(
      `insert into asset_library.audit_log (actor_email, action, entity_type, entity_id, summary) values ('ada@test', 'preset.edit', 'preset', $1, 'edited')`,
      [randomUUID()],
    );
    started = await batch.startWarmRun({ startedBy: boss.email });
    got = await listed(started.run.id);
    assert.equal(started.download_sizes_changed, true);
    assert.equal(got.files.size, (await liveFileIds()).length);
    // Reordering changes no picture.
    await batch.stopWarmRun();
    await everythingOld();
    await finishedRun(3 * HOUR);
    await admin.query(`insert into asset_library.audit_log (actor_email, action, entity_type, entity_id, summary) values ('ada@test', 'preset.reorder', 'preset', $1, 'moved')`, [randomUUID()]);
    started = await batch.startWarmRun({ startedBy: boss.email });
    assert.equal(started.download_sizes_changed, false);
    assert.equal(started.run.items_total, 0);
  });

  test("nothing changed: the run is done at once (no lanes) and becomes the next starting point", async () => {
    await finishedRun(3 * HOUR);
    const control = load<typeof import("./media-warm-control")>("lib/media-warm-control.ts");
    const answer = await control.warmControl({ action: "start", actorEmail: boss.email, origin: null });
    assert.ok(answer.ok);
    assert.equal(answer.scope, "changes");
    assert.equal(answer.lanes_started, 0);
    assert.equal(answer.status?.status, "done");
    assert.equal(answer.status?.files.total, 0);
    assert.match(answer.next, /Nothing changed/);
    const { rows } = await admin.query<{ id: string }>(
      `select id::text as id from asset_library.media_warm_runs where status = 'done' and engine_version = $1 order by started_at desc limit 1`,
      [engineVersion],
    );
    assert.equal(rows[0].id, answer.status?.run_id);
  });

  test("full: true lists everything even after a finished run; a running run is returned, not replaced", async () => {
    await finishedRun(3 * HOUR);
    const control = load<typeof import("./media-warm-control")>("lib/media-warm-control.ts");
    const full = await control.warmControl({ action: "start", full: true, actorEmail: boss.email, origin: null });
    assert.ok(full.ok);
    assert.equal(full.scope, "full");
    assert.equal(full.status?.files.total, (await liveFileIds()).length);
    assert.equal(full.status?.kits.total, 3);
    const again = await control.warmControl({ action: "start", full: true, actorEmail: boss.email, origin: null });
    assert.ok(again.ok);
    assert.equal(again.created, false);
    assert.equal(again.status?.run_id, full.status?.run_id);
    assert.match(again.next, /already going/);
  });

  test("only admins start a run, full or not, from Settings; `full` must be a real true", async () => {
    await finishedRun(3 * HOUR);
    const route = load<Record<string, Handler>>("app/api/admin/media-warm/route.ts");
    harness.signInAs(approver);
    const refused = await route.POST(jsonRequest("/api/admin/media-warm", "POST", { action: "start", full: true }));
    assert.equal(refused.status, 403);
    const { rows } = await admin.query<{ n: number }>(`select count(*)::int as n from asset_library.media_warm_runs where status = 'running'`);
    assert.equal(rows[0].n, 0, "nothing started");
    harness.signInAs(boss);
    const stringly = (await (await route.POST(jsonRequest("/api/admin/media-warm", "POST", { action: "start", full: "true" }))).json()) as { scope?: string };
    assert.equal(stringly.scope, "changes", '"true" as a string is not a full re-warm');
    const batch = load<typeof import("./media-warm-batch")>("lib/media-warm-batch.ts");
    await batch.stopWarmRun();
    const res = await route.POST(jsonRequest("/api/admin/media-warm", "POST", { action: "start", full: true }));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { scope?: string; status: { files: { total: number } } };
    assert.equal(body.scope, "full");
    assert.equal(body.status.files.total, (await liveFileIds()).length);
    await batch.stopWarmRun();
    harness.dropAfter();
  });
});
