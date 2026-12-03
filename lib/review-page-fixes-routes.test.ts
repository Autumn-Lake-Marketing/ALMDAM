/**
 * Review page fixes (Oct 26, 2026), called directly (no browser): routes, pages, server actions, the
 * AI reading, and the backfill, with real permission checks and real SQL on a database built from
 * every migration (lib/test-support/pg-harness.ts). Faked: sign-in plumbing and Next's request
 * helpers (lib/test-support/route-harness.ts), Cloudinary's byte check on upload, the AI provider
 * (a fixed reading the test sets), the picture bytes, and the Dropbox copy.
 *
 * What these prove:
 *   item 1   GET /api/review/stamp is for the Review queue and changes when a file arrives or a
 *            reading finishes, so a page holding edits can say the list changed.
 *   item 3   A finished reading writes its keywords as AI tags; a new reading replaces them; a tag a
 *            person removed stays removed; nothing is written while AI tagging is off; PHI flags do
 *            not change because of it; the backfill gives files with a reading and no AI tags their
 *            keywords (dry run counts only); Review rows carry the AI description only for people
 *            with "See AI descriptions", and say when the AI is still reading.
 *   item 4   Renaming before approval: saved by the server for people with Edit tags only, the
 *            extension kept, the uploaded name kept on the version, an asset.rename Activity row
 *            without the names; the Branding controls sit in a closed "Advanced" section.
 *   item 6   Approve all sends each file's "I checked the flagged areas": ticked files are approved
 *            and their PHI check recorded, unticked ones are refused by the server (unchanged rule)
 *            and say why, files with no PHI approve.
 *   item 9   Creators: changed on Review with the decision, by the person reviewing one file (that
 *            file only), never by contributors; required on outside upload links that ask for it
 *            (typed names, never linked to an account), on Dropbox imports, and never empty on AI
 *            uploads.
 *   item 10  The file page sends no "added by/when" or "approved by/when" below Approver.
 *   item 11  Display names: asked for before using the app, saved by the person or an admin, shown
 *            on Creators and found by search and suggestions; possible Creator matches are offered,
 *            confirmed, or dismissed by an admin and never linked on their own.
 *   migration  20261026120000_review_page_fixes.sql runs twice and grants only select and insert.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAiTag, seedAnalysis, seedAsset, seedUser, setSetting, type SeedUser } from "./test-support/seed";
import { reviewDecisionBody } from "./review-bulk-rules";
import type { Access } from "./access-grant-rules";

const skip = dbSkipReason();

type Handler = (request: Request, context?: unknown) => Promise<Response>;
type PageFn = (props: Record<string, unknown>) => Promise<unknown>;
type Notice = { ok: boolean; message: string };
type Reading = { description: string; keywords: string[]; phi?: { categories: string[]; reasons: string[] } };

describe("review page fixes: direct calls", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const routes = {} as Record<string, Record<string, Handler>>;
  const pages = {} as Record<string, { default: PageFn }>;
  let layout: { default: (props: { children: unknown }) => Promise<unknown> };
  let analyzeAsset: (id: string, options?: { force?: boolean }) => Promise<{ status: string }>;
  let reviewAiNotes: (assets: unknown[], who: Access) => Promise<Record<string, { reading: string; description: string | null }>>;
  let backfill: (options: { apply: boolean; limit: number }) => Promise<{ candidates: number; tagged: number; assetIds: string[] }>;
  let syncAiTags: (id: string, keywords: string[]) => Promise<string[]>;
  let listCreatorMatches: (userId: string) => Promise<{ nameKey: string; name: string; files: number }[]>;
  let saveOwnName: (prev: unknown, form: FormData) => Promise<Notice>;
  let saveName: (prev: unknown, form: FormData) => Promise<Notice>;
  let matchAction: (prev: unknown, form: FormData) => Promise<Notice>;
  const users = {} as Record<"admin" | "approver" | "approverNoTags" | "contributor" | "viewer" | "reviewer" | "jane" | "sam", SeedUser>;
  const dropboxCalls: { creators?: unknown }[] = [];
  let reading: Reading = { description: "", keywords: [] };

  function as(user: SeedUser | null) {
    harness.signInAs(user);
  }

  async function body<T = Record<string, unknown>>(res: Response): Promise<{ status: number; json: T }> {
    const json = (await res.json().catch(() => ({}))) as T;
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

  async function creatorsOf(assetId: string) {
    return adminQuery<{ name: string; email: string | null; user_id: string | null }>(
      db.adminUrl,
      `select name, email, user_id::text as user_id from asset_library.asset_creators where asset_id = $1 order by position, created_at`,
      [assetId],
    );
  }

  async function statusOf(assetId: string): Promise<string> {
    const [row] = await adminQuery<{ status: string }>(db.adminUrl, `select status::text as status from asset_library.assets where id = $1`, [assetId]);
    return row.status;
  }

  async function pendingImage(filename = `pending-${randomUUID().slice(0, 6)}.jpg`, mimeType = "image/jpeg"): Promise<string> {
    return seedAsset(admin, { filename, mimeType, status: "pending", uploadedBy: "up@autumnhc.net" });
  }

  /** An open possible-PHI flag on a file's current reading. */
  async function flagPhi(assetId: string): Promise<void> {
    await admin.query(
      `insert into asset_library.asset_ai_analysis (asset_id, status, model, description, keywords, visible_text, phi_flags, phi_reasons, phi_severity, source_fingerprint, analyzed_at)
       values ($1, 'done', 'anthropic/claude-haiku-5.5', 'A room sign.', '{}', 'Room 12', '{room_or_bed_number}', '{"A room number is visible"}', 'review', $2, now())
       on conflict (asset_id) do update set phi_severity = 'review', phi_flags = excluded.phi_flags, source_fingerprint = excluded.source_fingerprint`,
      [assetId, `fp-${assetId}`],
    );
  }

  async function filePage(user: SeedUser, assetId: string): Promise<Record<string, unknown>> {
    as(user);
    setRequestPath(`/assets/${assetId}`);
    const element = (await pages.asset.default({ params: Promise.resolve({ id: assetId }), searchParams: Promise.resolve({}) })) as {
      props: Record<string, unknown>;
    };
    harness.dropAfter();
    return element.props;
  }

  function uploadPayload(id: string, filename: string) {
    return {
      id,
      cloudinary_public_id: `asset-library/unassigned/${id}`,
      cloudinary_url: `https://res.cloudinary.com/demo/image/upload/v1/asset-library/unassigned/${id}.jpg`,
      filename,
      mime_type: "image/jpeg",
      file_size_bytes: 1000,
      content_sha256: id.replace(/-/g, "").padEnd(64, "b"),
    };
  }

  /** Audit rows are queued a moment after an action returns; let them queue, then run them. */
  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 30));
    await harness.flushAfter();
  }

  /** Admin-only server actions refuse everyone else the way pages do: forbidden() (a 403). */
  async function refused(run: () => Promise<Notice>): Promise<boolean> {
    try {
      const out = await run();
      return !out.ok;
    } catch (error) {
      return String((error as { digest?: unknown })?.digest ?? "").includes("403");
    } finally {
      harness.dropAfter();
    }
  }

  /** A file's Creators replaced in one transaction (a file is never left with none). */
  async function setCreatorsRaw(assetId: string, rows: { name: string; userId?: string | null; email?: string | null }[]): Promise<void> {
    const client = await admin.connect();
    try {
      await client.query("begin");
      await client.query(`delete from asset_library.asset_creators where asset_id = $1`, [assetId]);
      for (const [position, row] of rows.entries()) {
        await client.query(
          `insert into asset_library.asset_creators (asset_id, position, user_id, name, email, origin) values ($1, $2, $3, $4, $5, 'upload')`,
          [assetId, position, row.userId ?? null, row.name, row.email ?? null],
        );
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }

  function form(values: Record<string, string>): FormData {
    const data = new FormData();
    for (const [key, value] of Object.entries(values)) data.set(key, value);
    return data;
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_review_fixes");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    users.admin = await seedUser(admin, "ada.admin@autumnlakemarketing.com", "admin");
    users.approver = await seedUser(admin, "april.approver@autumnlakemarketing.com", "approver");
    users.approverNoTags = await seedUser(admin, "nate.notags@autumnlakemarketing.com", "approver");
    users.contributor = await seedUser(admin, "cory.contributor@autumnlakemarketing.com", "contributor");
    users.viewer = await seedUser(admin, "vic.viewer@autumnhc.net", "viewer");
    users.reviewer = await seedUser(admin, "rhea.reviewer@autumnhc.net", "viewer");
    users.jane = await seedUser(admin, "jane.d@autumnhc.net", "viewer");
    users.sam = await seedUser(admin, "sam.f@autumnhc.net", "contributor");
    await admin.query(
      `insert into asset_library.user_access_grants (user_id, capability, effect, updated_by_email) values ($1, 'edit_tags', 'remove', 'seed@test')`,
      [users.approverNoTags.id],
    );
    // Approve depends on the PHI check here, not on the photo-release checklist (tested elsewhere).
    await setSetting(admin, "photo_releases_require_checklist_on_approve", false);

    harness = installRouteHarness(db.appUrl);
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
    const gateway = load("lib/ai-gateway.ts");
    fakeModule("lib/ai-gateway.ts", {
      ...gateway,
      gatewayCredentialsPresent: async () => true,
      analyzeImages: async () => ({
        ok: true,
        model: "anthropic/claude-haiku-5.5",
        value: {
          description: reading.description,
          keywords: reading.keywords,
          visible_text: "",
          phi: reading.phi ?? { categories: [], reasons: [] },
          confidence: 0.9,
        },
      }),
      embedTexts: async (input: { values: string[] }) => ({ ok: true, vectors: input.values.map(() => Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0))) }),
      embedSearchQuery: async () => ({ ok: false, code: "auth" }),
    });
    fakeModule("lib/media-fetch.ts", {
      fetchMedia: async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { "content-type": "image/jpeg" } }),
    });
    const dropbox = load("lib/dropbox-server.ts");
    fakeModule("lib/dropbox-server.ts", {
      ...dropbox,
      resolveAccessToken: async () => ({ token: "dropbox-test-token", setCookie: null }),
      importDropboxFiles: async (input: { creators?: unknown }) => {
        dropboxCalls.push({ creators: input.creators });
        return { uploaded: 0, versioned: 0, skipped: 0, assets: [], duplicates: [], failed: [] };
      },
    });

    routes.review = load("app/api/review/[id]/route.ts");
    routes.stamp = load("app/api/review/stamp/route.ts");
    routes.asset = load("app/api/assets/[id]/route.ts");
    routes.aiTags = load("app/api/assets/[id]/ai-tags/route.ts");
    routes.creators = load("app/api/assets/[id]/creators/route.ts");
    routes.suggest = load("app/api/creators/route.ts");
    routes.upload = load("app/api/upload/route.ts");
    routes.dropbox = load("app/api/upload/dropbox/route.ts");
    routes.library = load("app/api/library/route.ts");
    pages.asset = load("app/(staff)/assets/[id]/page.tsx");
    pages.batch = load("app/(staff)/review/[batch]/page.tsx");
    pages.library = load("app/(staff)/page.tsx");
    layout = load("app/(staff)/layout.tsx");
    ({ analyzeAsset, reviewAiNotes } = load<{ analyzeAsset: typeof analyzeAsset; reviewAiNotes: typeof reviewAiNotes }>("lib/ai-analysis.ts"));
    ({ backfillAiTagsFromReadings: backfill, syncAiTagsFromKeywords: syncAiTags } = load<{
      backfillAiTagsFromReadings: typeof backfill;
      syncAiTagsFromKeywords: typeof syncAiTags;
    }>("lib/ai-tag-sync.ts"));
    ({ listCreatorMatches } = load<{ listCreatorMatches: typeof listCreatorMatches }>("lib/display-names.ts"));
    ({ saveOwnDisplayNameAction: saveOwnName } = load<{ saveOwnDisplayNameAction: typeof saveOwnName }>("app/(staff)/account/actions.ts"));
    ({ saveDisplayNameAction: saveName, creatorMatchAction: matchAction } = load<{
      saveDisplayNameAction: typeof saveName;
      creatorMatchAction: typeof matchAction;
    }>("app/(staff)/admin/access/actions.ts"));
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

  // ===========================================================================================
  // Items 3 and 12: AI tags from the image reading
  // ===========================================================================================

  describe("items 3 and 12: AI tags from the image reading", () => {
    let id = "";

    test("a finished reading writes its keywords as AI tags", async () => {
      id = await pendingImage("garden-party.jpg");
      reading = { description: "Residents enjoy the garden.", keywords: ["Garden", "flowers", "bench", "garden"] };
      assert.equal((await analyzeAsset(id)).status, "done");
      harness.dropAfter();
      assert.deepEqual(await aiTagsOf(id), ["bench", "flowers", "garden"]);
    });

    test("a new reading replaces them, and a tag a person removed stays removed", async () => {
      as(users.approver);
      setRequestPath(`/api/assets/${id}/ai-tags`);
      const removed = await body(await routes.aiTags.DELETE(jsonRequest(`/api/assets/${id}/ai-tags`, "DELETE", { name: "bench" }), params({ id })));
      assert.equal(removed.status, 200);
      const [row] = await adminQuery<{ removed_by_email: string }>(
        db.adminUrl,
        `select removed_by_email from asset_library.asset_ai_tag_removals where asset_id = $1 and name_key = 'bench'`,
        [id],
      );
      assert.equal(row?.removed_by_email, users.approver.email);
      reading = { description: "A picnic in the garden.", keywords: ["garden", "picnic", "Bench"] };
      assert.equal((await analyzeAsset(id, { force: true })).status, "done");
      harness.dropAfter();
      assert.deepEqual(await aiTagsOf(id), ["garden", "picnic"]);
    });

    test("running the sync again with the same keywords changes nothing", async () => {
      assert.deepEqual(await syncAiTags(id, ["garden", "picnic", "bench"]), ["garden", "picnic"]);
      assert.deepEqual(await syncAiTags(id, ["garden", "picnic", "bench"]), ["garden", "picnic"]);
      assert.deepEqual(await aiTagsOf(id), ["garden", "picnic"]);
    });

    test("with AI tagging off a reading leaves the AI tags as they are", async () => {
      await setSetting(admin, "ai_tagging_enabled", false);
      try {
        reading = { description: "Something else.", keywords: ["boat"] };
        await analyzeAsset(id, { force: true });
        harness.dropAfter();
        assert.deepEqual(await aiTagsOf(id), ["garden", "picnic"]);
      } finally {
        await setSetting(admin, "ai_tagging_enabled", true);
      }
    });

    test("keywords turned into AI tags do not add PHI flags on the next reading", async () => {
      const other = await pendingImage("lanyard.jpg");
      reading = { description: "A volunteer table.", keywords: ["badge", "monitor", "table"] };
      await analyzeAsset(other);
      reading = { description: "A volunteer table.", keywords: ["badge", "monitor", "table"] };
      await analyzeAsset(other, { force: true });
      harness.dropAfter();
      assert.deepEqual(await aiTagsOf(other), ["badge", "monitor", "table"]);
      const [row] = await adminQuery<{ phi_flags: string[]; phi_severity: string }>(
        db.adminUrl,
        `select phi_flags, phi_severity from asset_library.asset_ai_analysis where asset_id = $1`,
        [other],
      );
      assert.deepEqual(row.phi_flags, [], "the reading itself found nothing, and its own keywords do not count");
    });

    test("the backfill gives files with a reading and no AI tags their keywords; dry run only counts", async () => {
      const bare = await seedAsset(admin, { filename: "sunflower.jpg" });
      await seedAnalysis(admin, { assetId: bare, description: "A nurse with a sunflower.", keywords: ["sunflower", "nurse", "woman"] });
      const legacy = await seedAsset(admin, { filename: "legacy.jpg" });
      await seedAnalysis(admin, { assetId: legacy, description: "Old file.", keywords: ["lake"] });
      await seedAiTag(admin, legacy, "Lakeside");
      const empty = await seedAsset(admin, { filename: "empty.jpg" });
      await seedAnalysis(admin, { assetId: empty, description: "Nothing.", keywords: [] });

      const dry = await backfill({ apply: false, limit: 500 });
      assert.ok(dry.assetIds.includes(bare));
      assert.equal(dry.assetIds.includes(legacy) || dry.assetIds.includes(empty), false);
      assert.equal(dry.tagged, 0);
      assert.deepEqual(await aiTagsOf(bare), [], "a dry run writes nothing");

      const applied = await backfill({ apply: true, limit: 500 });
      assert.ok(applied.tagged >= 1);
      assert.deepEqual(await aiTagsOf(bare), ["nurse", "sunflower"], "gendered words stay out, as with the old tagger");
      assert.deepEqual(await aiTagsOf(legacy), ["Lakeside"], "files that already have AI tags are left alone");
      assert.equal((await backfill({ apply: false, limit: 500 })).assetIds.includes(bare), false, "running again skips it");
    });

    test("Review rows get the AI description only with 'See AI descriptions', and say when the AI is still reading", async () => {
      const batch = randomUUID();
      const read = await pendingImage("read.jpg");
      const fresh = await pendingImage("fresh.jpg");
      await admin.query(`update asset_library.assets set upload_batch_id = $1 where id = any($2::uuid[])`, [batch, [read, fresh]]);
      reading = { description: "Two residents paint a mural in the activity room.", keywords: ["mural", "painting"] };
      await analyzeAsset(read);
      harness.dropAfter();

      const pageAs = async (user: SeedUser) => {
        as(user);
        setRequestPath(`/review/batch:${batch}`);
        let tree = (await pages.batch.default({ params: Promise.resolve({ batch: `batch:${batch}` }), searchParams: Promise.resolve({}) })) as ReactElement;
        // One upload is drawn by ReviewGroupPage (a screen at a time, Nov 12, 2026).
        if (typeof tree.type === "function") tree = (await (tree.type as (props: unknown) => Promise<ReactElement>)(tree.props)) as ReactElement;
        harness.dropAfter();
        const children = (tree.props as { children: ReactElement[] }).children;
        return (children.find((child) => (child?.props as { aiNotes?: unknown })?.aiNotes) as ReactElement<{ aiNotes: Record<string, { reading: string; description: string | null }>; assets: { id: string; ai_tags: { name: string }[] }[] }>).props;
      };
      // Approvers see it by default since Oct 27, 2026 (item 3).
      const approverProps = await pageAs(users.approver);
      assert.match(approverProps.aiNotes[read].description ?? "", /paint a mural/);
      assert.deepEqual(approverProps.assets.find((a) => a.id === read)?.ai_tags.map((t) => t.name).sort(), ["mural", "painting"], "AI tags for everyone");
      assert.equal(approverProps.aiNotes[fresh].reading, "reading");
      assert.equal(approverProps.aiNotes[read].reading, "done");

      const adminProps = await pageAs(users.admin);
      assert.match(adminProps.aiNotes[read].description ?? "", /paint a mural/);

      // Without "See AI descriptions" (taken away) there is none; the lib reads the column only for them.
      const rows = [{ id: read, mime_type: "image/jpeg", filename: "read.jpg", cloudinary_url: "https://res.cloudinary.com/demo/image/upload/x.jpg", created_at: new Date().toISOString() }];
      const approverWithout: Access = { role: "approver", capabilities: ["review_queue", "approve_uploads", "edit_tags"] };
      assert.equal((await reviewAiNotes(rows, approverWithout))[read].description, null);
      const approverWithGrant: Access = { role: "approver", capabilities: ["review_queue", "approve_uploads", "edit_tags", "ai_description"] };
      assert.match((await reviewAiNotes(rows, approverWithGrant))[read].description ?? "", /mural/);
    });
  });

  // ===========================================================================================
  // Item 6: Approve all and the PHI tick
  // ===========================================================================================

  describe("item 6: Approve all sends each file's PHI tick", () => {
    test("ticked files approve and record the check; unticked ones are refused and say why; files without PHI approve", async () => {
      const ticked = await pendingImage("bingo.jpg");
      const unticked = await pendingImage("hallway.jpg");
      const clean = await pendingImage("mothers day.png", "image/png");
      await flagPhi(ticked);
      await flagPhi(unticked);
      const checks: Record<string, boolean> = { [ticked]: true };
      as(users.approver);
      const outcomes: Record<string, { status: number; json: { error?: string; blockers?: string[] } }> = {};
      // The same bodies the batch bar sends (lib/review-bulk-rules.ts), one file at a time.
      for (const id of [ticked, unticked, clean]) {
        setRequestPath(`/api/review/${id}`);
        const res = await routes.review.PATCH(
          jsonRequest(`/api/review/${id}`, "PATCH", reviewDecisionBody({ action: "approve", canEditLabels: false, facilityIds: [], tags: [], phiChecked: checks[id] === true })),
          params({ id }),
        );
        await harness.flushAfter();
        outcomes[id] = { status: res.status, json: (await res.json()) as { error?: string; blockers?: string[] } };
      }
      assert.equal(outcomes[ticked].status, 200);
      assert.equal(outcomes[clean].status, 200);
      assert.equal(outcomes[unticked].status, 409);
      assert.deepEqual(outcomes[unticked].json.blockers, ["phi_flags_unreviewed"]);
      assert.equal(await statusOf(ticked), "approved");
      assert.equal(await statusOf(clean), "approved");
      assert.equal(await statusOf(unticked), "pending", "the server rule is unchanged: PHI is acknowledged per file");
      const reviews = await adminQuery<{ asset_id: string; outcome: string; reviewed_by_email: string }>(
        db.adminUrl,
        `select asset_id::text as asset_id, outcome, reviewed_by_email from asset_library.asset_phi_reviews where asset_id = any($1::uuid[])`,
        [[ticked, unticked]],
      );
      assert.deepEqual(reviews.map((row) => [row.asset_id, row.outcome, row.reviewed_by_email]), [[ticked, "checked_on_approve", users.approver.email]]);
    });
  });

  // ===========================================================================================
  // Item 4: rename before approval; Branding controls under Advanced
  // ===========================================================================================

  describe("item 4: file name on Review rows", () => {
    test("an approver renames with the decision: the extension stays, the uploaded name stays on the version, Activity says renamed", async () => {
      const id = await pendingImage("IMG_2041.png", "image/png");
      as(users.approver);
      setRequestPath(`/api/review/${id}`);
      const res = await routes.review.PATCH(
        jsonRequest(`/api/review/${id}`, "PATCH", { action: "approve", facility_ids: [], tags: [], filename: "Mothers Day flyer.jpg", phi_checked: false }),
        params({ id }),
      );
      assert.equal(res.status, 200, await res.clone().text());
      await harness.flushAfter();
      const [asset] = await adminQuery<{ filename: string; status: string }>(db.adminUrl, `select filename, status::text as status from asset_library.assets where id = $1`, [id]);
      assert.deepEqual(asset, { filename: "Mothers Day flyer.png", status: "approved" });
      const versions = await adminQuery<{ filename: string }>(db.adminUrl, `select filename from asset_library.asset_versions where asset_id = $1`, [id]);
      assert.deepEqual(versions.map((row) => row.filename), ["IMG_2041.png"]);
      const audit = await adminQuery<{ action: string; actor_email: string; before: unknown; after: unknown; summary: string }>(
        db.adminUrl,
        `select action, actor_email, before, after, summary from asset_library.audit_log where asset_id = $1 and action = 'asset.rename'`,
        [id],
      );
      assert.equal(audit.length, 1);
      assert.equal(audit[0].actor_email, users.approver.email);
      assert.equal(JSON.stringify(audit[0]).includes("Mothers") || JSON.stringify(audit[0]).includes("IMG_2041"), false, "file names stay out of Activity");
    });

    test("without Edit tags a rename is refused, on Review and on the file page", async () => {
      const id = await pendingImage("IMG_9.jpg");
      as(users.approverNoTags);
      setRequestPath(`/api/review/${id}`);
      const refused = await body(await routes.review.PATCH(jsonRequest(`/api/review/${id}`, "PATCH", { action: "approve", filename: "Better" }), params({ id })));
      assert.equal(refused.status, 403);
      as(users.contributor);
      setRequestPath(`/api/assets/${id}`);
      assert.equal((await body(await routes.asset.PATCH(jsonRequest(`/api/assets/${id}`, "PATCH", { filename: "Better" }), params({ id })))).status, 403);
      const [row] = await adminQuery<{ filename: string; status: string }>(db.adminUrl, `select filename, status::text as status from asset_library.assets where id = $1`, [id]);
      assert.deepEqual(row, { filename: "IMG_9.jpg", status: "pending" });
    });

    test("a rename on its own (the row's Save changes) keeps the type and refuses an empty name", async () => {
      const id = await pendingImage("scan.png", "image/png");
      as(users.approver);
      setRequestPath(`/api/assets/${id}`);
      assert.equal((await body(await routes.asset.PATCH(jsonRequest(`/api/assets/${id}`, "PATCH", { filename: "   " }), params({ id })))).status, 400);
      const saved = await body<{ filename?: string }>(await routes.asset.PATCH(jsonRequest(`/api/assets/${id}`, "PATCH", { filename: "Spring.jpg" }), params({ id })));
      assert.equal(saved.status, 200);
      assert.equal(saved.json.filename, "Spring.png");
      assert.equal(await statusOf(id), "pending", "saving a name does not decide the file");
    });

    test("each row has a File name field, and the Branding controls sit in a closed Advanced section", async () => {
      const { ReviewClient } = load<{ ReviewClient: (props: Record<string, unknown>) => ReactElement }>("app/components/ReviewClient.tsx");
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { AppRouterContext } = require("next/dist/shared/lib/app-router-context.shared-runtime") as { AppRouterContext: React.Context<unknown> };
      const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
      const asset = {
        id: randomUUID(),
        cloudinary_public_id: "x",
        cloudinary_url: "",
        filename: "IMG_2041.png",
        mime_type: "image/png",
        file_size_bytes: 1000,
        status: "pending",
        source: "manual",
        upload_link_id: null,
        upload_link_name: null,
        facilities: [],
        tags: [],
        ai_tags: [{ name: "garden", confidence: null }],
        created_at: new Date().toISOString(),
        rejection_reason: null,
        embedded_metadata: null,
        media: { grid: "/g.png", detail: "/d.png", full: "/f.png", core: "", review: "/r.png", original: "" },
      };
      const html = renderToStaticMarkup(
        createElement(
          AppRouterContext.Provider,
          { value: router },
          createElement(ReviewClient, {
            view: "files",
            assets: [asset],
            facilities: [],
            today: "2026-10-26",
            coreEnabled: true,
            kits: [{ id: randomUUID(), name: "Alice Manor" }],
            creatorsByAsset: { [asset.id]: [{ name: "Studio North", email: null, user_id: null }] },
            aiNotes: { [asset.id]: { reading: "reading", description: null } },
            stamp: "s",
          }),
        ),
      );
      assert.match(html, /<label[^>]*>File name<\/label>/);
      assert.match(html, /value="IMG_2041"/);
      assert.match(html, />\.png</, "the extension is shown, not edited");
      const advanced = /<details[^>]*>([\s\S]*?)<\/details>/.exec(html)?.[0] ?? "";
      assert.doesNotMatch(advanced, /<details[^>]*\sopen/, "closed by default");
      assert.match(advanced, /Advanced/);
      assert.match(advanced, /Variant label/);
      assert.match(advanced, /Add to Branding/);
      const outside = html.replace(advanced, "");
      assert.doesNotMatch(outside, /Variant label/, "nothing Branding-related outside Advanced");
      assert.match(outside, /Creator/);
      assert.match(outside, /Studio North/);
      assert.match(outside, /AI is still reading this file/);
      assert.match(outside, /object-contain/, "thumbnails show the whole picture");
      assert.match(outside, /sticky/, "the batch bar is pinned");
      assert.match(outside, /0 selected · 1 left/);
    });
  });

  // ===========================================================================================
  // Item 9: Creators
  // ===========================================================================================

  describe("item 9: Creator on Review and on every upload path", () => {
    test("Review saves a changed Creator with the decision; an empty list is refused and nothing changes", async () => {
      const id = await pendingImage("flyer.jpg");
      as(users.approver);
      setRequestPath(`/api/review/${id}`);
      const empty = await body(await routes.review.PATCH(jsonRequest(`/api/review/${id}`, "PATCH", { action: "approve", creators: [] }), params({ id })));
      assert.equal(empty.status, 400);
      assert.equal(await statusOf(id), "pending");
      const res = await routes.review.PATCH(
        jsonRequest(`/api/review/${id}`, "PATCH", { action: "restrict", creators: [{ name: "Studio North" }, { user_id: users.contributor.id }] }),
        params({ id }),
      );
      assert.equal(res.status, 200, await res.clone().text());
      harness.dropAfter();
      assert.equal(await statusOf(id), "restricted");
      assert.deepEqual((await creatorsOf(id)).map((c) => [c.name, c.user_id]), [
        ["Studio North", null],
        [users.contributor.email, users.contributor.id],
      ]);
    });

    test("the person asked to review one file can change its Creator, on that file only and only while the request is open", async () => {
      const mine = await pendingImage("asked.jpg");
      const other = await pendingImage("not-asked.jpg");
      await admin.query(
        `insert into asset_library.review_requests (asset_id, reviewer_user_id, reviewer_email, requested_by_email) values ($1, $2, $3, $4)`,
        [mine, users.reviewer.id, users.reviewer.email, users.approver.email],
      );
      const change = async (assetId: string) => {
        as(users.reviewer);
        setRequestPath(`/api/assets/${assetId}/creators`);
        return (await body(await routes.creators.PATCH(jsonRequest(`/api/assets/${assetId}/creators`, "PATCH", { creators: [{ name: "Agency X" }] }), params({ id: assetId })))).status;
      };
      assert.equal(((await filePage(users.reviewer, mine)).actions as { editCreators: boolean }).editCreators, true);
      assert.equal(await change(mine), 200);
      assert.deepEqual((await creatorsOf(mine)).map((c) => c.name), ["Agency X"]);
      assert.equal(await change(other), 403);
      // Someone approves it: the request closes and so does the right.
      await admin.query(`update asset_library.assets set status = 'approved' where id = $1`, [mine]);
      assert.equal(await change(mine), 403);
      as(users.contributor);
      setRequestPath(`/api/assets/${other}/creators`);
      assert.equal((await body(await routes.creators.PATCH(jsonRequest(`/api/assets/${other}/creators`, "PATCH", { creators: [{ name: "Me" }] }), params({ id: other })))).status, 403);
    });

    test("outside upload links that require Who made this? refuse a blank one, take typed names, and never link them to an account", async () => {
      // Required per link since 20261027120000 (default off; see lib/upload-link-creator-routes.test.ts).
      const token = randomUUID();
      await admin.query(`insert into asset_library.upload_links (token, name, require_creator) values ($1, 'Spring event', true)`, [token]);
      as(null);
      setRequestPath("/api/upload");
      const missing = await body<{ error?: string }>(
        await routes.upload.POST(jsonRequest("/api/upload", "POST", { upload_link_token: token, submitter_name: "Jo", assets: [uploadPayload(randomUUID(), "a.jpg")] })),
      );
      assert.equal(missing.status, 400);
      assert.match(missing.json.error ?? "", /Who made this\?/);
      const account = await body(
        await routes.upload.POST(
          jsonRequest("/api/upload", "POST", { upload_link_token: token, creators: [{ user_id: users.approver.id }], assets: [uploadPayload(randomUUID(), "b.jpg")] }),
        ),
      );
      assert.equal(account.status, 400);
      const id = randomUUID();
      const ok = await routes.upload.POST(
        jsonRequest("/api/upload", "POST", {
          upload_link_token: token,
          submitter_name: "Jo Visitor",
          creators: ["Jo Visitor", `April <${users.approver.email}>`],
          assets: [uploadPayload(id, "c.jpg")],
        }),
      );
      assert.equal(ok.status, 200, await ok.clone().text());
      harness.dropAfter();
      assert.deepEqual((await creatorsOf(id)).map((c) => [c.name, c.email, c.user_id]), [
        ["Jo Visitor", null, null],
        ["April", users.approver.email, null],
      ]);
    });

    test("staff uploads and Dropbox imports take Who made this?, defaulting to the person and never empty", async () => {
      as(users.contributor);
      setRequestPath("/api/upload/dropbox");
      const files = [{ link: "https://dl.dropboxusercontent.com/s/abc/photo.jpg", name: "photo.jpg", bytes: 1000 }];
      const chosen = await routes.dropbox.POST(jsonRequest("/api/upload/dropbox", "POST", { mode: "import", files, creators: [{ name: "Studio North" }] }));
      assert.equal(chosen.status, 200, await chosen.clone().text());
      assert.deepEqual(dropboxCalls.at(-1)?.creators, [{ userId: null, name: "Studio North", email: null }]);
      const empty = await body(await routes.dropbox.POST(jsonRequest("/api/upload/dropbox", "POST", { mode: "import", files, creators: [] })));
      assert.equal(empty.status, 400);
      const defaulted = await routes.dropbox.POST(jsonRequest("/api/upload/dropbox", "POST", { mode: "import", files }));
      assert.equal(defaulted.status, 200);
      assert.deepEqual(dropboxCalls.at(-1)?.creators, [{ userId: users.contributor.id, name: users.contributor.email, email: users.contributor.email }]);
      setRequestPath("/api/upload");
      // A Branding upload goes through the same route: an empty list is refused before anything else.
      const branding = await body(
        await routes.upload.POST(
          jsonRequest("/api/upload", "POST", { core_kit: { name: "Kit" }, creators: [], assets: [uploadPayload(randomUUID(), "logo.jpg")] }),
        ),
      );
      assert.equal(branding.status, 400);
    });

    test("AI app uploads offer Who made this? and refuse an empty one", async () => {
      const { createPersonalKey } = load<{ createPersonalKey: (input: { userId: string; name: string; levels: string[]; expiresAt: Date | null }) => Promise<{ token: string }> }>(
        "lib/ai-connections.ts",
      );
      await setSetting(admin, "ai_connector_enabled", true);
      await admin.query(`insert into asset_library.ai_user_overrides (user_id, max_level) values ($1, 'admin') on conflict (user_id) do nothing`, [users.contributor.id]);
      const { token } = await createPersonalKey({ userId: users.contributor.id, name: "creators test", levels: ["read", "contribute"], expiresAt: null });
      const mcp = load<{ POST: Handler }>("app/api/mcp/route.ts");
      const call = async (method: string, extra: Record<string, unknown>) => {
        const res = await mcp.POST(
          jsonRequest(
            "/api/mcp",
            "POST",
            { jsonrpc: "2.0", id: 1, method, params: extra },
            { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" },
          ),
        );
        const text = await res.text();
        harness.dropAfter();
        return JSON.parse(text) as { result?: { tools?: { name: string; inputSchema: { properties: Record<string, unknown> } }[]; isError?: boolean }; error?: unknown };
      };
      const listed = await call("tools/list", {});
      for (const name of ["finish_upload", "import_from_dropbox"]) {
        const tool = listed.result?.tools?.find((t) => t.name === name);
        assert.ok(tool, name);
        assert.ok("creators" in (tool?.inputSchema.properties ?? {}), `${name} takes creators`);
      }
      const empty = await call("tools/call", { name: "finish_upload", arguments: { upload_id: randomUUID(), creators: [] } });
      assert.ok(empty.error || empty.result?.isError, "an empty Who made this? is refused");
    });
  });

  // ===========================================================================================
  // Item 10: what the file page sends below Approver
  // ===========================================================================================

  describe("item 10: the file page for viewers and contributors", () => {
    test("added by/when and approved by/when are not sent below Approver; approvers and admins still get them", async () => {
      const id = await seedAsset(admin, { filename: "lobby.jpg", uploadedBy: "uploader.person@autumnhc.net" });
      await admin.query(`update asset_library.assets set approved_by = 'boss.person@autumnhc.net', approved_at = now() where id = $1`, [id]);
      for (const user of [users.viewer, users.contributor]) {
        const props = await filePage(user, id);
        const asset = props.asset as Record<string, unknown> & { versions: Record<string, unknown>[] };
        assert.equal(asset.uploaded_by, null, user.role);
        assert.equal(asset.approved_by, null);
        assert.equal(asset.approved_at, null);
        assert.equal(asset.created_at, "");
        for (const version of asset.versions) {
          assert.equal(version.uploaded_by, null);
          assert.equal(version.created_at, "");
        }
        const text = JSON.stringify(props);
        assert.equal(text.includes("uploader.person@") || text.includes("boss.person@"), false, `${user.role}: nowhere in the page data`);
      }
      for (const user of [users.approver, users.admin]) {
        const asset = (await filePage(user, id)).asset as Record<string, unknown>;
        assert.equal(asset.uploaded_by, "uploader.person@autumnhc.net", user.role);
        // Who approved it, and when, is for Admins only since batch 10-29b (item 13).
        assert.equal(asset.approved_by, user.role === "admin" ? "boss.person@autumnhc.net" : null, user.role);
        assert.equal(Boolean(asset.approved_at), user.role === "admin", user.role);
        assert.ok(asset.created_at);
      }
      // The Library page does not send the uploader to viewers either (the card's loading view uses it).
      as(users.viewer);
      setRequestPath("/");
      const page = (await pages.library.default({ searchParams: Promise.resolve({}) })) as unknown as {
        props: { children: { type: (p: unknown) => Promise<ReactElement<{ initialAssets: { id: string; uploaded_by?: unknown }[] }>>; props: unknown } };
      };
      const library = await page.props.children.type(page.props.children.props);
      harness.dropAfter();
      const card = library.props.initialAssets.find((a) => a.id === id);
      assert.ok(card);
      assert.equal(card?.uploaded_by, null);
    });
  });

  // ===========================================================================================
  // Item 11: display names
  // ===========================================================================================

  describe("item 11: names, not emails", () => {
    function findText(node: unknown, needle: string, depth = 0): boolean {
      if (depth > 40 || node == null) return false;
      if (typeof node === "string") return node.includes(needle);
      if (Array.isArray(node)) return node.some((child) => findText(child, needle, depth + 1));
      if (typeof node === "object" && "props" in (node as object)) {
        const props = (node as { props: Record<string, unknown> }).props;
        return Object.values(props).some((value) => findText(value, needle, depth + 1));
      }
      return false;
    }

    test("someone without a display name is asked for it before using the app; the header then shows it", async () => {
      as(users.viewer);
      setRequestPath("/");
      const before = await layout.default({ children: "PAGE" });
      harness.dropAfter();
      assert.equal(findText(before, "What should we call you?"), true);
      assert.equal(findText(before, "PAGE"), false, "the page waits for the name");

      const bad = await saveOwnName(null, form({ display_name: "vic@autumnhc.net" }));
      assert.equal(bad.ok, false);
      const good = await saveOwnName(null, form({ display_name: "  Vic   Viewer " }));
      assert.equal(good.ok, true, good.message);
      await settle();
      const [row] = await adminQuery<{ display_name: string }>(db.adminUrl, `select display_name from asset_library.app_users where id = $1`, [users.viewer.id]);
      assert.equal(row.display_name, "Vic Viewer");
      const audit = await adminQuery<{ action: string }>(db.adminUrl, `select action from asset_library.audit_log where entity_id = $1 and action = 'user.display_name'`, [users.viewer.id]);
      assert.equal(audit.length, 1);

      as(users.viewer);
      const afterName = await layout.default({ children: "PAGE" });
      harness.dropAfter();
      assert.equal(findText(afterName, "PAGE"), true);
      assert.equal(findText(afterName, "What should we call you?"), false);
      assert.equal(findText(afterName, "Vic Viewer"), true, "the header uses the name");
    });

    test("admins set someone's display name in Admin → Access; nobody else can", async () => {
      as(users.contributor);
      setRequestPath("/admin/access");
      assert.equal(await refused(() => saveName(null, form({ user_id: users.sam.id, display_name: "Sam" }))), true);
      as(users.admin);
      const saved = await saveName(null, form({ user_id: users.contributor.id, display_name: "Cory Contributor" }));
      assert.equal(saved.ok, true, saved.message);
      harness.dropAfter();
    });

    test("Creators show the person's current display name, and search and suggestions find them by it", async () => {
      const id = await seedAsset(admin, { filename: "mural-wall.jpg", uploadedBy: users.contributor.email });
      await setCreatorsRaw(id, [{ name: users.contributor.email, userId: users.contributor.id, email: users.contributor.email }]);
      const props = await filePage(users.viewer, id);
      assert.deepEqual((props.asset as { creators: { name: string }[] }).creators.map((c) => c.name), ["Cory Contributor"]);

      as(users.viewer);
      setRequestPath("/api/library");
      const found = await body<{ assets: { id: string }[] }>(await routes.library.GET(jsonRequest("/api/library?q=cory%20contributor", "GET")));
      assert.ok(found.json.assets.some((a) => a.id === id), "keyword search matches the display name");

      as(users.approver);
      setRequestPath("/api/creators");
      const suggested = await body<{ suggestions: { user_id: string | null; name: string }[] }>(await routes.suggest.GET(jsonRequest("/api/creators?q=cory%20c", "GET")));
      assert.deepEqual(
        suggested.json.suggestions.filter((s) => s.user_id).map((s) => [s.user_id, s.name]),
        [[users.contributor.id, "Cory Contributor"]],
      );
    });

    test("an upload credits the uploader by their display name when they gave no other", async () => {
      as(users.contributor);
      setRequestPath("/api/upload");
      const id = randomUUID();
      const res = await routes.upload.POST(jsonRequest("/api/upload", "POST", { assets: [uploadPayload(id, "picnic.jpg")] }));
      assert.equal(res.status, 200, await res.clone().text());
      harness.dropAfter();
      assert.deepEqual((await creatorsOf(id)).map((c) => [c.name, c.user_id]), [["Cory Contributor", users.contributor.id]]);
    });

    test("typed Creator names matching a display name are offered to an admin, never linked on their own; dismiss and confirm", async () => {
      const typed = async (name: string) => {
        const id = await seedAsset(admin, { filename: `${name.replace(/\s+/g, "-")}-${randomUUID().slice(0, 4)}.jpg` });
        await setCreatorsRaw(id, [{ name }]);
        return id;
      };
      const janeFiles = [await typed("Jane Doe"), await typed("jane  doe")];
      as(users.jane);
      assert.equal((await saveOwnName(null, form({ display_name: "Jane Doe" }))).ok, true);
      harness.dropAfter();
      for (const id of janeFiles) assert.equal((await creatorsOf(id))[0].user_id, null, "setting a name links nothing");
      const [match] = await listCreatorMatches(users.jane.id);
      assert.deepEqual([match.nameKey, match.files], ["jane doe", 2]);

      as(users.viewer);
      setRequestPath("/admin/access");
      assert.equal(await refused(() => matchAction(null, form({ user_id: users.jane.id, name_key: match.nameKey, decision: "dismiss" }))), true, "admins only");
      assert.equal((await listCreatorMatches(users.jane.id)).length, 1, "nothing changed");
      as(users.admin);
      assert.equal((await matchAction(null, form({ user_id: users.jane.id, name_key: match.nameKey, decision: "dismiss" }))).ok, true);
      await settle();
      assert.deepEqual(await listCreatorMatches(users.jane.id), [], "a dismissed match is not offered again");
      for (const id of janeFiles) assert.equal((await creatorsOf(id))[0].user_id, null);

      // Confirm: Sam's typed files now list Sam; a file that already listed Sam keeps one entry.
      const samTyped = await typed("Sam Freelance");
      const samBoth = await typed("Sam Freelance");
      await admin.query(
        `insert into asset_library.asset_creators (asset_id, position, user_id, name, email, origin) values ($1, 1, $2, $3, $3, 'upload')`,
        [samBoth, users.sam.id, users.sam.email],
      );
      as(users.sam);
      assert.equal((await saveOwnName(null, form({ display_name: "Sam Freelance" }))).ok, true);
      harness.dropAfter();
      const [samMatch] = await listCreatorMatches(users.sam.id);
      assert.equal(samMatch.files, 2);
      as(users.admin);
      const confirmed = await matchAction(null, form({ user_id: users.sam.id, name_key: samMatch.nameKey, decision: "confirm" }));
      assert.equal(confirmed.ok, true, confirmed.message);
      await settle();
      assert.deepEqual((await creatorsOf(samTyped)).map((c) => [c.user_id, c.email]), [[users.sam.id, users.sam.email]]);
      assert.deepEqual((await creatorsOf(samBoth)).map((c) => [c.user_id, c.email]), [[users.sam.id, users.sam.email]]);
      assert.deepEqual(await listCreatorMatches(users.sam.id), []);
      const audit = await adminQuery<{ action: string }>(db.adminUrl, `select action from asset_library.audit_log where entity_id = $1 and action like 'user.creator_match_%'`, [users.sam.id]);
      assert.deepEqual(audit.map((row) => row.action), ["user.creator_match_confirm"]);
    });
  });

  // ===========================================================================================
  // Item 1: the Review stamp
  // ===========================================================================================

  describe("item 1: the Review queue stamp", () => {
    async function stampAs(user: SeedUser) {
      as(user);
      setRequestPath("/api/review/stamp");
      return body<{ stamp?: string; pending?: number }>(await routes.stamp.GET(jsonRequest("/api/review/stamp", "GET")));
    }

    test("only the Review queue reads it, and it changes when a file arrives or a reading finishes", async () => {
      assert.equal((await stampAs(users.viewer)).status, 403);
      const first = await stampAs(users.approver);
      assert.equal(first.status, 200);
      const id = await pendingImage("new-upload.jpg");
      const second = await stampAs(users.approver);
      assert.notEqual(second.json.stamp, first.json.stamp);
      assert.equal(second.json.pending, (first.json.pending ?? 0) + 1);
      reading = { description: "A new file.", keywords: ["new"] };
      await analyzeAsset(id);
      harness.dropAfter();
      assert.notEqual((await stampAs(users.approver)).json.stamp, second.json.stamp);
    });
  });

  // ===========================================================================================
  // The migration
  // ===========================================================================================

  test("migration 20261026120000 runs twice and gives the app role select and insert only", async () => {
    const file = migrationFiles().filter((name) => name.includes("20261026120000_review_page_fixes"));
    assert.equal(file.length, 1);
    await applyMigrations(db.adminUrl, file);
    for (const table of ["asset_ai_tag_removals", "creator_match_dismissals"]) {
      const [row] = await adminQuery<{ s: boolean; i: boolean; u: boolean; d: boolean }>(
        db.adminUrl,
        `select has_table_privilege('asset_library_app', $1, 'select') as s, has_table_privilege('asset_library_app', $1, 'insert') as i,
                has_table_privilege('asset_library_app', $1, 'update') as u, has_table_privilege('asset_library_app', $1, 'delete') as d`,
        [`asset_library.${table}`],
      );
      assert.deepEqual(row, { s: true, i: true, u: false, d: false }, table);
    }
    const columns = await adminQuery<{ table_name: string; column_name: string }>(
      db.adminUrl,
      `select table_name, column_name from information_schema.columns
        where table_schema = 'asset_library' and ((table_name = 'app_users' and column_name = 'display_name') or (table_name = 'dropbox_r2_jobs' and column_name = 'creators'))
        order by table_name`,
    );
    assert.deepEqual(columns.map((row) => row.table_name), ["app_users", "dropbox_r2_jobs"]);
  });
});
