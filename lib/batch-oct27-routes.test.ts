/**
 * Batch of Oct 27, 2026, called directly (no browser) on a database built from every migration
 * (lib/test-support/pg-harness.ts). Faked: sign-in plumbing and Next's request helpers
 * (lib/test-support/route-harness.ts), the AI provider (it records what it was sent), R2 reads
 * (they return a three-page PDF), and rendition fetches.
 *
 *   item 2   Branding cards for "logo": the searcher's own facility first (profile facility), else
 *            Corporate; Windsor, the most downloaded kit, is nobody's default.
 *   item 3   Approvers see the AI description on the file page and on Review; Viewers do not; an
 *            Admin whose "See AI descriptions" was taken away does not.
 *   item 4   The Review list says who was asked to review a file, and whether they answered.
 *   item 10  GET /api/assets/[id]/pdf-pages: every page, clean or watermarked as the file is; the AI
 *            reading of a PDF gets the text of every page, so its description covers page 3.
 *   item 11  Renaming with Approve (the file page's Review card uses PATCH /api/review/[id]); the
 *            Library shows the new name; Approve without a rename still works.
 *   item 12  GET /api/search/peek: top matches the person may open, not recorded as a search.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import type { ReactElement } from "react";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAnalysis, seedAsset, seedKit, seedKitFile, seedUser, setSetting, type SeedUser } from "./test-support/seed";
import { multiPagePdf } from "./test-support/pdf-fixture";

const skip = dbSkipReason();

type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Card = { kind: string; id: string; title: string; href: string };
type PageFn = (props: { params?: Promise<Record<string, string>>; searchParams: Promise<Record<string, string>> }) => Promise<unknown>;

const PDF = multiPagePdf([
  ["Spring open house", "Welcome to Alice Manor."],
  ["Schedule", "Garden tour at noon."],
  ["Last page", "Lighthouse painting class in the art room."],
]);

describe("batch Oct 27: Branding by facility, AI description, review asks, PDFs, rename, header search", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const users = {} as Record<"admin" | "adminNoDesc" | "approver" | "viewer" | "aliceViewer" | "reviewer" | "guest", SeedUser>;
  const facilities = {} as Record<string, string>;
  const routes = {} as Record<string, Record<string, Handler>>;
  const pages = {} as Record<string, { default: PageFn }>;
  const sentToAi: { documentText?: { instruction: string; text: string } | null }[] = [];
  let visionFileNote: (id: string, who: unknown) => Promise<{ description: string | null }>;
  let analyzeAsset: (id: string, options?: { force?: boolean }) => Promise<{ status: string; code?: string }>;
  let clearCaches: () => void;

  async function facility(name: string): Promise<string> {
    const { rows } = await admin.query<{ id: string }>(
      `insert into asset_library.facilities (name) values ($1) on conflict (name) do update set name = excluded.name returning id::text as id`,
      [name],
    );
    facilities[name] = rows[0].id;
    return rows[0].id;
  }

  async function kit(name: string, prefix: string, layouts: string[], downloads = 0): Promise<string> {
    const kitId = await seedKit(admin, name);
    for (const [position, layout] of layouts.entries()) {
      const file = await seedAsset(admin, {
        uploadedBy: "core-folder-import",
        filename: `${prefix}_${layout.replace(/ /g, "_")}_Two_Color.png`,
        mimeType: "image/png",
      });
      await seedKitFile(admin, { kitId, assetId: file, label: `${layout} · Two Color`, position, layout });
      for (let i = 0; i < downloads; i += 1) {
        await admin.query(`insert into asset_library.download_events (asset_id, user_email) values ($1, $2)`, [file, `fan${i}@autumnhc.net`]);
      }
    }
    return kitId;
  }

  function as(user: SeedUser | null) {
    harness.signInAs(user);
  }

  async function call(route: string, method: string, user: SeedUser | null, url: string, body?: unknown, ctx?: Record<string, string>) {
    as(user);
    setRequestPath(url.split("?")[0]);
    const res = await routes[route][method](jsonRequest(url, method, body), ctx ? params(ctx) : undefined);
    harness.dropAfter();
    const text = await res.text();
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: res.status, json: json as Record<string, unknown> };
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_batch_oct27");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    users.admin = await seedUser(admin, "ada.admin@autumnlakemarketing.com", "admin");
    users.adminNoDesc = await seedUser(admin, "abe.admin@autumnlakemarketing.com", "admin");
    users.approver = await seedUser(admin, "april.approver@autumnlakemarketing.com", "approver");
    users.viewer = await seedUser(admin, "vic.viewer@autumnhc.net", "viewer");
    users.aliceViewer = await seedUser(admin, "ali.viewer@autumnhc.net", "viewer");
    users.reviewer = await seedUser(admin, "rhea.reviewer@autumnhc.net", "contributor");
    users.guest = await seedUser(admin, "gus.guest@example.com", "guest");
    await admin.query(
      `insert into asset_library.user_access_grants (user_id, capability, effect, updated_by_email) values ($1, 'ai_description', 'remove', 'seed@test')`,
      [users.adminNoDesc.id],
    );
    await admin.query(`update asset_library.app_users set display_name = 'Rhea Reviewer' where id = $1`, [users.reviewer.id]).catch(() => undefined);
    await facility("Alice Manor");
    await facility("Windsor");
    await admin.query(`update asset_library.app_users set facility_id = $2 where id = $1`, [users.aliceViewer.id, facilities["Alice Manor"]]);

    // Item 2: Windsor is by far the most downloaded kit.
    await kit("Facility · Windsor", "WI", ["Stacked", "Horizontal"], 25);
    await kit("Facility · Alice Manor", "AM", ["Stacked", "Horizontal", "Digital"]);
    await kit("Corporate · Stacked", "AL", ["Stacked"], 2);
    await kit("Corporate · Horizontal", "AL", ["Horizontal"], 2);

    // Approve here depends on the PHI check, not on the photo-release checklist (tested elsewhere).
    await setSetting(admin, "photo_releases_require_checklist_on_approve", false);

    harness = installRouteHarness(db.appUrl);
    const r2 = load<Record<string, unknown>>("lib/r2.ts");
    fakeModule("lib/r2.ts", { ...r2, readObjectBytes: async () => PDF });
    const gateway = load<Record<string, unknown>>("lib/ai-gateway.ts");
    fakeModule("lib/ai-gateway.ts", {
      ...gateway,
      gatewayCredentialsPresent: async () => true,
      analyzeImages: async (input: { documentText?: { instruction: string; text: string } | null }) => {
        sentToAi.push({ documentText: input.documentText ?? null });
        const text = input.documentText?.text ?? "";
        return {
          ok: true,
          model: "anthropic/claude-haiku-5.5",
          value: {
            description: text.includes("Lighthouse") ? "An open house brochure ending with a lighthouse painting class." : "An open house brochure.",
            keywords: ["brochure"],
            visible_text: "",
            phi: { categories: [], reasons: [] },
            confidence: "high",
          },
        };
      },
      embedTexts: async (input: { values: string[] }) => ({ ok: true, vectors: input.values.map(() => Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0))) }),
      embedSearchQuery: async () => ({ ok: false, code: "auth" }),
    });
    fakeModule("lib/media-fetch.ts", {
      fetchMedia: async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { "content-type": "image/jpeg" } }),
    });

    routes.library = load("app/api/library/route.ts");
    routes.pdfPages = load("app/api/assets/[id]/pdf-pages/route.ts");
    routes.review = load("app/api/review/[id]/route.ts");
    routes.askReview = load("app/api/review-requests/route.ts");
    routes.reviewRequest = load("app/api/review-requests/[id]/route.ts");
    routes.peek = load("app/api/search/peek/route.ts");
    pages.asset = load("app/(staff)/assets/[id]/page.tsx");
    pages.review = load("app/(staff)/review/page.tsx");
    ({ visionFileNote, analyzeAsset } = load<{ visionFileNote: typeof visionFileNote; analyzeAsset: typeof analyzeAsset }>("lib/ai-analysis.ts"));
    const ranking = load<{ clearRankingCache: () => void }>("lib/search-ranking.ts");
    const suggest = load<{ clearSuggestCache: () => void }>("lib/search-suggest.ts");
    clearCaches = () => {
      ranking.clearRankingCache();
      suggest.clearSuggestCache();
    };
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

  // -------------------------------------------------------------------------------------------
  // Item 2
  // -------------------------------------------------------------------------------------------

  describe("item 2: Branding cards follow the searcher's facility", () => {
    async function cards(user: SeedUser, q: string): Promise<Card[]> {
      clearCaches();
      const res = await call("library", "GET", user, `/api/library?q=${encodeURIComponent(q)}`);
      assert.equal(res.status, 200);
      return res.json.branding as Card[];
    }

    test("someone at Alice Manor searching 'logo' sees Alice Manor's logos first", async () => {
      const shown = await cards(users.aliceViewer, "logo");
      assert.ok(shown.length > 0);
      assert.ok(shown.every((card) => card.title.startsWith("Alice Manor")), JSON.stringify(shown.map((c) => c.title)));
      assert.deepEqual(shown.map((card) => card.title), ["Alice Manor · Stacked", "Alice Manor · Horizontal", "Alice Manor · Digital"]);
    });

    test("someone with no facility sees the corporate logos; Windsor is not the default", async () => {
      const shown = await cards(users.viewer, "logo");
      assert.deepEqual(shown.map((card) => card.title), ["Corporate · Stacked", "Corporate · Horizontal"]);
      assert.ok(shown.every((card) => card.href.startsWith("/branding/brand/corporate")));
      assert.ok(!shown.some((card) => card.title.includes("Windsor")));
    });

    test("naming a facility still shows that facility, whoever searches", async () => {
      const shown = await cards(users.aliceViewer, "windsor");
      assert.ok(shown.length > 0 && shown.every((card) => card.title.startsWith("Windsor")));
    });
  });

  // -------------------------------------------------------------------------------------------
  // Item 3
  // -------------------------------------------------------------------------------------------

  describe("item 3: the AI description for Approvers", () => {
    let id = "";
    before(async () => {
      id = await seedAsset(admin, { filename: "sunflower.jpg" });
      await seedAnalysis(admin, { assetId: id, description: "MARKER-DESCRIPTION a nurse hands a resident a sunflower." });
    });

    async function filePage(user: SeedUser) {
      as(user);
      setRequestPath(`/assets/${id}`);
      const element = (await pages.asset.default({ params: Promise.resolve({ id }), searchParams: Promise.resolve({}) })) as {
        props: { showAiDescription: boolean; aiNote: Promise<{ description: string | null }> };
      };
      harness.dropAfter();
      return { show: element.props.showAiDescription, note: await element.props.aiNote };
    }

    test("an Approver with the Review queue sees it on the file page, without a grant", async () => {
      const page = await filePage(users.approver);
      assert.equal(page.show, true);
      assert.match(page.note.description ?? "", /MARKER-DESCRIPTION/);
    });

    test("a Viewer does not, and an Admin whose 'See AI descriptions' was taken away does not", async () => {
      for (const user of [users.viewer, users.adminNoDesc]) {
        const page = await filePage(user);
        assert.equal(page.show, false, user.email);
        assert.equal(page.note.description, null, user.email);
      }
      const plain = await filePage(users.admin);
      assert.match(plain.note.description ?? "", /MARKER-DESCRIPTION/);
    });

    test("the Review rows' notes carry it for Approvers (reviewAiNotes)", async () => {
      type Row = { id: string; mime_type: string; filename: string; cloudinary_url: string; created_at: string };
      const { reviewAiNotes } = load<{ reviewAiNotes: (assets: Row[], who: unknown) => Promise<Record<string, { description: string | null }>> }>("lib/ai-analysis.ts");
      const { accessFor } = load<{ accessFor: (role: string, rows?: unknown[]) => unknown }>("lib/access-grant-rules.ts");
      const row: Row[] = [
        {
          id,
          mime_type: "image/jpeg",
          filename: "sunflower.jpg",
          cloudinary_url: `https://res.cloudinary.com/demo/image/upload/asset-library/unassigned/${id}.jpg`,
          created_at: new Date().toISOString(),
        },
      ];
      assert.match((await reviewAiNotes(row, accessFor("approver")))[id]?.description ?? "", /MARKER-DESCRIPTION/);
      assert.equal((await reviewAiNotes(row, accessFor("viewer")))[id]?.description ?? null, null);
    });
  });

  // -------------------------------------------------------------------------------------------
  // Item 4
  // -------------------------------------------------------------------------------------------

  describe("item 4: the Review list shows who was asked and whether they answered", () => {
    let id = "";
    let requestId = "";
    type Ask = { reviewer: string; askedBy: string; state: string; answeredAt: string | null };

    async function asks(user: SeedUser): Promise<Ask[]> {
      as(user);
      setRequestPath("/review");
      const tree = (await pages.review.default({ searchParams: Promise.resolve({}) })) as ReactElement<{ children: ReactElement[] }>;
      harness.dropAfter();
      const client = tree.props.children.find((child) => (child?.props as { asksByAsset?: unknown })?.asksByAsset) as ReactElement<{
        asksByAsset: Record<string, Ask[]>;
      }>;
      return client.props.asksByAsset[id] ?? [];
    }

    before(async () => {
      id = await seedAsset(admin, { filename: "pending-garden.jpg", status: "pending", uploadedBy: "up@autumnhc.net" });
    });

    test("asking someone shows on the list as waiting; their reply shows as answered", async () => {
      const asked = await call("askReview", "POST", users.approver, "/api/review-requests", { asset_id: id, reviewer_user_id: users.reviewer.id });
      assert.equal(asked.status, 201, JSON.stringify(asked.json));
      requestId = String((asked.json.request as { id: string }).id);
      let list = await asks(users.approver);
      assert.equal(list.length, 1);
      assert.equal(list[0].state, "waiting");
      assert.match(list[0].reviewer, /^(Rhea Reviewer|rhea\.reviewer)$/);
      assert.equal(list[0].answeredAt, null);

      const replied = await call("reviewRequest", "POST", users.reviewer, `/api/review-requests/${requestId}`, { action: "comment", text: "Looks fine to me." }, { id: requestId });
      assert.equal(replied.status, 200, JSON.stringify(replied.json));
      list = await asks(users.approver);
      assert.equal(list[0].state, "answered");
      assert.ok(list[0].answeredAt);
    });

    test("people without the Review queue never get the list", async () => {
      const { reviewAsksForAssets } = load<{ reviewAsksForAssets: (ids: string[], who: unknown) => Promise<Record<string, unknown>> }>("lib/review-requests.ts");
      const { accessFor } = load<{ accessFor: (role: string) => unknown }>("lib/access-grant-rules.ts");
      assert.deepEqual(await reviewAsksForAssets([id], accessFor("viewer")), {});
      assert.equal(Object.keys(await reviewAsksForAssets([id], accessFor("approver"))).length, 1);
    });
  });

  // -------------------------------------------------------------------------------------------
  // Item 10
  // -------------------------------------------------------------------------------------------

  describe("item 10: every page of a PDF, and the reading of the whole document", () => {
    let pdf = "";
    let photo = "";
    before(async () => {
      pdf = await seedAsset(admin, { filename: "open-house-brochure.pdf", mimeType: "application/pdf" });
      await admin.query(
        `update asset_library.asset_versions set original_storage = 'r2', original_storage_path = $2, original_bytes = $3 where asset_id = $1`,
        [pdf, `originals/${randomUUID()}/${randomUUID()}`, PDF.length],
      );
      photo = await seedAsset(admin, { filename: "porch.jpg" });
    });

    type Pages = { count: number | null; shown: number; pages: { page: number; detail: string; full: string }[] };

    test("the pages route lists every page, clean for people who see the file clean", async () => {
      const res = await call("pdfPages", "GET", users.approver, `/api/assets/${pdf}/pdf-pages`, undefined, { id: pdf });
      assert.equal(res.status, 200, JSON.stringify(res.json));
      const body = res.json as unknown as Pages;
      assert.equal(body.count, 3);
      assert.deepEqual(body.pages.map((p) => p.page), [1, 2, 3]);
      assert.match(body.pages[2].detail, /\/upload\/(s--[^/]+--\/)?pg_3,c_limit,w_1600/);
      assert.match(body.pages[2].full, /pg_3,c_limit,w_2560/);
      assert.doesNotMatch(body.pages[2].detail, /l_text|l_asset-library/, "no watermark for an Approver");
    });

    test("guests get every page with the watermark; files that are not PDFs or unknown ids are 404", async () => {
      const res = await call("pdfPages", "GET", users.guest, `/api/assets/${pdf}/pdf-pages`, undefined, { id: pdf });
      assert.equal(res.status, 200);
      const body = res.json as unknown as Pages;
      assert.equal(body.pages.length, 3);
      for (const page of body.pages) {
        assert.match(page.detail, new RegExp(`pg_${page.page},c_limit,w_1200,q_auto:low,f_jpg/l_`));
        assert.match(page.detail, /l_text:Arial_\d+_bold:Autumn%20Lake/);
      }
      assert.equal((await call("pdfPages", "GET", users.approver, `/api/assets/${photo}/pdf-pages`, undefined, { id: photo })).status, 404);
      const unknown = randomUUID();
      assert.equal((await call("pdfPages", "GET", users.approver, `/api/assets/${unknown}/pdf-pages`, undefined, { id: unknown })).status, 404);
      assert.equal((await call("pdfPages", "GET", null, `/api/assets/${pdf}/pdf-pages`, undefined, { id: pdf })).status, 401);
    });

    test("speed rest B, item 6: a window of pages (from/limit) keeps the count and the marks", async () => {
      const one = await call("pdfPages", "GET", users.approver, `/api/assets/${pdf}/pdf-pages?from=2&limit=1`, undefined, { id: pdf });
      assert.equal(one.status, 200);
      const body = one.json as unknown as Pages & { from: number };
      assert.equal(body.count, 3);
      assert.equal(body.shown, 3, "every page offered is still counted");
      assert.equal(body.from, 2);
      assert.deepEqual(body.pages.map((p) => p.page), [2]);
      assert.doesNotMatch(body.pages[0].detail, /l_text|l_asset-library/);
      const guest = await call("pdfPages", "GET", users.guest, `/api/assets/${pdf}/pdf-pages?from=3&limit=24`, undefined, { id: pdf });
      const marked = guest.json as unknown as Pages;
      assert.deepEqual(marked.pages.map((p) => p.page), [3]);
      assert.match(marked.pages[0].detail, /pg_3,c_limit,w_1200,q_auto:low,f_jpg\/l_/);
      const bad = await call("pdfPages", "GET", users.approver, `/api/assets/${pdf}/pdf-pages?from=x&limit=2`, undefined, { id: pdf });
      assert.equal((bad.json as unknown as Pages).pages.length, 3, "a bad window reads as every page");
    });

    test("the AI reading gets the text of every page, and its description covers page 3", async () => {
      sentToAi.length = 0;
      const result = await analyzeAsset(pdf, { force: true });
      harness.dropAfter();
      assert.equal(result.status, "done", JSON.stringify(result));
      const sent = sentToAi.at(-1)?.documentText;
      assert.ok(sent, "a PDF reading carries the document text");
      assert.match(sent.instruction, /3 pages/);
      assert.match(sent.text, /Page 1\nSpring open house/);
      assert.match(sent.text, /Page 3\nLast page\nLighthouse painting class/);
      const note = await visionFileNote(pdf, load<{ accessFor: (r: string) => unknown }>("lib/access-grant-rules.ts").accessFor("approver"));
      assert.match(note.description ?? "", /lighthouse painting class/, "the description mentions what is on page 3");
      // A photo's reading has no document text.
      sentToAi.length = 0;
      await analyzeAsset(photo, { force: true });
      harness.dropAfter();
      assert.equal(sentToAi.at(-1)?.documentText ?? null, null);
    });
  });

  // -------------------------------------------------------------------------------------------
  // Item 11
  // -------------------------------------------------------------------------------------------

  describe("item 11: rename while approving from the file page", () => {
    test("rename then approve: the Library shows the new name; approve without a rename still works", async () => {
      const renamed = await seedAsset(admin, { filename: "IMG_0001.jpg", status: "pending", uploadedBy: "up@autumnhc.net" });
      const res = await call("review", "PATCH", users.approver, `/api/review/${renamed}`, { action: "approve", filename: "Spring picnic table", phi_checked: false }, { id: renamed });
      assert.equal(res.status, 200, JSON.stringify(res.json));
      const { rows } = await admin.query<{ filename: string; status: string }>(`select filename, status::text as status from asset_library.assets where id = $1`, [renamed]);
      assert.deepEqual(rows[0], { filename: "Spring picnic table.jpg", status: "approved" });
      clearCaches();
      const library = await call("library", "GET", users.viewer, "/api/library?q=picnic%20table");
      assert.ok((library.json.assets as { id: string; filename: string }[]).some((a) => a.id === renamed && a.filename === "Spring picnic table.jpg"));

      const plain = await seedAsset(admin, { filename: "IMG_0002.jpg", status: "pending", uploadedBy: "up@autumnhc.net" });
      const approved = await call("review", "PATCH", users.approver, `/api/review/${plain}`, { action: "approve", phi_checked: false }, { id: plain });
      assert.equal(approved.status, 200);
      const { rows: after } = await admin.query<{ filename: string; status: string }>(`select filename, status::text as status from asset_library.assets where id = $1`, [plain]);
      assert.deepEqual(after[0], { filename: "IMG_0002.jpg", status: "approved" });
    });
  });

  // -------------------------------------------------------------------------------------------
  // Item 12
  // -------------------------------------------------------------------------------------------

  describe("item 12: the header search's top matches", () => {
    test("top files the person may open, and nothing recorded as a search", async () => {
      const open = await seedAsset(admin, { filename: "harvest-festival-banner.jpg" });
      const hidden = await seedAsset(admin, { filename: "harvest-festival-draft.jpg", status: "pending", uploadedBy: "up@autumnhc.net" });
      const { rows: before } = await admin.query<{ n: number }>(`select count(*)::int as n from asset_library.search_events`);
      clearCaches();
      const res = await call("peek", "GET", users.viewer, "/api/search/peek?q=harvest%20festival");
      assert.equal(res.status, 200);
      const files = res.json.files as { id: string; filename: string; thumb: string; href: string }[];
      assert.ok(files.some((file) => file.id === open));
      assert.ok(!files.some((file) => file.id === hidden), "pending files never show");
      assert.ok(files.every((file) => file.href.startsWith("/assets/") && file.href.includes("from=")));
      assert.ok(files.length <= 5);
      const { rows: afterRows } = await admin.query<{ n: number }>(`select count(*)::int as n from asset_library.search_events`);
      assert.equal(afterRows[0].n, before[0].n, "typing in the header is not a search");
      const short = await call("peek", "GET", users.viewer, "/api/search/peek?q=h");
      assert.deepEqual(short.json, { suggestions: [], files: [] });
      assert.equal((await call("peek", "GET", null, "/api/search/peek?q=harvest")).status, 401);
    });
  });
});
