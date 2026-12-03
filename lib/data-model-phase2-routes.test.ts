/**
 * Data model phase 2, called directly: route handlers, server pages, and AI app (MCP) tools, with
 * no UI. Real permission checks and real SQL on a database built from every migration
 * (lib/test-support/pg-harness.ts); only sign-in, Cloudinary's byte check, the AI provider, and
 * Next's request helpers are faked (lib/test-support/route-harness.ts).
 *
 *   M1  Creator: set at upload (defaults to the uploader), only admins change it afterwards.
 *   M2  Tags: contributors and viewers cannot add, edit, or remove tags after upload, their own
 *       files included; contributors still tag while uploading; approvers and admins keep tagging.
 *   M3  AI description: absent from every response to non-admins (file page, search, lists,
 *       AI app tools, exports); admins still get it; it is still generated, stored, and searched.
 *   M5  Branding: one page per core asset lists its versions; old Branding URLs still work.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, params, type RouteHarness } from "./test-support/route-harness";
import { seedAiTag, seedAnalysis, seedAsset, seedKit, seedKitFile, seedTags, seedUser, setSetting, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();

/** A description only the AI reading has: if it shows up in a response, the response leaked it. */
const CANARY = "CANARY-7f3a nurse hands a resident a sunflower in the courtyard garden";
const CANARY_MARK = "CANARY-7f3a";
const GENERATED = "GENERATED-91c2 volunteers paint a mural of autumn leaves";

type RoleName = "admin" | "approver" | "contributor" | "contributor2" | "viewer" | "guest";
type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Page = (props: { params: Promise<Record<string, string>>; searchParams?: Promise<Record<string, string>> }) => Promise<unknown>;

