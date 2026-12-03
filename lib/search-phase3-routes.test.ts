/**
 * Search and filters phase 3, called directly: the Library page, its API routes, the suggestion
 * route, and the AI app's search_library tool, with no UI. Real permission checks and real SQL on
 * a database built from every migration (lib/test-support/pg-harness.ts); only sign-in and Next's
 * request helpers are faked (lib/test-support/route-harness.ts).
 *
 * What these prove:
 *   S9   Branding cards: Viewers and up only, one per logo with an approved, unexpired version;
 *        Branding kit files never show one by one in the grid; guests get no Branding anywhere.
 *   S10  Collection cards: Approvers and Admins only; archived and request-delivery collections never.
 *   F5/F9 Counts and the Creator filter cover only Library files (approved, plus restricted with the
 *        toggle): never pending, rejected, archived, or Branding kit files; Branding counts only for
 *        roles that can open Branding.
 *   S3   Suggestions come only from what this person may see: no pending/rejected/archived/
 *        restricted words, no Branding names for guests, no collection names below Approver, never
 *        AI descriptions; other people's searches only from 3+ people, never with Restricted, and
 *        only when they still find something this person may open; own searches stay private.
 *   S8   Ranking: relevance first; browsing is popularity plus a fading boost for new uploads; a
 *        person's own downloads and facility lift files for them only; the admin override works.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, type RouteHarness } from "./test-support/route-harness";
import { seedAnalysis, seedAsset, seedKit, seedKitFile, seedTags, seedUser, setSetting, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();

const CANARY = "CANARY-p3 courtyard xylophone quietly glimmering";
const CANARY_MARK = "CANARY-p3";

type RoleName = "admin" | "approver" | "contributor" | "viewer" | "viewer2" | "viewer3" | "guest";
type Handler = (request: Request) => Promise<Response>;
type Card = { kind: string; id: string; title: string; href: string };
type LibraryBody = {
  total: number;
  assets: { id: string; filename: string }[];
  kits: { id: string }[];
  branding: Card[];
  brandingTotal: number;
  collections: Card[];
};
type Facets = {
  type: { all: number };
  facility: Record<string, number>;
  creator: { key: string; name: string; n: number }[];
  /** Gone since Branding kits stopped being a Library type; kept to check it stays absent. */
  core?: number | null;
  restricted: number;
};

