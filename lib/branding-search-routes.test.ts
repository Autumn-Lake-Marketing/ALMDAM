/**
 * Branding in Library search: the Library has no Branding kits type any more, old `?type=core`
 * links open the Branding page with the same words, the "See all Branding logos" tile opens that
 * page, and the Branding page searches kits by those words. Pages are called directly on a
 * database built from every migration (lib/test-support/pg-harness.ts); the tile and the Type row
 * are rendered to HTML.
 *
 * The page tests skip unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see
 * pg-harness.ts); the rendering and link tests always run.
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, load, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedKit, seedKitFile, seedUser, setSetting, type SeedUser } from "./test-support/seed";
import { brandingSearchHref } from "./library-query";
import { SeeAllBrandingTile } from "../app/components/library/SearchCards";
import { TYPE_OPTIONS, TypeRow } from "../app/components/library/TypeRow";

const skip = dbSkipReason();

test("brandingSearchHref: the Branding page with the words, or Branding alone", () => {
  assert.equal(brandingSearchHref("alice"), "/branding?q=alice");
  assert.equal(brandingSearchHref("  Alice Manor logo "), "/branding?q=Alice+Manor+logo");
  assert.equal(brandingSearchHref("a&b=c"), "/branding?q=a%26b%3Dc");
  assert.equal(brandingSearchHref(""), "/branding");
  assert.equal(brandingSearchHref(null), "/branding");
});

test("the last Branding tile says See all Branding logos and links to the Branding page with the search", () => {
  const html = renderToStaticMarkup(createElement("ul", null, createElement(SeeAllBrandingTile, { href: brandingSearchHref("alice logo") })));
  assert.match(html, /See all Branding logos/);
  assert.doesNotMatch(html, /Branding matches/);
  assert.match(html, /href="\/branding\?q=alice\+logo"/);
});

test("the Type row has no Branding kits choice", () => {
  assert.deepEqual(TYPE_OPTIONS.map((option) => option.label), ["All", "Images", "Videos", "Docs"]);
  const html = renderToStaticMarkup(
    createElement(TypeRow, {
      type: null,
      counts: { type: { all: 3, image: 2, video: 0, document: 1 }, facility: null, creator: null, restricted: null },
      onPick: () => undefined,
    }),
  );
  assert.doesNotMatch(html, /Branding/);
  assert.match(html, /Images/);
  // An old `type=core` reads as All.
  const old = renderToStaticMarkup(
    createElement(TypeRow, { type: "core", counts: { type: null, facility: null, creator: null, restricted: null }, onPick: () => undefined }),
  );
  assert.match(old, /aria-pressed="true"[^>]*>.*?All/);
});

describe("Branding search: pages", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const users = {} as Record<"guest" | "viewer" | "approver", SeedUser>;
  const ids = {} as Record<string, string>;
  let libraryPage: { default: (props: Record<string, unknown>) => Promise<unknown> };
  let brandingPage: { default: (props: Record<string, unknown>) => Promise<unknown> };

  function as(user: SeedUser) {
    harness.signInAs({ id: user.id, email: user.email });
  }

  /** Where the Library page sends this person for these search params, or null when it renders. */
  async function libraryRedirect(user: SeedUser, sp: Record<string, string>): Promise<string | null> {
    as(user);
    setRequestPath("/");
    try {
      await libraryPage.default({ searchParams: Promise.resolve(sp) });
      harness.dropAfter();
      return null;
    } catch (error) {
      harness.dropAfter();
      const digest = String((error as { digest?: unknown })?.digest ?? "");
      const match = /^NEXT_REDIRECT;[a-z]+;([^;]+);/.exec(digest);
      if (!match) throw error;
      return match[1];
    }
  }

  function kitGrids(node: unknown, out: { id: string }[][] = [], seen = new WeakSet<object>()): { id: string }[][] {
    if (!node || typeof node !== "object" || seen.has(node)) return out;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const child of node) kitGrids(child, out, seen);
      return out;
    }
    const element = node as { type?: { name?: string }; props?: Record<string, unknown> };
    if (typeof element.type === "function" && element.type.name === "CoreKitGrid") out.push(element.props?.kits as { id: string }[]);
    if (element.props) for (const value of Object.values(element.props)) kitGrids(value, out, seen);
    return out;
  }

  function textOf(node: unknown, seen = new WeakSet<object>()): string {
    if (node == null || typeof node === "boolean") return "";
    if (typeof node === "string" || typeof node === "number") return String(node);
    if (typeof node !== "object" || seen.has(node)) return "";
    seen.add(node);
    if (Array.isArray(node)) return node.map((child) => textOf(child, seen)).join(" ");
    const props = (node as { props?: Record<string, unknown> }).props;
    return props ? Object.values(props).map((value) => textOf(value, seen)).join(" ") : "";
  }

  async function branding(user: SeedUser, sp: Record<string, string>) {
    as(user);
    setRequestPath("/branding");
    const element = await brandingPage.default({ searchParams: Promise.resolve(sp) });
    harness.dropAfter();
    return element;
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_branding_search");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    harness = installRouteHarness(db.appUrl);
    for (const role of ["guest", "viewer", "approver"] as const) {
      users[role] = await seedUser(admin, `${role}.${randomUUID().slice(0, 6)}@autumnhc.net`, role);
    }
    ids.alice = await seedKit(admin, "Facility · Alice Manor");
    ids.willow = await seedKit(admin, "Facility · Willow Creek");
    for (const [kit, name] of [[ids.alice, "Alice_Manor_Stacked.png"], [ids.willow, "Willow_Creek_Stacked.png"]] as const) {
      const file = await seedAsset(admin, { filename: name, mimeType: "image/png", uploadedBy: "core-folder-import" });
      await seedKitFile(admin, { kitId: kit, assetId: file, label: "Stacked · Orange", position: 0, layout: "Stacked" });
    }
    libraryPage = load("app/(staff)/page.tsx");
    brandingPage = load("app/(staff)/branding/page.tsx");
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

  test("old ?type=core Library links open the Branding page with the same words", async () => {
    assert.equal(await libraryRedirect(users.viewer, { type: "core", q: "alice" }), "/branding?q=alice");
    assert.equal(await libraryRedirect(users.approver, { type: "core", q: "alice manor", facility: "x" }), "/branding?q=alice+manor");
    assert.equal(await libraryRedirect(users.viewer, { type: "core" }), "/branding");
    // People who cannot open Branding (Guests, or Branding turned off) get the Library without the type.
    assert.equal(await libraryRedirect(users.guest, { type: "core", q: "alice" }), "/?q=alice");
    await setSetting(admin, "core_assets_enabled", false);
    try {
      assert.equal(await libraryRedirect(users.viewer, { type: "core", q: "alice" }), "/?q=alice");
    } finally {
      await setSetting(admin, "core_assets_enabled", true);
    }
    // Other types stay in the Library.
    assert.equal(await libraryRedirect(users.viewer, { type: "image", q: "alice" }), null);
  });

  test("the Library page no longer sends Branding kits", async () => {
    as(users.viewer);
    setRequestPath("/");
    const outer = (await libraryPage.default({ searchParams: Promise.resolve({ q: "alice" }) })) as {
      props: { children: { type: (p: unknown) => Promise<{ props: Record<string, unknown> }>; props: unknown } };
    };
    const element = await outer.props.children.type(outer.props.children.props);
    harness.dropAfter();
    assert.equal("initialKits" in element.props, false);
  });

  test("a kit also matches by the facility it is linked to, as the Branding cards do", async () => {
    const [facility] = (
      await admin.query<{ id: string }>(
        `insert into asset_library.facilities (name) values ('Brookside Gardens Test') on conflict (name) do update set name = excluded.name returning id::text as id`,
      )
    ).rows;
    await admin.query(`insert into asset_library.facility_details (facility_id, core_kit_id, display_name) values ($1, $2, 'Brookside Gardens Test')`, [
      facility.id,
      ids.willow,
    ]);
    const found = await branding(users.viewer, { q: "brookside" });
    assert.deepEqual(kitGrids(found).map((grid) => grid.map((kit) => kit.id)), [[ids.willow]]);
  });

  test("the Branding page searches kits by the words", async () => {
    for (const user of [users.viewer, users.approver]) {
      const alice = await branding(user, { q: "alice" });
      assert.deepEqual(kitGrids(alice).map((grid) => grid.map((kit) => kit.id)), [[ids.alice]]);
      assert.match(textOf(alice), /1\s+kit matches\s+“\s*alice\s*”/);
      const logos = await branding(user, { q: "logo" });
      assert.deepEqual(kitGrids(logos).map((grid) => grid.map((kit) => kit.id).sort()), [[ids.alice, ids.willow].sort()], "“logo” finds every kit");
      const none = await branding(user, { q: "zebra" });
      assert.deepEqual(kitGrids(none), []);
      assert.match(textOf(none), /No Branding kits for “zebra”/, "the empty state names the words");
      // Without words: the usual sections, and the search box is there.
      const plain = await branding(user, {});
      assert.deepEqual(kitGrids(plain), []);
      assert.match(textOf(plain), /Search Branding/);
    }
  });
});
