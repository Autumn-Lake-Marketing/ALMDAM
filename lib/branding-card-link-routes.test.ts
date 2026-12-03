/**
 * Branding card links, called directly: the Library API, the Library page, the brand page, the
 * collection page, and the AI app's search_library, on a database built from every migration
 * (lib/test-support/pg-harness.ts).
 *
 *   - A Branding card in Library search opens the facility's brand page (/branding/brand/<kit id>,
 *     or /branding/brand/corporate) with that card's layout picked (?layout=<slug>), not the
 *     per-layout versions page (/branding/assets/<id>, which stays as "All versions of this logo").
 *   - The brand page picks the layout the link names.
 *   - Collection cards open the collection's own page.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedKit, seedKitFile, seedUser, setSetting, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();

type RoleName = "admin" | "approver" | "viewer";
type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Page = (props: { params: Promise<Record<string, string>>; searchParams: Promise<Record<string, string>> }) => Promise<unknown>;
type Card = { kind: "branding" | "collection"; id: string; title: string; href: string };
type LibraryBody = { branding: Card[]; collections: Card[] };

/** The first element in a rendered tree whose props have `key`. */
function findProps(node: unknown, key: string, depth = 0): Record<string, unknown> | null {
  if (depth > 30 || node == null || typeof node !== "object") return null;
  if (Array.isArray(node)) {
    for (const child of node) {
      const hit = findProps(child, key, depth + 1);
      if (hit) return hit;
    }
    return null;
  }
  const props = (node as { props?: Record<string, unknown> }).props;
  if (!props) return null;
  if (key in props) return props;
  return findProps(props.children, key, depth + 1);
}