describe("search and filters phase 3: direct calls", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const users = {} as Record<RoleName, SeedUser>;
  const people: SeedUser[] = [];
  const tokens = {} as Partial<Record<RoleName, string>>;
  const ids = {} as Record<string, string>;
  const facilities = {} as Record<string, string>;

  let libraryRoute: { GET: Handler };
  let facetsRoute: { GET: Handler };
  let suggestRoute: { GET: Handler };
  let mcpRoute: { POST: Handler };
  let libraryPage: { default: (props: { searchParams: Promise<Record<string, string>> }) => unknown };
  let clearCaches: () => void;

  async function facility(name: string): Promise<string> {
    const { rows } = await admin.query<{ id: string }>(`insert into asset_library.facilities (name) values ($1)
       on conflict (name) do update set name = excluded.name returning id::text as id`, [name]);
    facilities[name] = rows[0].id;
    return rows[0].id;
  }

  async function place(assetId: string, facilityName: string) {
    await admin.query(`insert into asset_library.asset_facilities (asset_id, facility_id) values ($1, $2)`, [assetId, facilities[facilityName]]);
  }

  async function searched(user: SeedUser, query: string, opts: { at?: string; restricted?: boolean; facilityIds?: string[]; results?: number } = {}) {
    await admin.query(
      `insert into asset_library.search_events (user_id, user_email, query, filters, query_string, result_count, occurred_at)
       values ($1, $2, $3, $4::jsonb, $5, $6, coalesce($7::timestamptz, now() - interval '1 hour'))`,
      [
        user.id,
        user.email,
        query,
        JSON.stringify({ includeRestricted: opts.restricted === true, facilityIds: opts.facilityIds ?? [] }),
        `q=${encodeURIComponent(query)}`,
        opts.results ?? 3,
        opts.at ?? null,
      ],
    );
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_phase3_search");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });

    users.admin = await seedUser(admin, "ada.admin@autumnlakemarketing.com", "admin");
    users.approver = await seedUser(admin, "april.approver@autumnlakemarketing.com", "approver");
    users.contributor = await seedUser(admin, "cory.contributor@autumnlakemarketing.com", "contributor");
    users.viewer = await seedUser(admin, "vic.viewer@autumnhc.net", "viewer");
    users.viewer2 = await seedUser(admin, "val.viewer@autumnhc.net", "viewer");
    users.viewer3 = await seedUser(admin, "vera.viewer@autumnhc.net", "viewer");
    users.guest = await seedUser(admin, "gus.guest@example.com", "guest");
    for (let i = 0; i < 4; i += 1) people.push(await seedUser(admin, `person${i}@autumnhc.net`, "viewer"));

    await facility("Alice Manor");
    await facility("Bayside");
    await facility("Ranktown");

    // Library files (approved).
    ids.garden = await seedAsset(admin, { filename: "garden-day.jpg", uploadedBy: "Sam Freelance <sam@freelance.example>" });
    await seedTags(admin, ids.garden, ["garden party", "bell"]);
    await place(ids.garden, "Alice Manor");
    ids.lobby = await seedAsset(admin, { filename: "lobby.jpg", uploadedBy: users.contributor.email });
    await seedTags(admin, ids.lobby, ["bench"]);
    await place(ids.lobby, "Bayside");
    ids.meadow = await seedAsset(admin, { filename: "the sunflower meadow shoot.jpg", uploadedBy: users.contributor.email });
    ids.rare = await seedAsset(admin, { filename: "old rare thing photo.jpg", uploadedBy: users.contributor.email });
    ids.described = await seedAsset(admin, { filename: "plain.jpg", uploadedBy: users.contributor.email });
    await seedAnalysis(admin, { assetId: ids.described, description: CANARY, keywords: [] });

    // Not Library files: pending, rejected, archived (never shown), restricted (only with the toggle).
    ids.pending = await seedAsset(admin, { filename: "secret-zeppelin-plans.jpg", status: "pending", uploadedBy: "Pending Person <pending@example.org>" });
    await seedTags(admin, ids.pending, ["zeppelin secret"]);
    await place(ids.pending, "Alice Manor");
    ids.rejected = await seedAsset(admin, { filename: "rejected-zebra.jpg", status: "rejected" });
    await seedTags(admin, ids.rejected, ["zebra stripes"]);
    ids.archived = await seedAsset(admin, { filename: "archived-yak.jpg", status: "archived" });
    await seedTags(admin, ids.archived, ["yak herd"]);
    ids.restricted = await seedAsset(admin, { filename: "restricted-quokka.jpg", status: "restricted", uploadedBy: "Restricted Rita <rita@example.org>" });
    await seedTags(admin, ids.restricted, ["quokka hideout"]);

    // Branding: Alice Manor Stacked (approved), Icon (pending only), Horizontal (expired only);
    // a second kit with a name that is not a facility.
    ids.kit = await seedKit(admin, "Facility · Alice Manor");
    const kitFiles: [string, string, string, string][] = [
      ["Alice_Manor_Stacked_Orange.png", "Stacked · Orange", "Stacked", "approved"],
      ["Alice_Manor_Icon.png", "Icon · Orange", "Icon", "pending"],
      ["Alice_Manor_Horizontal.png", "Horizontal · Orange", "Horizontal", "approved"],
    ];
    for (const [position, [filename, label, layout, status]] of kitFiles.entries()) {
      const id = await seedAsset(admin, { uploadedBy: "core-folder-import", filename, mimeType: "image/png", status });
      ids[filename] = id;
      await seedKitFile(admin, { kitId: ids.kit, assetId: id, label, position, layout });
    }
    await admin.query(`update asset_library.assets set expired_at = now() - interval '1 day' where id = $1`, [ids["Alice_Manor_Horizontal.png"]]);
    ids.willowKit = await seedKit(admin, "Facility · Willow Creek");
    ids.willowFile = await seedAsset(admin, { uploadedBy: "core-folder-import", filename: "Willow_Creek_Stacked.png", mimeType: "image/png" });
    await seedKitFile(admin, { kitId: ids.willowKit, assetId: ids.willowFile, label: "Stacked · Orange", position: 0, layout: "Stacked" });
    const core = await admin.query<{ id: string; layout: string; kit_id: string }>(
      `select id::text as id, layout, kit_id::text as kit_id from asset_library.core_assets`,
    );
    for (const row of core.rows) ids[`core:${row.kit_id === ids.kit ? "alice" : "willow"}:${row.layout}`] = row.id;

    // Collections: live, archived, and a request delivery.
    const { rows: request } = await admin.query<{ id: string }>(
      `insert into asset_library.asset_requests (title, source, status_token) values ('Holiday photos', 'staff', $1) returning id::text as id`,
      [randomUUID()],
    );
    const coll = async (name: string, extra: string, params: unknown[] = []) =>
      (await admin.query<{ id: string }>(`insert into asset_library.collections (name ${extra ? `, ${extra}` : ""}) values ($1${params.map((_, i) => `, $${i + 2}`).join("")}) returning id::text as id`, [name, ...params])).rows[0].id;
    ids.collLive = await coll("Holiday Campaign", "");
    ids.collArchived = await coll("Holiday Archive", "archived_at", [new Date().toISOString()]);
    ids.collRequest = await coll("Holiday Request Delivery", "request_id", [request[0].id]);

    // Search history.
    for (const person of people.slice(0, 3)) {
      await searched(person, "sunflower meadow");
      await searched(person, "secret zeppelin plans");
      await searched(person, "quokka hideout den", { restricted: true });
      await searched(person, "courtyard xylophone");
      await searched(person, "holiday campaign");
    }
    for (const person of people.slice(0, 2)) await searched(person, "rare thing");
    // One person's typing burst: only the settled search counts.
    await searched(people[3], "sunfl", { at: new Date(Date.now() - 60_000).toISOString() });
    await searched(people[3], "sunflower meadow", { at: new Date(Date.now() - 59_500).toISOString() });
    await searched(users.viewer, "my private words", { results: 1 });
    // An own search that found nothing is not worth suggesting again (Oct 26, 2026, item 3).
    await searched(users.viewer, "my empty words", { results: 0 });
    for (let i = 0; i < 3; i += 1) await searched(users.viewer2, "", { facilityIds: [facilities.Bayside] });
    for (let i = 0; i < 3; i += 1) await searched(users.viewer3, "", { facilityIds: [facilities["Alice Manor"]] });

    // Ranking set, all at Ranktown so a facility filter isolates them. Popularity is downloads in
    // the last 30 days; the lifetime view counter is not a signal (a big one must change nothing).
    const rank = async (name: string, downloads: number, days: number, downloadedDaysAgo = 2, views = 0) => {
      const id = await seedAsset(admin, { filename: name, uploadedBy: users.contributor.email });
      await place(id, "Ranktown");
      await admin.query(`update asset_library.assets set view_count = $2, created_at = now() - make_interval(days => $3) where id = $1`, [id, views, days]);
      for (let i = 0; i < downloads; i += 1) {
        await admin.query(
          `insert into asset_library.download_events (asset_id, user_email, created_at) values ($1, $2, now() - make_interval(days => $3))`,
          [id, `someone${i}@autumnhc.net`, downloadedDaysAgo],
        );
      }
      return id;
    };
    ids.rkNew = await rank("rk-new.jpg", 0, 0);
    ids.rkPopular = await rank("rk-popular-old.jpg", 5, 210);
    ids.rkQuiet = await rank("rk-quiet-old.jpg", 0, 200, 2, 900);
    ids.rkQuiet2 = await rank("rk-quiet-old-2.jpg", 0, 201);
    for (let i = 0; i < 3; i += 1) {
      await admin.query(`insert into asset_library.download_events (asset_id, user_email) values ($1, $2)`, [ids.rkQuiet2, users.viewer.email]);
    }
    // Downloaded a lot, but over a month ago: no longer popular.
    ids.rkStale = await rank("rk-stale-popular.jpg", 10, 205, 45);
    ids.rkExact = await rank("rkmatch.jpg", 0, 300);
    ids.rkLoose = await rank("rkmatch-extra.jpg", 8, 1);

    await setSetting(admin, "ai_connector_enabled", true);
    await setSetting(admin, "ai_max_level_viewer", "read");

    harness = installRouteHarness(db.appUrl);
    libraryRoute = load("app/api/library/route.ts");
    facetsRoute = load("app/api/library/facets/route.ts");
    suggestRoute = load("app/api/search/suggest/route.ts");
    mcpRoute = load("app/api/mcp/route.ts");
    libraryPage = load("app/(staff)/page.tsx");
    const ranking = load<{ clearRankingCache: () => void }>("lib/search-ranking.ts");
    const suggest = load<{ clearSuggestCache: () => void }>("lib/search-suggest.ts");
    clearCaches = () => {
      ranking.clearRankingCache();
      suggest.clearSuggestCache();
    };

    const { createPersonalKey } = load<{ createPersonalKey: (input: { userId: string; name: string; levels: string[]; expiresAt: Date | null }) => Promise<{ token: string }> }>("lib/ai-connections.ts");
    tokens.viewer = (await createPersonalKey({ userId: users.viewer.id, name: "t viewer", levels: ["read"], expiresAt: null })).token;
    tokens.approver = (await createPersonalKey({ userId: users.approver.id, name: "t approver", levels: ["read"], expiresAt: null })).token;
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

  async function library(role: RoleName, qs: string): Promise<LibraryBody> {
    as(role);
    const res = await libraryRoute.GET(jsonRequest(`/api/library?${qs}`, "GET"));
    harness.dropAfter();
    assert.equal(res.status, 200, `${role} /api/library?${qs}`);
    return (await res.json()) as LibraryBody;
  }

  async function facets(role: RoleName, qs: string): Promise<Facets> {
    as(role);
    const res = await facetsRoute.GET(jsonRequest(`/api/library/facets?${qs}`, "GET"));
    assert.equal(res.status, 200);
    return (await res.json()) as Facets;
  }

  async function suggest(role: RoleName, q: string): Promise<string[]> {
    as(role);
    const res = await suggestRoute.GET(jsonRequest(`/api/search/suggest?q=${encodeURIComponent(q)}`, "GET"));
    assert.equal(res.status, 200, `${role} suggest ${q}`);
    const body = (await res.json()) as { suggestions: string[] };
    return body.suggestions;
  }

  const ALL: RoleName[] = ["guest", "viewer", "contributor", "approver", "admin"];
  const hidden = () => [ids.pending, ids.rejected, ids.archived, ids.restricted];
  const kitFiles = () => [ids["Alice_Manor_Stacked_Orange.png"], ids["Alice_Manor_Icon.png"], ids["Alice_Manor_Horizontal.png"], ids.willowFile];

  // -------------------------------------------------------------------------------------------
  // Signed out
  // -------------------------------------------------------------------------------------------

  test("signed out: library, counts, and suggestions answer 401; suggestions are not a public path", async () => {
    as(null);
    for (const [route, url] of [
      [libraryRoute, "/api/library?q=garden"],
      [facetsRoute, "/api/library/facets?q=garden"],
      [suggestRoute, "/api/search/suggest?q=gar"],
    ] as const) {
      const res = await route.GET(jsonRequest(url, "GET"));
      assert.equal(res.status, 401, url);
    }
    const { isPublicPath } = load<{ isPublicPath: (path: string) => boolean }>("lib/auth-rules.ts");
    assert.equal(isPublicPath("/api/search/suggest"), false);
  });

  // -------------------------------------------------------------------------------------------
  // S9 Branding cards
  // -------------------------------------------------------------------------------------------

  describe("S9: Branding cards", () => {
    test("Viewers and up get one facility's main logo layouts with an approved, unexpired version", async () => {
      for (const role of ["viewer", "contributor", "approver", "admin"] as const) {
        // "logo" matches both kits: the cards are one kit's main layouts (decisions of Oct 25, item 4);
        // the other kit is behind "See all" (brandingTotal).
        const body = await library(role, "q=logo");
        assert.deepEqual(
          body.branding.map((card) => card.id),
          [ids["core:alice:Stacked"]],
          `${role}: pending-only Icon and expired-only Horizontal are not cards`,
        );
        assert.equal(body.brandingTotal, 2);
        assert.deepEqual((await library(role, "q=willow")).branding.map((card) => card.id), [ids["core:willow:Stacked"]]);
        for (const card of body.branding) {
          assert.equal(card.kind, "branding");
          assert.match(card.href, /^\/branding\/brand\/[0-9a-f-]+\?layout=stacked$/);
        }
      }
    });

    test("guests get no Branding: no cards, no kits, no Branding count", async () => {
      for (const qs of ["q=logo", "q=alice", "q=willow", "type=core", "type=core&q=alice"]) {
        const body = await library("guest", qs);
        assert.deepEqual(body.branding, [], qs);
        assert.deepEqual(body.kits, [], qs);
      }
      // Branding kits are not a Library type any more: the counts carry no Branding number for anyone.
      for (const role of ["guest", "viewer", "admin"] as const) {
        assert.equal((await facets(role, "q=alice")).core, undefined, role);
      }
    });

    test("Branding kit files never show one by one in the grid, for any role, searched or not", async () => {
      for (const role of ALL) {
        for (const qs of ["", "q=Alice_Manor", "q=Willow_Creek", "q=logo", "restricted=1"]) {
          const body = await library(role, qs);
          for (const id of kitFiles()) assert.ok(!body.assets.some((asset) => asset.id === id), `${role} ${qs}: kit file listed`);
        }
      }
    });

    test("cards show only for words with no filter narrowing the grid, on page 1", async () => {
      assert.deepEqual((await library("viewer", "q=logo&type=image")).branding, []);
      assert.deepEqual((await library("viewer", `q=logo&facility=${facilities.Bayside}`)).branding, []);
      assert.deepEqual((await library("viewer", "q=logo&page=2")).branding, []);
      assert.deepEqual((await library("viewer", "")).branding, []);
    });

    test("the Branding type lists kits matching the same words (\"logo\" finds every kit)", async () => {
      const body = await library("viewer", "type=core&q=logo");
      assert.deepEqual(body.kits.map((kit) => kit.id).sort(), [ids.kit, ids.willowKit].sort());
    });
  });

  // -------------------------------------------------------------------------------------------
  // S10 Collection cards
  // -------------------------------------------------------------------------------------------

  describe("S10: collection cards", () => {
    test("Approvers and Admins get matching collections; never archived or request deliveries", async () => {
      for (const role of ["approver", "admin"] as const) {
        const body = await library(role, "q=holiday");
        assert.deepEqual(body.collections.map((card) => card.id), [ids.collLive], role);
        assert.equal(body.collections[0].href, `/collections/${ids.collLive}`);
      }
    });

    test("Guests, Viewers, and Contributors never get a collection card", async () => {
      for (const role of ["guest", "viewer", "contributor"] as const) {
        assert.deepEqual((await library(role, "q=holiday")).collections, [], role);
      }
    });

    test("the Library page itself sends the same cards (props built on the server)", async () => {
      const cardsFor = async (role: RoleName, q: string) => {
        as(role);
        const page = (await libraryPage.default({ searchParams: Promise.resolve({ q }) })) as { props: { children: { type: (p: unknown) => Promise<{ props: { initialCards: Card[]; coreEnabled: boolean } }>; props: unknown } } };
        const inner = page.props.children;
        const element = await inner.type(inner.props);
        harness.dropAfter();
        return element.props;
      };
      assert.deepEqual((await cardsFor("guest", "holiday")).initialCards, []);
      assert.deepEqual((await cardsFor("guest", "logo")).initialCards, []);
      assert.equal((await cardsFor("guest", "logo")).coreEnabled, false, "guests do not get the Branding type");
      assert.deepEqual((await cardsFor("viewer", "holiday")).initialCards, []);
      assert.equal((await cardsFor("viewer", "logo")).initialCards.length, 1);
      assert.deepEqual((await cardsFor("approver", "holiday")).initialCards.map((card) => card.id), [ids.collLive]);
    });

    test("AI app search: Viewers get Branding, not collections; Approvers get collections", async () => {
      const call = async (role: "viewer" | "approver", query: string) => {
        const res = await mcpRoute.POST(
          jsonRequest(
            "/api/mcp",
            "POST",
            { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "search_library", arguments: { query } } },
            { authorization: `Bearer ${tokens[role]}`, accept: "application/json, text/event-stream" },
          ),
        );
        harness.dropAfter();
        return res.text();
      };
      const viewerLogo = await call("viewer", "logo");
      assert.match(viewerLogo, new RegExp(ids["core:alice:Stacked"]));
      const viewerHoliday = await call("viewer", "holiday");
      assert.doesNotMatch(viewerHoliday, new RegExp(ids.collLive));
      assert.doesNotMatch(viewerHoliday, /Holiday Campaign/);
      assert.match(await call("approver", "holiday"), new RegExp(ids.collLive));
      for (const text of [viewerLogo, viewerHoliday]) {
        for (const id of [...hidden(), ...kitFiles()]) assert.doesNotMatch(text, new RegExp(id));
      }
    });
  });

  // -------------------------------------------------------------------------------------------
  // F5, F9 Filters and counts
  // -------------------------------------------------------------------------------------------

  describe("F5/F9: Creator filter and counts", () => {
    test("results and counts never include pending, rejected, archived, or (without the toggle) restricted files", async () => {
      for (const role of ALL) {
        for (const q of ["zeppelin", "zebra", "yak", "quokka"]) {
          const body = await library(role, `q=${q}`);
          assert.equal(body.total, 0, `${role} ${q}`);
          const counts = await facets(role, `q=${q}`);
          assert.equal(counts.type.all, 0, `${role} ${q} type count`);
          assert.deepEqual(counts.creator, [], `${role} ${q} creators`);
          assert.deepEqual(counts.facility, {}, `${role} ${q} facilities`);
        }
        const all = await library(role, "");
        for (const id of hidden()) assert.ok(!all.assets.some((asset) => asset.id === id), `${role}: hidden file in browse`);
      }
    });

    test("restricted files only with the toggle; the Restricted count names them without listing them", async () => {
      const off = await facets("viewer", "q=quokka");
      assert.equal(off.restricted, 1);
      assert.equal(off.type.all, 0);
      const on = await library("viewer", "q=quokka&restricted=1");
      assert.deepEqual(on.assets.map((asset) => asset.id), [ids.restricted]);
      assert.deepEqual((await facets("viewer", "q=quokka&restricted=1")).creator.map((row) => row.name), ["Restricted Rita"]);
    });

    test("Creator counts list only creators of Library files, and the filter narrows to their files", async () => {
      for (const role of ALL) {
        const counts = await facets(role, "");
        const names = counts.creator.map((row) => row.name);
        assert.ok(names.includes("Sam Freelance"), role);
        assert.ok(!names.includes("Pending Person"), `${role}: creator of a pending file listed`);
        assert.ok(!names.includes("Restricted Rita"), `${role}: creator of a restricted file listed without the toggle`);
        assert.ok(!names.includes("Branding import"), `${role}: Branding kit files counted`);
        const sam = counts.creator.find((row) => row.name === "Sam Freelance");
        assert.equal(sam?.key, "sam@freelance.example");
        assert.equal(sam?.n, 1);
      }
      const filtered = await library("guest", "creator=sam%40freelance.example");
      assert.deepEqual(filtered.assets.map((asset) => asset.id), [ids.garden]);
      // A Creator whose only file is pending lists nothing, even when named in the URL.
      assert.equal((await library("approver", "creator=pending%40example.org")).total, 0);
    });

    test("counts follow the words and the other filters (\"how many if I picked this\")", async () => {
      const counts = await facets("viewer", `q=garden&facility=${facilities.Bayside}`);
      assert.equal(counts.facility[facilities["Alice Manor"]], 1, "facility counts ignore the facility filter");
      assert.equal(counts.type.all, 0, "type counts respect the facility filter");
    });

    test("old Source and sort links are ignored, not errors", async () => {
      const body = await library("viewer", "q=garden&source=upload_link&sort=popular");
      assert.deepEqual(body.assets.map((asset) => asset.id), [ids.garden]);
    });
  });

  // -------------------------------------------------------------------------------------------
  // S3 Suggestions
  // -------------------------------------------------------------------------------------------

  describe("S3: suggestions", () => {
    test("at most three text completions, for every role", async () => {
      clearCaches();
      for (const role of ALL) {
        const out = await suggest(role, "gar");
        assert.ok(out.length <= 3);
        assert.ok(out.includes("garden party"), `${role}: ${out.join(", ")}`);
        assert.ok(out.every((text) => typeof text === "string"));
      }
      // Nothing typed (the bar was focused): the person's own recent searches worth repeating, at
      // most three, and never anyone else's (Oct 26, 2026, items 2 and 3).
      assert.deepEqual(await suggest("viewer", "   "), ["my private words"]);
      assert.deepEqual(await suggest("admin", ""), []);
    });

    test("never words from pending, rejected, archived, or restricted files", async () => {
      for (const role of ALL) {
        for (const typed of ["zep", "secret", "zeb", "yak", "quok"]) {
          assert.deepEqual(await suggest(role, typed), [], `${role} ${typed}`);
        }
      }
    });

    test("never the AI description, for any role (admins included)", async () => {
      for (const role of ALL) {
        for (const typed of ["xylo", "courtyard x", "glimmer", "CANARY"]) {
          const out = await suggest(role, typed);
          assert.deepEqual(out, [], `${role} ${typed}`);
        }
      }
    });

    test("Branding names only for Viewers and up; collection names only for Approvers and up", async () => {
      assert.deepEqual(await suggest("guest", "willow"), []);
      assert.deepEqual(await suggest("guest", "log"), []);
      assert.ok((await suggest("viewer", "willow")).includes("Willow Creek"));
      assert.ok((await suggest("viewer", "log")).includes("logo"));
      for (const role of ["guest", "viewer", "contributor"] as const) {
        const out = await suggest(role, "holi");
        assert.ok(!out.some((text) => /holiday/i.test(text)), `${role}: ${out.join(", ")}`);
      }
      const approver = await suggest("approver", "holi");
      assert.ok(approver.some((text) => /holiday campaign/i.test(text)), approver.join(", "));
      assert.ok(!approver.some((text) => /archive|request delivery/i.test(text)), approver.join(", "));
    });

    test("other people's searches: 3+ people, settled, found something, and still finds something for this person", async () => {
      for (const role of ALL) {
        assert.ok((await suggest(role, "sunfl")).includes("sunflower meadow"), role);
        assert.ok(!(await suggest(role, "sunf")).includes("sunfl"), `${role}: a typing pause became a suggestion`);
        assert.deepEqual(await suggest(role, "secret z"), [], `${role}: only finds a pending file`);
        assert.ok(!(await suggest(role, "rare")).includes("rare thing"), `${role}: only two people searched it`);
        assert.deepEqual(await suggest(role, "quokka h"), [], `${role}: searched with Restricted included`);
      }
    });

    test("own searches are suggested to the same person only", async () => {
      assert.deepEqual(await suggest("viewer", "my pri"), ["my private words"]);
      assert.deepEqual(await suggest("viewer", "my emp"), [], "an own search that found nothing is not suggested");
      for (const role of ["viewer2", "approver", "admin"] as const) {
        assert.deepEqual(await suggest(role, "my pri"), [], role);
      }
    });

    test("ties go to the facility this person works with most", async () => {
      assert.deepEqual(await suggest("guest", "be"), ["bell", "bench"], "no history: shortest first");
      assert.deepEqual(await suggest("viewer2", "be"), ["bench", "bell"], "filters by Bayside, where the bench photo is");
      assert.deepEqual(await suggest("viewer3", "be"), ["bell", "bench"], "filters by Alice Manor, where the bell photo is");
    });
  });

  // -------------------------------------------------------------------------------------------
  // AI description stays admin-only (phase 2 guarantee) through the new responses
  // -------------------------------------------------------------------------------------------

  test("M3 still holds: the AI description is in no library, count, or suggestion response", async () => {
    for (const role of ALL) {
      for (const qs of ["q=courtyard", "q=xylophone", "q=plain", ""]) {
        as(role);
        const lib = await libraryRoute.GET(jsonRequest(`/api/library?${qs}`, "GET"));
        harness.dropAfter();
        assert.ok(!(await lib.text()).includes(CANARY_MARK), `${role} library ${qs}`);
        const counts = await facetsRoute.GET(jsonRequest(`/api/library/facets?${qs}`, "GET"));
        assert.ok(!(await counts.text()).includes(CANARY_MARK), `${role} facets ${qs}`);
      }
      const sugg = await suggestRoute.GET(jsonRequest("/api/search/suggest?q=c", "GET"));
      assert.ok(!(await sugg.text()).includes(CANARY_MARK), `${role} suggest`);
    }
  });

  // -------------------------------------------------------------------------------------------
  // S8 Ranking
  // -------------------------------------------------------------------------------------------

  describe("S8: ranking", () => {
    const order = async (role: RoleName, qs: string) => (await library(role, qs)).assets.map((asset) => asset.filename);
    const ranktown = () => `facility=${facilities.Ranktown}`;

    test("browsing: most downloaded in the last 30 days first, then newest; older downloads and lifetime views do not count", async () => {
      clearCaches();
      const guest = (await order("guest", ranktown())).filter((name) => name.startsWith("rk-"));
      // 5 recent downloads, 3 recent downloads, then nothing recent: newest first among those (the
      // stale file's 10 downloads are 45 days old; the quiet file's 900 lifetime views do not count).
      assert.deepEqual(guest, ["rk-popular-old.jpg", "rk-quiet-old-2.jpg", "rk-new.jpg", "rk-quiet-old.jpg", "rk-stale-popular.jpg"]);
      const downloader = (await order("viewer", ranktown())).filter((name) => name.startsWith("rk-"));
      assert.deepEqual(downloader, guest, "the same order for the person who downloaded one of them: popularity leads");
    });

    test("with words, the better match comes first even when the other is far more popular and newer", async () => {
      assert.deepEqual((await order("viewer", "q=rkmatch")).slice(0, 2), ["rkmatch.jpg", "rkmatch-extra.jpg"]);
    });

    test("admins can change the weights without a deploy (app_settings search_ranking_weights)", async () => {
      await setSetting(admin, "search_ranking_weights", JSON.stringify({ popularity: 0, newness: 0, history: 0, facility: 0 }));
      clearCaches();
      try {
        const flat = (await order("guest", ranktown())).filter((name) => name.startsWith("rk-"));
        assert.deepEqual(
          flat,
          ["rk-new.jpg", "rk-quiet-old.jpg", "rk-quiet-old-2.jpg", "rk-stale-popular.jpg", "rk-popular-old.jpg"],
          "all signals off: newest first",
        );
      } finally {
        await admin.query(`delete from asset_library.app_settings where key = 'search_ranking_weights'`);
        clearCaches();
      }
    });
  });
});
