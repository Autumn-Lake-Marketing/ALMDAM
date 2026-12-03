/**
 * Decisions batch of Oct 25, 2026, items 2–5, called directly (no browser): the Library page and
 * API, the suggestion route, the Admin → Access facility action, and the AI app's search_library,
 * with real permission checks and real SQL on a database built from every migration
 * (lib/test-support/pg-harness.ts). Faked: sign-in plumbing and Next's request helpers
 * (lib/test-support/route-harness.ts).
 *
 * What these prove:
 *   item 2  Saved searches are gone (routes, AI tool, Settings switches); old saved links open the
 *           Library with their words and nothing locked; recent searches are not listed anywhere.
 *           Suggestions are the mix: the person's own recent searches (only to them), searches
 *           popular across the team (3+ people, still finding something), and names and tags of
 *           files the person can open, each labelled; never pending files or AI descriptions.
 *   item 3  Only admins set a profile facility; it puts that facility first in ranking and in
 *           suggestions.
 *   item 4  Branding cards: one facility's main layouts in order (at most five), full-color cover,
 *           opening the brand page with that layout picked; matched by facility name too; never unsearched, never for
 *           guests; collection cards only for people who may view Collections.
 *   item 5  Creator names match search words ("flyer Joe made", "Joe flyer", "Joe photos"), only
 *           among files the person may see, and Creator-plus-type matches rank first.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAnalysis, seedAsset, seedKit, seedKitFile, seedTags, seedUser, setSetting, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();
const ROOT = path.join(__dirname, "..");

type RoleName = "admin" | "approver" | "contributor" | "viewer" | "viewer2" | "guest";
type Handler = (request: Request) => Promise<Response>;
type Card = { kind: string; id: string; title: string; href: string; trim?: boolean };
type LibraryBody = { total: number; assets: { id: string; filename: string }[]; branding: Card[]; brandingTotal: number; collections: Card[] };
type Suggestion = { text: string; kind: string };

describe("decisions Oct 25: search, suggestions, facility, Branding cards, Creator words", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const users = {} as Record<RoleName, SeedUser>;
  const people: SeedUser[] = [];
  const ids = {} as Record<string, string>;
  const facilities = {} as Record<string, string>;
  let libraryRoute: { GET: Handler };
  let suggestRoute: { GET: Handler };
  let mcpRoute: { POST: Handler };
  let libraryPage: { default: (props: { searchParams: Promise<Record<string, string>> }) => unknown };
  let facilityAction: (prev: unknown, form: FormData) => Promise<{ ok: boolean; message: string }>;
  let clearCaches: () => void;
  let viewerToken = "";

  async function facility(name: string): Promise<string> {
    const { rows } = await admin.query<{ id: string }>(
      `insert into asset_library.facilities (name) values ($1) on conflict (name) do update set name = excluded.name returning id::text as id`,
      [name],
    );
    facilities[name] = rows[0].id;
    return rows[0].id;
  }
  const place = (assetId: string, name: string) =>
    admin.query(`insert into asset_library.asset_facilities (asset_id, facility_id) values ($1, $2)`, [assetId, facilities[name]]);

  async function searched(user: SeedUser, query: string, hoursAgo = 1) {
    await admin.query(
      `insert into asset_library.search_events (user_id, user_email, query, filters, query_string, result_count, occurred_at)
       values ($1, $2, $3, '{"includeRestricted":false,"facilityIds":[]}'::jsonb, $4, 3, now() - make_interval(hours => $5))`,
      [user.id, user.email, query, `q=${encodeURIComponent(query)}`, hoursAgo],
    );
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_oct25_search");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    users.admin = await seedUser(admin, "ada.admin@autumnlakemarketing.com", "admin");
    users.approver = await seedUser(admin, "april.approver@autumnlakemarketing.com", "approver");
    users.contributor = await seedUser(admin, "cory.contributor@autumnlakemarketing.com", "contributor");
    users.viewer = await seedUser(admin, "vic.viewer@autumnhc.net", "viewer");
    users.viewer2 = await seedUser(admin, "val.viewer@autumnhc.net", "viewer");
    users.guest = await seedUser(admin, "gus.guest@example.com", "guest");
    for (let i = 0; i < 3; i += 1) people.push(await seedUser(admin, `pop${i}@autumnhc.net`, "viewer"));

    await facility("Eastfield");
    await facility("Westfield");
    await facility("Joe's Place");
    await facility("West Hartford");
    await facility("Westbrook Gardens");

    // Item 5: who made what. Creators come from uploaded_by ("Name <email>").
    const joe = "Joe Baker <joe.baker@autumnhc.net>";
    const ann = "Ann Lee <ann.lee@autumnhc.net>";
    ids.joeFlyer = await seedAsset(admin, { filename: "spring-flyer.pdf", mimeType: "application/pdf", uploadedBy: joe });
    ids.annFlyer = await seedAsset(admin, { filename: "summer-flyer.pdf", mimeType: "application/pdf", uploadedBy: ann });
    ids.nameBoth = await seedAsset(admin, { filename: "joe-flyer-old.pdf", mimeType: "application/pdf", uploadedBy: ann });
    ids.spread = await seedAsset(admin, { filename: "flyer.pdf", mimeType: "application/pdf", uploadedBy: ann });
    await place(ids.spread, "Joe's Place");
    ids.joePhoto = await seedAsset(admin, { filename: "IMG_2231.jpg", uploadedBy: joe });
    ids.joePending = await seedAsset(admin, { filename: "draft-flyer.pdf", mimeType: "application/pdf", uploadedBy: joe, status: "pending" });
    ids.joeRestricted = await seedAsset(admin, { filename: "old-flyer.pdf", mimeType: "application/pdf", uploadedBy: joe, status: "restricted" });
    // Popular files must still rank below a Creator-plus-type match.
    for (const id of [ids.nameBoth, ids.spread]) {
      for (let i = 0; i < 20; i += 1) {
        await admin.query(`insert into asset_library.download_events (asset_id, user_email) values ($1, $2)`, [id, `fan${i}@autumnhc.net`]);
      }
    }
    await admin.query(`update asset_library.assets set created_at = now() - interval '400 days' where id = $1`, [ids.joeFlyer]);

    // Item 3: two equally good matches at two facilities; the Westfield one is newer.
    ids.hallEast = await seedAsset(admin, { filename: "eastfield-hall.jpg", uploadedBy: ann });
    await place(ids.hallEast, "Eastfield");
    await seedTags(admin, ids.hallEast, ["porch east"]);
    ids.hallWest = await seedAsset(admin, { filename: "westfield-hall.jpg", uploadedBy: ann });
    await place(ids.hallWest, "Westfield");
    await seedTags(admin, ids.hallWest, ["porch west"]);
    ids.hallWest2 = await seedAsset(admin, { filename: "westfield-annex.jpg", uploadedBy: ann });
    await place(ids.hallWest2, "Westfield");
    await seedTags(admin, ids.hallWest2, ["porch west"]);
    await admin.query(`update asset_library.assets set created_at = now() - interval '30 days' where id = $1`, [ids.hallEast]);
    await admin.query(`update asset_library.assets set created_at = now() - interval '29 days' where id = any($1::uuid[])`, [[ids.hallWest, ids.hallWest2]]);

    // Item 2: suggestion sources.
    ids.zinnia = await seedAsset(admin, { filename: "zinnia-border-plan.jpg", uploadedBy: ann });
    ids.zygote = await seedAsset(admin, { filename: "zygote-secret.jpg", uploadedBy: ann, status: "pending" });
    ids.quince = await seedAsset(admin, { filename: "q1.jpg", uploadedBy: ann });
    await seedTags(admin, ids.quince, ["quince tree"]);
    ids.marigold = await seedAsset(admin, { filename: "walk-path.jpg", uploadedBy: ann });
    await seedTags(admin, ids.marigold, ["marigold"]);
    ids.described = await seedAsset(admin, { filename: "plain-photo.jpg", uploadedBy: ann });
    await seedAnalysis(admin, { assetId: ids.described, description: "xenonglow secret phrase", keywords: [] });
    await searched(users.viewer, "yarrow meadow notes");
    for (const person of people) await searched(person, "marigold walk");
    // A day earlier, so it is not read as the same typing burst as "marigold walk".
    for (const person of people.slice(0, 2)) await searched(person, "marigold walkway tour", 24);

    // Item 4: West Hartford's kit, with every layout; Westbrook's kit has an unrelated name but is
    // linked to its facility in facility details.
    ids.whKit = await seedKit(admin, "Facility · West Hartford");
    const layouts: [string, string, string, string][] = [
      ["WH_Tagline.png", "Tagline · Orange", "Tagline", "image/png"],
      ["WH_Digital_Facebook.png", "Digital · Facebook profile", "Digital", "image/png"],
      ["WH_Icon.png", "Icon · Orange", "Icon", "image/png"],
      ["WH_Secondary_Horizontal_Two_Color.png", "Secondary Horizontal · Two Color", "Secondary Horizontal", "image/png"],
      ["WH_Secondary_Stacked_Two_Color.png", "Secondary Stacked · Two Color", "Secondary Stacked", "image/png"],
      ["WH_Horizontal_Two_Color.png", "Horizontal · Two Color", "Horizontal", "image/png"],
      ["WH_Stacked_Black.png", "Stacked · Black", "Stacked", "image/png"],
      ["WH_Stacked_Two_Color.pdf", "Stacked · Two Color", "Stacked", "application/pdf"],
      ["WH_Stacked_Two_Color.png", "Stacked · Two Color", "Stacked", "image/png"],
    ];
    for (const [position, [filename, label, layout, mimeType]] of layouts.entries()) {
      const id = await seedAsset(admin, { uploadedBy: "core-folder-import", filename, mimeType });
      ids[filename] = id;
      await seedKitFile(admin, { kitId: ids.whKit, assetId: id, label, position, layout });
    }
    ids.wbKit = await seedKit(admin, "Facility · WB Rehab Centre");
    ids.wbFile = await seedAsset(admin, { uploadedBy: "core-folder-import", filename: "WB_Stacked_Two_Color.png", mimeType: "image/png" });
    await seedKitFile(admin, { kitId: ids.wbKit, assetId: ids.wbFile, label: "Stacked · Two Color", position: 0, layout: "Stacked" });
    await admin.query(
      `insert into asset_library.facility_details (facility_id, core_kit_id, display_name) values ($1, $2, 'Westbrook Gardens')`,
      [facilities["Westbrook Gardens"], ids.wbKit],
    );
    const core = await admin.query<{ id: string; layout: string; kit_id: string }>(`select id::text as id, layout, kit_id::text as kit_id from asset_library.core_assets`);
    for (const row of core.rows) ids[`core:${row.kit_id === ids.whKit ? "wh" : "wb"}:${row.layout}`] = row.id;
    ids.coll = (await admin.query<{ id: string }>(`insert into asset_library.collections (name) values ('Hartford Open House') returning id::text as id`)).rows[0].id;

    await setSetting(admin, "ai_connector_enabled", true);
    await setSetting(admin, "ai_max_level_viewer", "read");

    harness = installRouteHarness(db.appUrl);
    libraryRoute = load("app/api/library/route.ts");
    suggestRoute = load("app/api/search/suggest/route.ts");
    mcpRoute = load("app/api/mcp/route.ts");
    libraryPage = load("app/(staff)/page.tsx");
    ({ saveProfileFacilityAction: facilityAction } = load<{ saveProfileFacilityAction: typeof facilityAction }>("app/(staff)/admin/access/actions.ts"));
    const ranking = load<{ clearRankingCache: () => void }>("lib/search-ranking.ts");
    const suggest = load<{ clearSuggestCache: () => void }>("lib/search-suggest.ts");
    clearCaches = () => {
      ranking.clearRankingCache();
      suggest.clearSuggestCache();
    };
    const { createPersonalKey } = load<{ createPersonalKey: (input: { userId: string; name: string; levels: string[]; expiresAt: Date | null }) => Promise<{ token: string }> }>("lib/ai-connections.ts");
    viewerToken = (await createPersonalKey({ userId: users.viewer.id, name: "oct25 viewer", levels: ["read"], expiresAt: null })).token;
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

  function as(role: RoleName | SeedUser | null) {
    harness.signInAs(role === null ? null : typeof role === "string" ? users[role] : role);
  }

  async function library(role: RoleName, qs: string): Promise<LibraryBody> {
    clearCaches();
    as(role);
    const res = await libraryRoute.GET(jsonRequest(`/api/library?${qs}`, "GET"));
    harness.dropAfter();
    assert.equal(res.status, 200, `${role} /api/library?${qs}`);
    return (await res.json()) as LibraryBody;
  }

  async function suggest(who: RoleName | SeedUser, q: string): Promise<Suggestion[]> {
    clearCaches();
    as(who);
    const res = await suggestRoute.GET(jsonRequest(`/api/search/suggest?q=${encodeURIComponent(q)}`, "GET"));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { suggestions: string[]; items: Suggestion[] };
    assert.deepEqual(body.items.map((item) => item.text), body.suggestions, "items and suggestions agree");
    return body.items;
  }

  async function pageProps(role: RoleName, sp: Record<string, string>) {
    as(role);
    setRequestPath("/");
    const page = (await libraryPage.default({ searchParams: Promise.resolve(sp) })) as {
      props: { children: { type: (p: unknown) => Promise<{ props: Record<string, unknown> }>; props: unknown } };
    };
    const inner = page.props.children;
    const element = await inner.type(inner.props);
    harness.dropAfter();
    return element.props;
  }

  async function mcp(name: string, args: Record<string, unknown>) {
    const res = await mcpRoute.POST(
      jsonRequest(
        "/api/mcp",
        "POST",
        { jsonrpc: "2.0", id: 1, method: name === "tools/list" ? "tools/list" : "tools/call", params: name === "tools/list" ? {} : { name, arguments: args } },
        { authorization: `Bearer ${viewerToken}`, accept: "application/json, text/event-stream" },
      ),
    );
    harness.dropAfter();
    return res.text();
  }

  // -------------------------------------------------------------------------------------------
  // Item 2
  // -------------------------------------------------------------------------------------------

  describe("item 2: saved and recent searches", () => {
    test("the saved-search and recent-search routes are gone", () => {
      for (const file of [
        "app/api/saved-searches/route.ts",
        "app/api/saved-searches/[id]/route.ts",
        "app/api/saved-searches/[id]/hide/route.ts",
        "app/api/search/recent/route.ts",
        "lib/saved-searches.ts",
      ]) {
        assert.equal(existsSync(path.join(ROOT, file)), false, file);
      }
    });

    test("an old saved-search link opens the Library with its words, without an error or a lock", async () => {
      const savedId = randomUUID();
      const props = await pageProps("viewer", { q: "flyer", saved: savedId, restricted: "1" });
      assert.equal((props.initialQuery as { q: string }).q, "flyer");
      assert.equal((props.initialQuery as { includeRestricted: boolean }).includeRestricted, true, "nothing is locked any more");
      assert.equal("initialSavedId" in props, false);
      const body = await library("viewer", `q=flyer&saved=${savedId}`);
      assert.ok(body.total > 0);
      assert.equal("restrictedLocked" in body, false);
    });

    test("AI apps: list_saved_searches is gone and an old saved_search_id is ignored", async () => {
      assert.doesNotMatch(await mcp("tools/list", {}), /list_saved_searches|saved_search_id/);
      const result = await mcp("search_library", { query: "zinnia", saved_search_id: randomUUID() });
      assert.match(result, new RegExp(ids.zinnia));
    });

    test("suggestions mix the person's own recent searches (only for them), popular searches, file names, and tags", async () => {
      assert.deepEqual(await suggest("viewer", "yarr"), [{ text: "yarrow meadow notes", kind: "recent" }]);
      assert.deepEqual(await suggest("viewer2", "yarr"), [], "own searches never go to someone else");
      for (const role of ["guest", "viewer", "contributor", "approver", "admin"] as const) {
        const popular = await suggest(role, "marigold w");
        assert.ok(popular.some((item) => item.text === "marigold walk" && item.kind === "popular"), `${role} popular`);
        assert.ok(!popular.some((item) => item.text === "marigold walkway tour"), `${role}: only two people searched it`);
        assert.ok((await suggest(role, "zinn")).some((item) => item.text === "zinnia border plan" && item.kind === "name"), `${role} file name`);
        assert.ok((await suggest(role, "quin")).some((item) => item.text === "quince tree" && item.kind === "tag"), `${role} tag`);
        assert.deepEqual(await suggest(role, "zygo"), [], `${role}: a pending file's name is never suggested`);
        assert.deepEqual(await suggest(role, "xenong"), [], `${role}: AI descriptions are never a source`);
      }
      assert.ok((await suggest("viewer", "spring")).length <= 3);
    });
  });

  // -------------------------------------------------------------------------------------------
  // Item 3
  // -------------------------------------------------------------------------------------------

  describe("item 3: profile facility", () => {
    const form = (userId: string, facilityId: string) => {
      const data = new FormData();
      data.set("user_id", userId);
      data.set("facility_id", facilityId);
      return data;
    };

    test("only admins can set someone's facility", async () => {
      for (const role of ["viewer", "contributor", "approver"] as const) {
        as(role);
        setRequestPath("/api/admin/access");
        const out = await facilityAction(null, form(users.viewer2.id, facilities.Eastfield));
        assert.equal(out.ok, false, role);
      }
      const { rows } = await admin.query(`select facility_id from asset_library.app_users where id = $1`, [users.viewer2.id]);
      assert.equal(rows[0].facility_id, null);
    });

    test("it puts that facility first in the Library order and in suggestions", async () => {
      const order = async () => (await library("viewer2", "q=hall")).assets.map((asset) => asset.id);
      assert.deepEqual((await order()).slice(0, 2), [ids.hallWest, ids.hallEast], "no facility: the newer file first");
      const porch = async () => (await suggest("viewer2", "porch")).map((item) => item.text);
      assert.equal((await porch())[0], "porch west", "no facility: the tag on more files first");

      as("admin");
      setRequestPath(`/admin/access/${users.viewer2.id}`);
      const out = await facilityAction(null, form(users.viewer2.id, facilities.Eastfield));
      await harness.flushAfter();
      assert.equal(out.ok, true, out.message);
      // The Activity row is written after the response; wait for it.
      let logged = 0;
      for (let i = 0; i < 40 && logged === 0; i += 1) {
        await harness.flushAfter();
        logged = (await admin.query(`select 1 from asset_library.audit_log where action = 'user.profile_facility' and entity_id = $1`, [users.viewer2.id])).rowCount ?? 0;
        if (logged === 0) await new Promise((resolve) => setTimeout(resolve, 25));
      }
      assert.equal(logged, 1);
      assert.deepEqual((await order()).slice(0, 2), [ids.hallEast, ids.hallWest], "Eastfield on the profile: its file first");
      assert.equal((await porch())[0], "porch east", "and its tag first in suggestions");
      assert.deepEqual((await library("viewer", "q=hall")).assets.slice(0, 2).map((asset) => asset.id), [ids.hallWest, ids.hallEast], "others unchanged");
    });
  });

  // -------------------------------------------------------------------------------------------
  // Item 4
  // -------------------------------------------------------------------------------------------

  describe("item 4: Branding and collection cards", () => {
    test("a facility search shows its main layouts in order, at most five, in full color, opening the brand page at that layout", async () => {
      for (const role of ["viewer", "contributor", "approver", "admin"] as const) {
        const body = await library(role, "q=west%20hartford");
        assert.deepEqual(
          body.branding.map((card) => card.id),
          ["Stacked", "Horizontal", "Secondary Stacked", "Secondary Horizontal", "Digital"].map((layout) => ids[`core:wh:${layout}`]),
          role,
        );
        assert.equal(body.brandingTotal, 7, "Icon and Tagline are behind See all");
        for (const card of body.branding) {
          assert.equal(card.kind, "branding");
          assert.ok(card.href.startsWith(`/branding/brand/${ids.whKit}?layout=`), card.href);
          assert.equal(card.trim, true, "PNG logos are trimmed for display");
        }
      }
    });

    test("the card picture is the full-color PNG, not the black one or the PDF", async () => {
      const props = await pageProps("viewer", { q: "west hartford" });
      const cards = props.initialCards as Card[];
      const stacked = cards.find((card) => card.id === ids["core:wh:Stacked"]) as Card & { image: string };
      assert.ok(stacked.image.includes(ids["WH_Stacked_Two_Color.png"]), "full color");
    });

    test("a facility name finds the Branding linked to it in facility details", async () => {
      const body = await library("viewer", "q=westbrook");
      assert.deepEqual(body.branding.map((card) => card.id), [ids["core:wb:Stacked"]]);
    });

    test("never in the unsearched Library, never with a narrowing filter, never for guests", async () => {
      assert.deepEqual((await library("viewer", "")).branding, []);
      assert.deepEqual((await library("viewer", "q=west%20hartford&type=image")).branding, []);
      assert.deepEqual((await library("guest", "q=west%20hartford")).branding, []);
    });

    test("collection cards only for people who may view Collections", async () => {
      assert.deepEqual((await library("approver", "q=hartford")).collections.map((card) => card.kind), ["collection"]);
      assert.deepEqual((await library("viewer", "q=hartford")).collections, []);
      const granted = await seedUser(admin, `grant.${randomUUID().slice(0, 6)}@autumnhc.net`, "viewer");
      await admin.query(
        `insert into asset_library.user_access_grants (user_id, capability, effect, updated_by_email) values ($1, 'collections', 'add', 'seed@test')`,
        [granted.id],
      );
      clearCaches();
      as(granted);
      const res = await libraryRoute.GET(jsonRequest(`/api/library?q=hartford`, "GET"));
      harness.dropAfter();
      assert.deepEqual(((await res.json()) as LibraryBody).collections.map((card) => card.id), [ids.coll]);
    });
  });

  // -------------------------------------------------------------------------------------------
  // Item 5
  // -------------------------------------------------------------------------------------------

  describe("item 5: Creator names in the search words", () => {
    test("“flyer Joe made” and “Joe flyer” find Joe's flyers, with Creator plus type first", async () => {
      for (const q of ["flyer Joe made", "Joe flyer", "flyers by joe"]) {
        const body = await library("viewer", `q=${encodeURIComponent(q)}`);
        const found = body.assets.map((asset) => asset.id);
        assert.equal(found[0], ids.joeFlyer, `${q}: Joe's flyer ranks first, above more popular name and tag matches`);
        assert.ok(!found.includes(ids.annFlyer), `${q}: Ann's flyer does not match Joe`);
        assert.ok(!found.includes(ids.joePending), `${q}: pending files never show`);
        assert.ok(!found.includes(ids.joeRestricted), `${q}: restricted only with the toggle`);
      }
      const both = (await library("viewer", "q=joe%20flyer")).assets.map((asset) => asset.id);
      assert.ok(both.includes(ids.nameBoth) && both.includes(ids.spread), "files matching each word elsewhere still show, lower");
      assert.ok(both.indexOf(ids.joeFlyer) < both.indexOf(ids.nameBoth));
      const withRestricted = (await library("approver", "q=joe%20flyer&restricted=1")).assets.map((asset) => asset.id);
      assert.ok(withRestricted.includes(ids.joeRestricted));
    });

    test("a Creator name alone, and Creator plus a file-type word", async () => {
      const joe = (await library("viewer", "q=joe%20baker")).assets.map((asset) => asset.id);
      for (const id of [ids.joeFlyer, ids.joePhoto]) assert.ok(joe.includes(id));
      assert.ok(!joe.includes(ids.annFlyer));
      const photos = (await library("viewer", "q=joe%20photos")).assets.map((asset) => asset.id);
      assert.equal(photos[0], ids.joePhoto, "Joe's picture, found by the word photos");
      assert.ok(!photos.includes(ids.joeFlyer), "a PDF is not a photo");
    });

    test("the email's domain is never matched, and guests see only approved files", async () => {
      const domain = (await library("viewer", "q=autumnhc")).assets.map((asset) => asset.id);
      assert.ok(!domain.includes(ids.joeFlyer) && !domain.includes(ids.annFlyer));
      const guest = (await library("guest", "q=joe%20flyer")).assets.map((asset) => asset.id);
      assert.equal(guest[0], ids.joeFlyer);
      assert.ok(!guest.includes(ids.joePending) && !guest.includes(ids.joeRestricted));
    });

    test("the Creator filter still works", async () => {
      const body = await library("viewer", `creator=${encodeURIComponent("joe.baker@autumnhc.net")}`);
      const found = body.assets.map((asset) => asset.id).sort();
      assert.deepEqual(found, [ids.joeFlyer, ids.joePhoto].sort());
    });
  });
});