describe("Branding card links", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const users = {} as Record<RoleName, SeedUser>;
  const ids = {} as Record<string, string>;
  let libraryRoute: { GET: Handler };
  let mcpRoute: { POST: Handler };
  let libraryPage: { default: (props: { searchParams: Promise<Record<string, string>> }) => unknown };
  let brandPage: { default: Page };
  let collectionPage: { default: (props: { params: Promise<Record<string, string>> }) => Promise<unknown> };
  let viewerToken: string;

  before(async () => {
    db = await createTestDatabase("almdam_t_branding_card_link");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    users.admin = await seedUser(admin, "ada.admin@autumnlakemarketing.com", "admin");
    users.approver = await seedUser(admin, "april.approver@autumnlakemarketing.com", "approver");
    users.viewer = await seedUser(admin, "vic.viewer@autumnhc.net", "viewer");

    // Ruxton: a facility kit with three main layouts.
    ids.ruxton = await seedKit(admin, "Facility · Ruxton");
    const ruxton: [string, string, string][] = [
      ["Ruxton_Stacked_Two_Color.png", "Stacked · Two Color", "Stacked"],
      ["Ruxton_Horizontal_Two_Color.png", "Horizontal · Two Color", "Horizontal"],
      ["Ruxton_Secondary_Stacked_Two_Color.png", "Secondary Stacked · Two Color", "Secondary Stacked"],
    ];
    for (const [position, [filename, label, layout]] of ruxton.entries()) {
      const id = await seedAsset(admin, { uploadedBy: "core-folder-import", filename, mimeType: "image/png" });
      await seedKitFile(admin, { kitId: ids.ruxton, assetId: id, label, position, layout });
    }
    // Corporate: one kit per layout, all on /branding/brand/corporate.
    ids.corpStacked = await seedKit(admin, "Corporate · Stacked");
    ids.corpHorizontal = await seedKit(admin, "Corporate · Horizontal");
    for (const [kitId, filename, layout] of [
      [ids.corpStacked, "ALH_Stacked_Two_Color.png", "Stacked"],
      [ids.corpHorizontal, "ALH_Horizontal_Two_Color.png", "Horizontal"],
    ] as const) {
      const id = await seedAsset(admin, { uploadedBy: "core-folder-import", filename, mimeType: "image/png" });
      await seedKitFile(admin, { kitId, assetId: id, label: `${layout} · Two Color`, position: 0, layout });
    }
    const core = await admin.query<{ id: string; layout: string; kit_id: string }>(
      `select id::text as id, layout, kit_id::text as kit_id from asset_library.core_assets`,
    );
    for (const row of core.rows) ids[`core:${row.kit_id}:${row.layout}`] = row.id;

    ids.coll = (await admin.query<{ id: string }>(`insert into asset_library.collections (name) values ('Ruxton Open House') returning id::text as id`)).rows[0].id;
    ids.photo = await seedAsset(admin, { filename: "ruxton-porch.jpg", uploadedBy: users.approver.email });
    await admin.query(`insert into asset_library.collection_assets (collection_id, asset_id, position) values ($1, $2, 0)`, [ids.coll, ids.photo]);

    await setSetting(admin, "ai_connector_enabled", true);
    await setSetting(admin, "ai_max_level_viewer", "read");

    harness = installRouteHarness(db.appUrl);
    libraryRoute = load("app/api/library/route.ts");
    mcpRoute = load("app/api/mcp/route.ts");
    libraryPage = load("app/(staff)/page.tsx");
    brandPage = load("app/(staff)/branding/brand/[slug]/page.tsx");
    collectionPage = load("app/(staff)/collections/[id]/page.tsx");
    const { createPersonalKey } = load<{ createPersonalKey: (input: { userId: string; name: string; levels: string[]; expiresAt: Date | null }) => Promise<{ token: string }> }>("lib/ai-connections.ts");
    viewerToken = (await createPersonalKey({ userId: users.viewer.id, name: "card links", levels: ["read"], expiresAt: null })).token;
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

  function as(role: RoleName) {
    harness.signInAs(users[role]);
  }

  async function library(role: RoleName, qs: string): Promise<LibraryBody> {
    as(role);
    const res = await libraryRoute.GET(jsonRequest(`/api/library?${qs}`, "GET"));
    harness.dropAfter();
    assert.equal(res.status, 200, `${role} /api/library?${qs}`);
    return (await res.json()) as LibraryBody;
  }

  async function brandLayout(role: RoleName, slug: string, layout?: string): Promise<string> {
    as(role);
    setRequestPath(`/branding/brand/${slug}${layout ? `?layout=${layout}` : ""}`);
    const tree = await brandPage.default({ params: Promise.resolve({ slug }), searchParams: Promise.resolve<Record<string, string>>(layout ? { layout } : {}) });
    harness.dropAfter();
    const studio = findProps(tree, "initialLayout");
    assert.ok(studio, "the brand page renders the layout picker");
    return studio.initialLayout as string;
  }

  test("a facility card opens the facility's brand page with its layout picked", async () => {
    for (const role of ["viewer", "approver", "admin"] as const) {
      const body = await library(role, "q=ruxton");
      assert.deepEqual(
        body.branding.map((card) => [card.title, card.href]),
        [
          ["Ruxton · Stacked", `/branding/brand/${ids.ruxton}?layout=stacked`],
          ["Ruxton · Horizontal", `/branding/brand/${ids.ruxton}?layout=horizontal`],
          ["Ruxton · Secondary Stacked", `/branding/brand/${ids.ruxton}?layout=secondary-stacked`],
        ],
        role,
      );
      for (const card of body.branding) assert.ok(!card.href.startsWith("/branding/assets/"), "not the versions page");
    }
  });

  test("a Corporate card opens /branding/brand/corporate with its layout picked", async () => {
    const body = await library("viewer", "q=corporate%20horizontal");
    assert.deepEqual(
      body.branding.map((card) => [card.id, card.href]),
      [[ids[`core:${ids.corpHorizontal}:Horizontal`], "/branding/brand/corporate?layout=horizontal"]],
    );
  });

  test("the Library page hands the same links to the grid", async () => {
    as("viewer");
    setRequestPath("/");
    const page = (await libraryPage.default({ searchParams: Promise.resolve({ q: "ruxton" }) })) as {
      props: { children: { type: (p: unknown) => Promise<{ props: Record<string, unknown> }>; props: unknown } };
    };
    const inner = page.props.children;
    const element = await inner.type(inner.props);
    harness.dropAfter();
    const cards = (element.props.initialCards as Card[]).filter((card) => card.kind === "branding");
    assert.equal(cards.find((card) => card.title === "Ruxton · Horizontal")?.href, `/branding/brand/${ids.ruxton}?layout=horizontal`);
  });

  test("the brand page picks the layout the card link names", async () => {
    assert.equal(await brandLayout("viewer", ids.ruxton, "horizontal"), "Horizontal");
    assert.equal(await brandLayout("viewer", ids.ruxton, "secondary-stacked"), "Secondary Stacked");
    assert.equal(await brandLayout("viewer", ids.ruxton), "Stacked", "no layout: the default");
    assert.equal(await brandLayout("viewer", ids.ruxton, "nonsense"), "Stacked", "unknown layout: the default");
    assert.equal(await brandLayout("viewer", "corporate", "horizontal"), "Horizontal");
    assert.equal(await brandLayout("viewer", "corporate", "stacked"), "Stacked");
  });

  test("every card link opens a brand page that picks that card's layout", async () => {
    for (const q of ["ruxton", "corporate horizontal", "corporate stacked"]) {
      const body = await library("viewer", `q=${encodeURIComponent(q)}`);
      assert.ok(body.branding.length > 0, q);
      for (const card of body.branding) {
        const url = new URL(card.href, "https://almdam.test");
        const slug = url.pathname.replace("/branding/brand/", "");
        const picked = await brandLayout("viewer", slug, url.searchParams.get("layout") ?? undefined);
        assert.ok(card.title.endsWith(` · ${picked}`), `${card.title} → ${picked}`);
      }
    }
  });

  test("collection cards open the collection's own page", async () => {
    const body = await library("approver", "q=ruxton");
    assert.deepEqual(body.collections.map((card) => [card.id, card.href]), [[ids.coll, `/collections/${ids.coll}`]]);
    as("approver");
    setRequestPath(`/collections/${ids.coll}`);
    const tree = await collectionPage.default({ params: Promise.resolve({ id: ids.coll }) });
    harness.dropAfter();
    assert.ok(findProps(tree, "title"), "the collection page renders");
  });

  test("the AI app's search_library gives the brand page link and keeps the versions page", async () => {
    const res = await mcpRoute.POST(
      jsonRequest(
        "/api/mcp",
        "POST",
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_library", arguments: { query: "ruxton" } } },
        { authorization: `Bearer ${viewerToken}`, accept: "application/json, text/event-stream" },
      ),
    );
    harness.dropAfter();
    const text = await res.text();
    const json = JSON.parse(text.startsWith("{") ? text : text.split("\n").find((line) => line.startsWith("data:"))!.slice(5)) as {
      result: { content: { type: string; text: string }[] };
    };
    const data = JSON.parse(json.result.content[0].text) as { branding: { id: string; page_url: string; versions_url: string }[] };
    const horizontal = data.branding.find((logo) => logo.id === ids[`core:${ids.ruxton}:Horizontal`]);
    assert.ok(horizontal, "Ruxton · Horizontal is listed");
    assert.ok(horizontal.page_url.endsWith(`/branding/brand/${ids.ruxton}?layout=horizontal`), horizontal.page_url);
    assert.ok(horizontal.versions_url.endsWith(`/branding/assets/${horizontal.id}`), horizontal.versions_url);
  });
});
