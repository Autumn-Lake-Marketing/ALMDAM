/**
 * Library bulk "Re-run AI tags" (Nov 10, 2026), called directly: POST /api/assets/bulk with
 * `action: "ai_tags"` on a database built from every migration. Faked: sign-in plumbing, the AI
 * provider (a fixed reading per file name), and the picture bytes.
 *
 * What these prove:
 *   - Each readable file (JPEG, PNG, PDF) is read again like the file page's Re-run AI tags: its
 *     keywords become its AI tags and the new description is stored; the answer lists it in `ok`.
 *     The old add-on message ("…after upload…") never comes back.
 *   - Files the AI cannot read (a video, a Branding file, a deleted file, an unknown id) are listed
 *     with a plain reason and never sent to the AI.
 *   - A reading that fails gets the file page's reason, and only that file is "not changed".
 *   - At most BULK_AI_RERUN_CONCURRENCY readings run at once.
 *   - Image reading off: every file says so, nothing is read. AI tagging off: 403.
 *   - Same people as the file page's Re-run AI tags: Approvers and Admins; Contributors 403.
 *   - Activity gets one bulk.ai_tags row per updated file.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedUser, setSetting, type SeedUser } from "./test-support/seed";
import { AI_RERUN_BRANDING_REASON, AI_RERUN_DELETED_REASON, AI_RERUN_TYPE_REASON, BULK_AI_RERUN_CONCURRENCY } from "./bulk-ai-rerun-rules";
import { readingSkipReason } from "./ai-analysis-rules";

const skip = dbSkipReason();

type Handler = (request: Request, context?: unknown) => Promise<Response>;
type BulkAnswer = { ok?: string[]; failed?: { id: string; reason: string }[]; queued?: string[]; error?: string };

const LONG_DESCRIPTION =
  "Three residents sit at a long table in a bright activity room, painting small clay pots. A staff member in a navy polo leans in to help. Autumn leaves and orange paper garlands hang along the window. The mood is relaxed and cheerful, shot at table height.";

describe("bulk Re-run AI tags: direct calls", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let bulk: Record<string, Handler>;
  const users = {} as Record<"admin" | "approver" | "contributor", SeedUser>;
  let readings = 0;
  let inFlight = 0;
  let mostInFlight = 0;
  const failLabels = new Set<string>();

  function as(user: SeedUser | null) {
    harness.signInAs(user);
  }

  async function run(user: SeedUser, ids: string[], flush = false): Promise<{ status: number; json: BulkAnswer }> {
    as(user);
    setRequestPath("/api/assets/bulk");
    const res = await bulk.POST(jsonRequest("/api/assets/bulk", "POST", { action: "ai_tags", ids }));
    const json = (await res.json().catch(() => ({}))) as BulkAnswer;
    if (flush) await harness.flushAfter();
    harness.dropAfter();
    return { status: res.status, json };
  }

  async function aiTagsOf(assetId: string): Promise<string[]> {
    const rows = await adminQuery<{ name: string }>(
      db.adminUrl,
      `select t.name from asset_library.asset_ai_tags aat join asset_library.ai_tags t on t.id = aat.ai_tag_id
        where aat.asset_id = $1 order by lower(t.name)`,
      [assetId],
    );
    return rows.map((row) => row.name);
  }

  async function descriptionOf(assetId: string): Promise<string | null> {
    const [row] = await adminQuery<{ description: string | null }>(
      db.adminUrl,
      `select description from asset_library.asset_ai_analysis where asset_id = $1`,
      [assetId],
    );
    return row?.description ?? null;
  }

  async function file(filename: string, mimeType: string, extra: { uploadedBy?: string } = {}): Promise<string> {
    return seedAsset(admin, { filename, mimeType, status: "approved", uploadedBy: extra.uploadedBy ?? "up@autumnhc.net" });
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_bulk_ai_rerun");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    users.admin = await seedUser(admin, "ada.admin@autumnlakemarketing.com", "admin");
    users.approver = await seedUser(admin, "april.approver@autumnlakemarketing.com", "approver");
    users.contributor = await seedUser(admin, "cory.contributor@autumnlakemarketing.com", "contributor");

    harness = installRouteHarness(db.appUrl);
    const gateway = load("lib/ai-gateway.ts");
    fakeModule("lib/ai-gateway.ts", {
      ...gateway,
      gatewayCredentialsPresent: async () => true,
      analyzeImages: async (input: { label: string }) => {
        readings += 1;
        inFlight += 1;
        mostInFlight = Math.max(mostInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 15));
        inFlight -= 1;
        if (failLabels.has(input.label)) return { ok: false, code: "unavailable" };
        return {
          ok: true,
          model: "anthropic/claude-haiku-5.5",
          value: {
            description: LONG_DESCRIPTION,
            keywords: ["Activity room", "painting", "residents", "autumn"],
            visible_text: "",
            phi: { categories: [], reasons: [] },
            confidence: 0.9,
          },
        };
      },
      embedTexts: async (input: { values: string[] }) => ({ ok: true, vectors: input.values.map(() => Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0))) }),
      embedSearchQuery: async () => ({ ok: false, code: "auth" }),
    });
    fakeModule("lib/media-fetch.ts", {
      fetchMedia: async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { "content-type": "image/jpeg" } }),
    });
    bulk = load("app/api/assets/bulk/route.ts");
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

  test("the owner's four files (PDF, PNG, two JPEGs) are read again and get their AI tags", async () => {
    const ids = [
      await file("Testing.pdf", "application/pdf"),
      await file("- Design promotional materials for Ruxton event.png", "image/png"),
      await file("_DSC8567.jpg", "image/jpeg"),
      await file("_DSC8583.jpg", "image/jpeg"),
    ];
    readings = 0;
    const res = await run(users.approver, ids, true);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.deepEqual([...(res.json.ok ?? [])].sort(), [...ids].sort());
    assert.deepEqual(res.json.failed, []);
    assert.equal(res.json.queued, undefined);
    assert.equal(readings, 4);
    for (const id of ids) {
      assert.deepEqual(await aiTagsOf(id), ["activity room", "autumn", "painting", "residents"]);
      assert.equal(await descriptionOf(id), LONG_DESCRIPTION);
    }
    assert.doesNotMatch(JSON.stringify(res.json), /after upload/);
    const rows = await adminQuery<{ asset_id: string }>(
      db.adminUrl,
      `select asset_id::text as asset_id from asset_library.audit_log where action = 'bulk.ai_tags' and actor_email = $1`,
      [users.approver.email],
    );
    assert.deepEqual(rows.map((row) => row.asset_id).sort(), [...ids].sort());
  });

  test("files the AI cannot read get a plain reason and are never sent to it", async () => {
    const good = await file("garden.jpg", "image/jpeg");
    const video = await file("tour.mp4", "video/mp4");
    const branding = await file("logo.png", "image/png", { uploadedBy: "core-folder-import" });
    const deleted = await file("gone.jpg", "image/jpeg");
    await admin.query(`update asset_library.assets set purged_at = now() where id = $1`, [deleted]);
    const missing = randomUUID();
    readings = 0;
    const res = await run(users.admin, [good, video, branding, deleted, missing]);
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.ok, [good]);
    const reasons = Object.fromEntries((res.json.failed ?? []).map((row) => [row.id, row.reason]));
    assert.equal(reasons[video], AI_RERUN_TYPE_REASON);
    assert.equal(reasons[branding], AI_RERUN_BRANDING_REASON);
    assert.equal(reasons[deleted], AI_RERUN_DELETED_REASON);
    assert.equal(reasons[missing], "Not found");
    assert.equal(readings, 1);
  });

  test("a reading that fails says why, and only that file is not changed", async () => {
    const ok = await file("ok.jpg", "image/jpeg");
    const bad = await file("bad.jpg", "image/jpeg");
    failLabels.add(bad);
    try {
      const res = await run(users.approver, [ok, bad]);
      assert.equal(res.status, 200);
      assert.deepEqual(res.json.ok, [ok]);
      assert.deepEqual(res.json.failed, [{ id: bad, reason: readingSkipReason("unavailable") }]);
      assert.deepEqual(await aiTagsOf(bad), []);
    } finally {
      failLabels.delete(bad);
    }
  });

  test(`at most ${BULK_AI_RERUN_CONCURRENCY} readings run at once`, async () => {
    const ids: string[] = [];
    for (let i = 0; i < 12; i += 1) ids.push(await file(`batch-${i}.jpg`, "image/jpeg"));
    mostInFlight = 0;
    const res = await run(users.approver, ids);
    assert.equal(res.status, 200);
    assert.equal(res.json.ok?.length, 12);
    assert.ok(mostInFlight > 1, `ran in parallel (${mostInFlight})`);
    assert.ok(mostInFlight <= BULK_AI_RERUN_CONCURRENCY, `never more than the limit (${mostInFlight})`);
  });

  test("image reading off: every file says so and nothing is read; AI tagging off: 403", async () => {
    const id = await file("paused.jpg", "image/jpeg");
    await setSetting(admin, "ocr_phi_enabled", false);
    try {
      readings = 0;
      const res = await run(users.approver, [id]);
      assert.equal(res.status, 200);
      assert.deepEqual(res.json.ok, []);
      assert.deepEqual(res.json.failed, [{ id, reason: readingSkipReason("flag_off") }]);
      assert.equal(readings, 0);
    } finally {
      await setSetting(admin, "ocr_phi_enabled", true);
    }
    await setSetting(admin, "ai_tagging_enabled", false);
    try {
      const res = await run(users.approver, [id]);
      assert.equal(res.status, 403);
      assert.equal(res.json.error, "AI tagging is turned off.");
    } finally {
      await setSetting(admin, "ai_tagging_enabled", true);
    }
  });

  test("the same people as the file page's Re-run AI tags", async () => {
    const id = await file("who.jpg", "image/jpeg");
    readings = 0;
    assert.equal((await run(users.contributor, [id])).status, 403);
    assert.equal(readings, 0);
    as(null);
    setRequestPath("/api/assets/bulk");
    const anon = await bulk.POST(jsonRequest("/api/assets/bulk", "POST", { action: "ai_tags", ids: [id] }));
    harness.dropAfter();
    assert.equal(anon.status, 401);
    assert.equal((await run(users.approver, [id])).json.ok?.length, 1);
  });
});