describe("data model phase 2: direct calls", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const users = {} as Record<RoleName, SeedUser>;
  const tokens = {} as Partial<Record<RoleName, string>>;
  const ids = {} as Record<string, string>;
  const embeddedTexts: string[] = [];

  let assetRoute: { PATCH: Handler };
  let bulkRoute: { POST: Handler };
  let undoRoute: { POST: Handler };
  let aiTagsRoute: { DELETE: Handler };
  let creatorsRoute: { PATCH: Handler };
  let creatorSuggest: { GET: Handler };
  let uploadRoute: { POST: Handler };
  let dropboxRoute: { POST: Handler };
  let libraryRoute: { GET: Handler };
  let assetsRoute: { GET: Handler };
  let similarRoute: { GET: Handler };
  let exportRoute: { GET: Handler };
  let mcpRoute: { POST: Handler };
  let assetPage: { default: Page };
  let coreAssetPage: { default: Page };
  let kitPage: { default: Page };
  const dropboxCalls: { creators?: unknown; uploadedBy: string | null }[] = [];

  before(async () => {
    db = await createTestDatabase("almdam_t_phase2_routes");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });

    users.admin = await seedUser(admin, "ada.admin@autumnlakemarketing.com", "admin");
    users.approver = await seedUser(admin, "april.approver@autumnlakemarketing.com", "approver");
    users.contributor = await seedUser(admin, "cory.contributor@autumnlakemarketing.com", "contributor");
    users.contributor2 = await seedUser(admin, "cleo.contributor@autumnhc.net", "contributor");
    users.viewer = await seedUser(admin, "vic.viewer@autumnhc.net", "viewer");
    users.guest = await seedUser(admin, "gus.guest@example.com", "guest");

    // The contributor's own approved photo, with tags, AI tags, and an AI description.
    ids.own = await seedAsset(admin, { uploadedBy: users.contributor.email, filename: "garden-visit.jpg" });
    await seedTags(admin, ids.own, ["garden", "residents"]);
    await seedAiTag(admin, ids.own, "flower");
    await seedAiTag(admin, ids.own, "person");
    await seedAnalysis(admin, { assetId: ids.own, description: CANARY, keywords: ["garden", "flower"] });
    // Someone else's approved photo and a pending one in Review.
    ids.other = await seedAsset(admin, { uploadedBy: users.contributor2.email, filename: "lobby.jpg" });
    await seedTags(admin, ids.other, ["lobby"]);
    await seedAnalysis(admin, { assetId: ids.other, description: `${CANARY_MARK} lobby with a piano` });
    await seedAiTag(admin, ids.other, "piano");
    ids.pending = await seedAsset(admin, { uploadedBy: users.contributor.email, status: "pending", filename: "new-mural.jpg" });
    await seedAnalysis(admin, { assetId: ids.pending, description: `${CANARY_MARK} pending mural` });

    // Branding: one kit with a Stacked logo in three versions (one pending) and an Icon.
    ids.kit = await seedKit(admin, "Facility · Alice Manor");
    const files: [string, string, string, string][] = [
      ["Alice_Manor_Stacked_Orange.png", "Stacked · Orange", "Stacked", "approved"],
      ["Alice_Manor_Stacked_White.png", "Stacked · White", "Stacked", "approved"],
      ["Alice_Manor_Stacked_Black.png", "Stacked · Black", "Stacked", "pending"],
      ["Alice_Manor_Icon.png", "Icon · Orange", "Icon", "approved"],
    ];
    for (const [position, [filename, label, layout, status]] of files.entries()) {
      const id = await seedAsset(admin, { uploadedBy: "core-folder-import", filename, mimeType: "image/png", status });
      ids[filename] = id;
      await seedKitFile(admin, { kitId: ids.kit, assetId: id, label, position, layout });
    }
    const { rows } = await admin.query<{ id: string }>(
      `select id::text as id from asset_library.core_assets where kit_id = $1 and layout = 'Stacked'`,
      [ids.kit],
    );
    ids.stacked = rows[0].id;

    // One stored embedding, so smart search (where the AI description is searched) is in use.
    await admin.query(`select asset_library.upsert_asset_embedding($1::uuid, $2, 'openai/text-embedding-3-small', 'seed')`, [
      ids.other,
      `[${Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0)).join(",")}]`,
    ]);
    await setSetting(admin, "ai_connector_enabled", true);
    await setSetting(admin, "ai_max_level_viewer", "read");

    harness = installRouteHarness(db.appUrl);
    // Cloudinary's byte check on upload: the browser's report is taken as checked.
    fakeModule("lib/upload-register.ts", {
      verifyUploadedAsset: async (input: { publicId: string; url: string; clientHex: unknown; declaredSize?: number }) => ({
        cloudinaryPublicId: input.publicId,
        cloudinaryUrl: input.url,
        contentSha256: String(input.clientHex),
        embedded: null,
        fileSizeBytes: input.declaredSize ?? 1000,
        original: null,
        pixels: null,
      }),
    });
    // The AI provider: a fixed reading, and embeddings recorded so the test can see their text.
    const gateway = load("lib/ai-gateway.ts");
    fakeModule("lib/ai-gateway.ts", {
      ...gateway,
      gatewayCredentialsPresent: async () => true,
      analyzeImages: async () => ({
        ok: true,
        model: "anthropic/claude-haiku-5.5",
        value: { description: GENERATED, keywords: ["mural"], visible_text: "", phi: { categories: [], reasons: [] }, confidence: 0.9 },
      }),
      embedTexts: async (input: { values: string[] }) => {
        embeddedTexts.push(...input.values);
        return { ok: true, vectors: input.values.map(() => Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0))) };
      },
      // Smart search runs (hybrid). The query vector matches no stored picture, so a hit can only
      // come from the words: the AI description and keywords.
      embedSearchQuery: async () => ({ ok: true, vector: Array.from({ length: 1536 }, (_, i) => (i === 1 ? 1 : 0)) }),
    });
    fakeModule("lib/media-fetch.ts", {
      fetchMedia: async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { "content-type": "image/jpeg" } }),
    });
    // Dropbox: the route runs for real up to the import; the import itself (a network copy) is recorded.
    const dropbox = load("lib/dropbox-server.ts");
    fakeModule("lib/dropbox-server.ts", {
      ...dropbox,
      resolveAccessToken: async () => ({ token: "dropbox-test-token", setCookie: null }),
      importDropboxFiles: async (input: { creators?: unknown; uploadedBy: string | null }) => {
        dropboxCalls.push({ creators: input.creators, uploadedBy: input.uploadedBy });
        return { uploaded: 0, versioned: 0, skipped: 0, assets: [], duplicates: [], failed: [] };
      },
    });

    assetRoute = load("app/api/assets/[id]/route.ts");
    bulkRoute = load("app/api/assets/bulk/route.ts");
    undoRoute = load("app/api/assets/bulk/undo/route.ts");
    aiTagsRoute = load("app/api/assets/[id]/ai-tags/route.ts");
    creatorsRoute = load("app/api/assets/[id]/creators/route.ts");
    creatorSuggest = load("app/api/creators/route.ts");
    uploadRoute = load("app/api/upload/route.ts");
    dropboxRoute = load("app/api/upload/dropbox/route.ts");
    libraryRoute = load("app/api/library/route.ts");
    assetsRoute = load("app/api/assets/route.ts");
    similarRoute = load("app/api/assets/[id]/similar/route.ts");
    exportRoute = load("app/api/analytics/export/route.ts");
    mcpRoute = load("app/api/mcp/route.ts");
    assetPage = load("app/(staff)/assets/[id]/page.tsx");
    coreAssetPage = load("app/(staff)/branding/assets/[id]/page.tsx");
    kitPage = load("app/(staff)/branding/[id]/page.tsx");

    const { createPersonalKey } = load<{ createPersonalKey: (input: { userId: string; name: string; levels: string[]; expiresAt: Date | null }) => Promise<{ token: string }> }>("lib/ai-connections.ts");
    const levels: Partial<Record<RoleName, string[]>> = {
      viewer: ["read"],
      contributor: ["read", "contribute"],
      approver: ["read", "contribute", "review"],
      admin: ["read", "contribute", "review", "admin"],
    };
    for (const [role, granted] of Object.entries(levels) as [RoleName, string[]][]) {
      tokens[role] = (await createPersonalKey({ userId: users[role].id, name: `test ${role}`, levels: granted, expiresAt: null })).token;
    }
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

  function as(role: RoleName | null) {
    harness.signInAs(role ? users[role] : null);
  }

  async function tagsOf(assetId: string): Promise<string[]> {
    const { rows } = await admin.query<{ name: string }>(
      `select t.name from asset_library.asset_descriptive_tags adt
         join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
        where adt.asset_id = $1 order by lower(t.name)`,
      [assetId],
    );
    return rows.map((row) => row.name);
  }

  async function aiTagsOf(assetId: string): Promise<string[]> {
    const { rows } = await admin.query<{ name: string }>(
      `select t.name from asset_library.asset_ai_tags aat join asset_library.ai_tags t on t.id = aat.ai_tag_id
        where aat.asset_id = $1 order by lower(t.name)`,
      [assetId],
    );
    return rows.map((row) => row.name);
  }

  async function creatorsOf(assetId: string) {
    const { rows } = await admin.query<{ name: string; email: string | null; user_id: string | null; origin: string }>(
      `select name, email, user_id::text as user_id, origin from asset_library.asset_creators where asset_id = $1 order by position`,
      [assetId],
    );
    return rows;
  }

  async function mcp(role: RoleName, tool: string, args: Record<string, unknown>): Promise<{ status: number; text: string; refused: boolean }> {
    const res = await mcpRoute.POST(
      jsonRequest(
        "/api/mcp",
        "POST",
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: tool, arguments: args } },
        { authorization: `Bearer ${tokens[role]}`, accept: "application/json, text/event-stream" },
      ),
    );
    const text = await res.text();
    harness.dropAfter();
    const parsed = JSON.parse(text) as { result?: { isError?: boolean }; error?: unknown };
    return { status: res.status, text, refused: Boolean(parsed.error) || parsed.result?.isError === true };
  }

  // -------------------------------------------------------------------------------------------
  // M2: tags
  // -------------------------------------------------------------------------------------------

  describe("M2: tags after upload", () => {
    test("viewer and contributor cannot replace tags on the file page route (PATCH /api/assets/[id]), even their own file", async () => {
      for (const role of ["viewer", "contributor", "guest"] as const) {
        as(role);
        const res = await assetRoute.PATCH(jsonRequest(`/api/assets/${ids.own}`, "PATCH", { tags: ["hacked"] }), params({ id: ids.own }));
        assert.equal(res.status, 403, role);
      }
      as(null);
      const anon = await assetRoute.PATCH(jsonRequest(`/api/assets/${ids.own}`, "PATCH", { tags: ["hacked"] }), params({ id: ids.own }));
      assert.equal(anon.status, 401);
      assert.deepEqual(await tagsOf(ids.own), ["garden", "residents"]);
    });

    test("contributor cannot add or remove tags in bulk (POST /api/assets/bulk), own file included", async () => {
      as("contributor");
      const add = await bulkRoute.POST(jsonRequest("/api/assets/bulk", "POST", { action: "add_tags", ids: [ids.own], tags: ["hacked"] }));
      assert.equal(add.status, 403);
      const remove = await bulkRoute.POST(jsonRequest("/api/assets/bulk", "POST", { action: "remove_tags", ids: [ids.own], tags: ["garden"] }));
      assert.equal(remove.status, 403);
      as("viewer");
      const viewer = await bulkRoute.POST(jsonRequest("/api/assets/bulk", "POST", { action: "add_tags", ids: [ids.own], tags: ["hacked"] }));
      assert.equal(viewer.status, 403);
      assert.deepEqual(await tagsOf(ids.own), ["garden", "residents"]);
    });

    test("contributor cannot undo a tag change (POST /api/assets/bulk/undo), even one recorded as theirs", async () => {
      // A tag batch recorded for the contributor (as one made before this change would be).
      const { bulkAddTags } = load<{ bulkAddTags: (ids: string[], tags: string[], actor: { id: string; email: string }) => Promise<{ batch_id?: string }> }>(
        "lib/bulk-actions.ts",
      );
      const batch = await bulkAddTags([ids.other], ["legacy-tag"], { id: users.contributor.id, email: users.contributor.email });
      await harness.flushAfter();
      assert.ok(batch.batch_id);
      as("contributor");
      const res = await undoRoute.POST(jsonRequest("/api/assets/bulk/undo", "POST", { batch_id: batch.batch_id }));
      assert.equal(res.status, 403);
      assert.ok((await tagsOf(ids.other)).includes("legacy-tag"), "the tag change was not undone");
    });

    test("contributor cannot remove an AI tag (DELETE /api/assets/[id]/ai-tags)", async () => {
      as("contributor");
      const res = await aiTagsRoute.DELETE(jsonRequest(`/api/assets/${ids.own}/ai-tags`, "DELETE", { name: "flower" }), params({ id: ids.own }));
      assert.equal(res.status, 403);
      assert.deepEqual(await aiTagsOf(ids.own), ["flower", "person"]);
    });

    test("contributor cannot change tags through AI app tools (add_tags, remove_tags, update_asset_details)", async () => {
      for (const [tool, args] of [
        ["add_tags", { asset_ids: [ids.own], tags: ["hacked"] }],
        ["remove_tags", { asset_ids: [ids.own], tags: ["garden"] }],
        ["update_asset_details", { asset_id: ids.own, tags: ["hacked"] }],
      ] as const) {
        const out = await mcp("contributor", tool, args);
        assert.equal(out.refused, true, `${tool}: ${out.text}`);
        // Tags after upload need Edit tags (Approvers and Admins by default; access grants phase 4).
        assert.match(out.text, /needs “Edit tags”/, tool);
      }
      assert.deepEqual(await tagsOf(ids.own), ["garden", "residents"]);
    });

    test("approvers keep their existing tag rights: file page, bulk bar, Undo, AI app tool, AI tags", async () => {
      as("approver");
      const page = await assetRoute.PATCH(
        jsonRequest(`/api/assets/${ids.own}`, "PATCH", { tags: ["garden", "residents", "summer"] }),
        params({ id: ids.own }),
      );
      assert.equal(page.status, 200);
      const bulk = await bulkRoute.POST(jsonRequest("/api/assets/bulk", "POST", { action: "remove_tags", ids: [ids.own], tags: ["summer"] }));
      assert.equal(bulk.status, 200);
      const removed = (await bulk.json()) as { ok: string[]; batch_id?: string };
      assert.deepEqual(removed.ok, [ids.own]);
      assert.deepEqual(await tagsOf(ids.own), ["garden", "residents"]);
      const undo = await undoRoute.POST(jsonRequest("/api/assets/bulk/undo", "POST", { batch_id: removed.batch_id }));
      assert.equal(undo.status, 200, await undo.clone().text());
      assert.deepEqual(await tagsOf(ids.own), ["garden", "residents", "summer"]);
      await bulkRoute.POST(jsonRequest("/api/assets/bulk", "POST", { action: "remove_tags", ids: [ids.own], tags: ["summer"] }));
      const tool = await mcp("approver", "add_tags", { asset_ids: [ids.own], tags: ["sunflower"] });
      assert.equal(tool.refused, false, tool.text);
      as("approver");
      const aiTag = await aiTagsRoute.DELETE(jsonRequest(`/api/assets/${ids.other}/ai-tags`, "DELETE", { name: "piano" }), params({ id: ids.other }));
      assert.equal(aiTag.status, 200);
      harness.dropAfter();
      assert.deepEqual(await tagsOf(ids.own), ["garden", "residents", "sunflower"]);
      assert.deepEqual(await aiTagsOf(ids.other), []);
    });

    test("admins keep tagging too", async () => {
      as("admin");
      const bulk = await bulkRoute.POST(jsonRequest("/api/assets/bulk", "POST", { action: "add_tags", ids: [ids.other], tags: ["admin-tag"] }));
      assert.equal(bulk.status, 200);
      harness.dropAfter();
      assert.ok((await tagsOf(ids.other)).includes("admin-tag"));
    });

    test("contributor adds tags while uploading their own file (POST /api/upload)", async () => {
      as("contributor");
      const id = randomUUID();
      const res = await uploadRoute.POST(
        jsonRequest("/api/upload", "POST", {
          tags: "harvest festival, pumpkins",
          uploaded_by: "",
          facility_ids: [],
          assets: [uploadPayload(id, "harvest.jpg")],
        }),
      );
      assert.equal(res.status, 200, await res.clone().text());
      harness.dropAfter();
      assert.deepEqual(await tagsOf(id), ["harvest festival", "pumpkins"]);
      ids.uploadedByContributor = id;
      // …and once it is uploaded, the same contributor cannot change them.
      const later = await bulkRoute.POST(jsonRequest("/api/assets/bulk", "POST", { action: "add_tags", ids: [id], tags: ["more"] }));
      assert.equal(later.status, 403);
      assert.deepEqual(await tagsOf(id), ["harvest festival", "pumpkins"]);
    });

    test("viewers cannot upload (so cannot tag at upload either)", async () => {
      as("viewer");
      const res = await uploadRoute.POST(jsonRequest("/api/upload", "POST", { tags: "x", assets: [uploadPayload(randomUUID(), "v.jpg")] }));
      assert.equal(res.status, 403);
    });
  });

  // -------------------------------------------------------------------------------------------
  // M1: Creator
  // -------------------------------------------------------------------------------------------

  describe("M1: Creator", () => {
    test("an upload with no 'Who made this?' credits the uploader", async () => {
      assert.ok(ids.uploadedByContributor, "runs after the M2 upload test");
      assert.deepEqual(await creatorsOf(ids.uploadedByContributor), [
        { name: users.contributor.email, email: users.contributor.email, user_id: users.contributor.id, origin: "upload" },
      ]);
    });

    test("'Who made this?' takes several people, ALMDAM users and typed names", async () => {
      as("contributor");
      const id = randomUUID();
      const res = await uploadRoute.POST(
        jsonRequest("/api/upload", "POST", {
          assets: [uploadPayload(id, "mural.jpg")],
          creators: [{ user_id: users.contributor2.id }, { name: "Studio North" }, "Sam Freelance <sam@freelance.example>"],
        }),
      );
      assert.equal(res.status, 200, await res.clone().text());
      harness.dropAfter();
      assert.deepEqual(await creatorsOf(id), [
        { name: users.contributor2.email, email: users.contributor2.email, user_id: users.contributor2.id, origin: "upload" },
        { name: "Studio North", email: null, user_id: null, origin: "upload" },
        { name: "Sam Freelance", email: "sam@freelance.example", user_id: null, origin: "upload" },
      ]);
    });

    test("the uploader's own entry uses the display name they gave", async () => {
      as("contributor");
      const id = randomUUID();
      const res = await uploadRoute.POST(
        jsonRequest("/api/upload", "POST", {
          assets: [uploadPayload(id, "picnic.jpg")],
          uploaded_by: "Cory C",
          creators: [{ user_id: users.contributor.id, name: users.contributor.email }],
        }),
      );
      assert.equal(res.status, 200, await res.clone().text());
      harness.dropAfter();
      assert.deepEqual((await creatorsOf(id)).map((c) => [c.name, c.user_id]), [["Cory C", users.contributor.id]]);
    });

    test("an empty 'Who made this?' or an unknown user is refused", async () => {
      as("contributor");
      const empty = await uploadRoute.POST(jsonRequest("/api/upload", "POST", { assets: [uploadPayload(randomUUID(), "a.jpg")], creators: [] }));
      assert.equal(empty.status, 400);
      const unknown = await uploadRoute.POST(
        jsonRequest("/api/upload", "POST", { assets: [uploadPayload(randomUUID(), "b.jpg")], creators: [{ user_id: randomUUID() }] }),
      );
      assert.equal(unknown.status, 400);
    });

    test("Dropbox sends credit the signed-in person", async () => {
      as("contributor2");
      const res = await dropboxRoute.POST(
        jsonRequest("/api/upload/dropbox", "POST", {
          mode: "import",
          files: [{ link: "https://dl.dropboxusercontent.com/s/abc/photo.jpg", name: "photo.jpg", bytes: 1000 }],
          uploaded_by: "Cleo C",
        }),
      );
      assert.equal(res.status, 200, await res.clone().text());
      assert.equal(dropboxCalls.length, 1);
      assert.deepEqual(dropboxCalls[0].creators, [{ userId: users.contributor2.id, name: "Cleo C", email: users.contributor2.email }]);
    });

    test("approvers and admins change Creator after upload; contributors, viewers, and guests cannot (PATCH /api/assets/[id]/creators)", async () => {
      // Review page fixes, item 9: approvers joined admins (and the person reviewing a file; see
      // lib/review-page-fixes-routes.test.ts). A contributor cannot, even on their own upload.
      const body = { creators: [{ name: "Agency X" }] };
      for (const role of ["contributor", "viewer", "guest"] as const) {
        as(role);
        const res = await creatorsRoute.PATCH(jsonRequest(`/api/assets/${ids.own}/creators`, "PATCH", body), params({ id: ids.own }));
        assert.equal(res.status, 403, role);
      }
      assert.equal((await creatorsOf(ids.own))[0].email, users.contributor.email, "unchanged");
      as("approver");
      const byApprover = await creatorsRoute.PATCH(jsonRequest(`/api/assets/${ids.own}/creators`, "PATCH", body), params({ id: ids.own }));
      assert.equal(byApprover.status, 200, await byApprover.clone().text());
      harness.dropAfter();
      assert.deepEqual((await creatorsOf(ids.own)).map((c) => c.name), ["Agency X"]);

      as("admin");
      const res = await creatorsRoute.PATCH(
        jsonRequest(`/api/assets/${ids.own}/creators`, "PATCH", { creators: [{ name: "Agency X" }, { user_id: users.contributor.id }] }),
        params({ id: ids.own }),
      );
      assert.equal(res.status, 200, await res.clone().text());
      harness.dropAfter();
      assert.deepEqual(
        (await creatorsOf(ids.own)).map((c) => [c.name, c.origin]),
        [
          ["Agency X", "admin"],
          [users.contributor.email, "admin"],
        ],
      );
      const empty = await creatorsRoute.PATCH(jsonRequest(`/api/assets/${ids.own}/creators`, "PATCH", { creators: [] }), params({ id: ids.own }));
      assert.equal(empty.status, 400, "a file keeps at least one Creator");
    });

    test("the file page and get_asset show Creators", async () => {
      as("viewer");
      const props = await assetPageProps(ids.own);
      // Names, not emails (Review page fixes, item 11): a person with no display name yet shows as
      // the part of their email before the @, and viewers get no Creator emails at all.
      assert.deepEqual(
        (props.asset as { creators: { name: string; email: string | null }[] }).creators.map((c) => [c.name, c.email]),
        [
          ["Agency X", null],
          [users.contributor.email.split("@")[0], null],
        ],
      );
      assert.equal(props.canEditCreators, false);
      as("admin");
      assert.equal((await assetPageProps(ids.own)).canEditCreators, true);
      const out = await mcp("viewer", "get_asset", { asset_id: ids.own });
      assert.match(out.text, /Agency X/);
    });

    test("'Who made this?' suggestions are for uploaders (contributor and up)", async () => {
      as("viewer");
      assert.equal((await creatorSuggest.GET(jsonRequest("/api/creators?q=cleo", "GET"))).status, 403);
      as("contributor");
      const res = await creatorSuggest.GET(jsonRequest("/api/creators?q=cleo", "GET"));
      assert.equal(res.status, 200);
      const { suggestions } = (await res.json()) as { suggestions: { user_id: string | null; name: string }[] };
      assert.deepEqual(suggestions.map((s) => s.user_id), [users.contributor2.id]);
    });

    test("no file is left without a Creator", async () => {
      const { rows } = await admin.query<{ n: number }>(
        `select count(*)::int as n from asset_library.assets a
          where not exists (select 1 from asset_library.asset_creators c where c.asset_id = a.id)`,
      );
      assert.equal(rows[0].n, 0);
    });
  });

  // -------------------------------------------------------------------------------------------
  // M3: AI description
  // -------------------------------------------------------------------------------------------

  describe("M3: AI description", () => {
    test("file page: Approvers and Admins receive the description; everyone else gets AI tags in its place", async () => {
      // Approvers by default since Oct 27, 2026 (item 3); below Approver, never without a grant.
      for (const role of ["guest", "viewer", "contributor"] as const) {
        as(role);
        const props = await assetPageProps(ids.own);
        assert.equal(props.showAiDescription, false, role);
        const note = (await props.aiNote) as { description: string | null; taggedBy: string | null };
        assert.equal(note.description, null, role);
        assert.ok(note.taggedBy, `${role} still sees which model read the file`);
        assert.ok(!(await serialize(props)).includes(CANARY_MARK), `${role}: description leaked`);
        assert.deepEqual(
          (props.asset as { ai_tags: { name: string }[] }).ai_tags.map((t) => t.name).sort(),
          ["flower", "person"],
          `${role} sees AI tags`,
        );
      }
      for (const role of ["approver", "admin"] as const) {
        as(role);
        const props = await assetPageProps(ids.own);
        assert.equal(props.showAiDescription, true, role);
        assert.equal(((await props.aiNote) as { description: string | null }).description, CANARY, role);
      }
    });

    test("search results and lists never carry it, for any role", async () => {
      for (const role of ["guest", "viewer", "contributor", "approver", "admin"] as const) {
        as(role);
        const search = await libraryRoute.GET(jsonRequest("/api/library?q=sunflower", "GET"));
        const searchText = await search.text();
        harness.dropAfter();
        assert.equal(search.status, 200, role);
        assert.ok(!searchText.includes(CANARY_MARK), `${role}: /api/library`);
        const list = await assetsRoute.GET(jsonRequest("/api/assets", "GET"));
        assert.ok(!(await list.text()).includes(CANARY_MARK), `${role}: /api/assets`);
        const similar = await similarRoute.GET(jsonRequest(`/api/assets/${ids.own}/similar`, "GET"), params({ id: ids.own }));
        assert.ok(!(await similar.text()).includes(CANARY_MARK), `${role}: similar`);
      }
    });

    test("the description is still used for search, for every role", async () => {
      // "courtyard" is only in this file's AI description: not its name, tags, AI tags, or facility.
      for (const role of ["guest", "viewer", "contributor", "approver", "admin"] as const) {
        as(role);
        const res = await libraryRoute.GET(jsonRequest("/api/library?q=courtyard", "GET"));
        const data = (await res.json()) as { assets: { id: string }[] };
        harness.dropAfter();
        assert.deepEqual(data.assets.map((a) => a.id), [ids.own], role);
      }
    });

    test("AI app tools never carry it, for any role that can connect", async () => {
      const calls: [RoleName, string, Record<string, unknown>][] = [
        ["viewer", "get_asset", { asset_id: ids.own }],
        ["viewer", "search_library", { query: "courtyard" }],
        ["viewer", "find_similar", { asset_id: ids.own }],
        ["contributor", "get_asset", { asset_id: ids.own }],
        ["contributor", "suggest_ai_tags", { asset_id: ids.own }],
        ["approver", "get_asset", { asset_id: ids.pending }],
        ["approver", "get_review_item", { asset_id: ids.pending }],
        ["approver", "list_review_queue", {}],
        ["admin", "get_asset", { asset_id: ids.own }],
      ];
      for (const [role, tool, args] of calls) {
        const out = await mcp(role, tool, args);
        assert.equal(out.status, 200, `${role} ${tool}`);
        assert.ok(!out.text.includes(CANARY_MARK), `${role} ${tool}: description leaked`);
      }
      const found = await mcp("viewer", "search_library", { query: "courtyard" });
      assert.match(found.text, new RegExp(ids.own), "AI app search still finds it by its description");
    });

    test("exports: analytics CSV is admin-only and has no description", async () => {
      for (const role of ["viewer", "contributor", "approver"] as const) {
        as(role);
        const res = await exportRoute.GET(jsonRequest("/api/analytics/export?report=downloads", "GET"));
        assert.equal(res.status, 403, role);
      }
      as("admin");
      const res = await exportRoute.GET(jsonRequest("/api/analytics/export?report=downloads", "GET"));
      assert.ok(!(await res.text()).includes(CANARY_MARK));
    });

    test("descriptions are still generated, stored, and embedded for a contributor's upload", async () => {
      as("contributor");
      const id = randomUUID();
      const res = await uploadRoute.POST(jsonRequest("/api/upload", "POST", { assets: [uploadPayload(id, "mural-day.jpg")] }));
      assert.equal(res.status, 200);
      await harness.flushAfter(); // the after-upload analysis and embedding
      const { rows } = await admin.query<{ description: string; status: string }>(
        `select description, status from asset_library.asset_ai_analysis where asset_id = $1`,
        [id],
      );
      assert.deepEqual(rows[0], { description: GENERATED, status: "done" });
      assert.ok(embeddedTexts.some((text) => text.includes(GENERATED)), "the description is part of the search embedding");
      const embedded = await admin.query(`select 1 from asset_library.asset_embeddings where asset_id = $1`, [id]);
      assert.equal(embedded.rowCount, 1);
      // The contributor who uploaded it does not get the text back (the file waits for review, so
      // they cannot open its page; the lib is asked directly); an Approver or an admin does.
      const { visionFileNote } = load<{ visionFileNote: (assetId: string, who: string) => Promise<{ description: string | null }> }>("lib/ai-analysis.ts");
      assert.equal((await visionFileNote(id, "contributor")).description, null);
      const approverNote = (await (await assetPagePropsAs("approver", id)).aiNote) as { description: string | null };
      assert.equal(approverNote.description, GENERATED);
      const adminNote = (await (await assetPagePropsAs("admin", id)).aiNote) as { description: string | null };
      assert.equal(adminNote.description, GENERATED);
    });
  });

  // -------------------------------------------------------------------------------------------
  // M5: Branding core assets
  // -------------------------------------------------------------------------------------------

  describe("M5: Branding core assets", () => {
    test("the core asset page lists its versions (viewers: approved only; approvers: all)", async () => {
      as("viewer");
      const viewerProps = (await coreAssetPage.default({ params: Promise.resolve({ id: ids.stacked }) })) as { props: unknown };
      const viewerText = await serialize(viewerProps);
      assert.match(viewerText, /Stacked · Orange/);
      assert.match(viewerText, /Stacked · White/);
      assert.doesNotMatch(viewerText, /Stacked · Black/, "pending version hidden from viewers");
      assert.doesNotMatch(viewerText, /Icon · Orange/, "other layouts are other core assets");
      assert.match(viewerText, /Alice Manor · Stacked/);

      as("approver");
      const approverText = await serialize(await coreAssetPage.default({ params: Promise.resolve({ id: ids.stacked }) }));
      assert.match(approverText, /Stacked · Black/);
    });

    test("an unknown core asset is 404; old Branding kit URLs still redirect to the brand page", async () => {
      as("viewer");
      await assert.rejects(coreAssetPage.default({ params: Promise.resolve({ id: randomUUID() }) }), (error: { digest?: string }) =>
        String(error.digest).includes("404"),
      );
      await assert.rejects(
        kitPage.default({ params: Promise.resolve({ id: ids.kit }), searchParams: Promise.resolve({}) }),
        (error: { digest?: string }) => String(error.digest).includes(`/branding/brand/${ids.kit}`),
      );
    });

    test("a Branding file page links to its core asset page", async () => {
      as("viewer");
      const props = await assetPageProps(ids["Alice_Manor_Stacked_Orange.png"]);
      assert.equal(props.coreAssetHref, `/branding/assets/${ids.stacked}`);
    });
  });

  // -------------------------------------------------------------------------------------------

  function uploadPayload(id: string, filename: string) {
    return {
      id,
      cloudinary_public_id: `asset-library/unassigned/${id}`,
      cloudinary_url: `https://res.cloudinary.com/demo/image/upload/v1/asset-library/unassigned/${id}.jpg`,
      filename,
      mime_type: "image/jpeg",
      file_size_bytes: 1000,
      content_sha256: id.replace(/-/g, "").padEnd(64, "a"),
    };
  }

  async function assetPageProps(id: string): Promise<Record<string, unknown>> {
    const element = (await assetPage.default({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) })) as {
      props: Record<string, unknown>;
    };
    harness.dropAfter();
    return element.props;
  }

  async function assetPagePropsAs(role: RoleName, id: string) {
    as(role);
    return assetPageProps(id);
  }
});

/**
 * Everything a server page would send to the browser, as text: props and children, with promises
 * resolved (streamed props are sent too).
 */
async function serialize(value: unknown): Promise<string> {
  const seen = new WeakSet<object>();
  const parts: string[] = [];
  async function walk(node: unknown, depth: number): Promise<void> {
    if (depth > 40 || node == null) return;
    if (typeof node === "string" || typeof node === "number" || typeof node === "boolean") {
      parts.push(String(node));
      return;
    }
    if (typeof node === "function" || typeof node !== "object") return;
    if (seen.has(node)) return;
    seen.add(node);
    if (node instanceof Promise) {
      await walk(await node.catch(() => null), depth + 1);
      return;
    }
    for (const [key, child] of Object.entries(node as Record<string, unknown>)) {
      if (key === "_owner" || key === "_store") continue;
      parts.push(key);
      await walk(child, depth + 1);
    }
  }
  await walk(value, 0);
  return parts.join(" ");
}
