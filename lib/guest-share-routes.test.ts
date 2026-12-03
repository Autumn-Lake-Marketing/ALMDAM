/**
 * Batch 10-27b, items 2 and 3, called directly (no browser) on a database built from every
 * migration (lib/test-support/pg-harness.ts) as `asset_library_app`. Faked: sign-in, Next's
 * request helpers, and the R2 read of the PDF (lib/test-support/route-harness.ts).
 *
 *   item 2   A signed-in Guest opening a share link (/s) or a gallery link (/c) gets exactly what a
 *            signed-out visitor gets: the link's own full or watermarked setting decides the
 *            pictures and the downloads. Files that are not approved never show on either.
 *   item 3   An admin adds a Guest to one collection (Viewer or Full access), and an Approver shares
 *            one file with one Guest. Those files are clean for that Guest in the collection, the
 *            Library, search, the file page, and the PDF pages; Full access also downloads them
 *            (single file and collection ZIP). Every other file stays watermarked with no downloads,
 *            restricted files stay watermarked inside a share, and removing a share takes it back
 *            on the next request. Changes are in Activity and the Guest gets a bell notice.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, MIGRATIONS_DIR, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { multiPagePdf } from "./test-support/pdf-fixture";
import { seedAsset, seedUser, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();
const MIGRATION = "20261031120000_guest_file_shares.sql";
const PDF = multiPagePdf([["Open house"], ["Schedule"]]);

type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;
type PageFn = (props: Record<string, unknown>) => unknown;
type Who = "admin" | "approver" | "contributor" | "viewer" | "guest" | "otherGuest";

/** A protected (tiled) or share watermark in a picture address. */
const MARK = /l_text:Arial_\d+_bold/;

/** Every element in a returned tree whose props match (server components are not run). */
function findProps(node: unknown, match: (props: Record<string, unknown>) => boolean, out: Record<string, unknown>[] = [], seen = new WeakSet<object>()): Record<string, unknown>[] {
  if (!node || typeof node !== "object" || seen.has(node)) return out;
  seen.add(node);
  if (Array.isArray(node)) {
    for (const child of node) findProps(child, match, out, seen);
    return out;
  }
  const props = (node as { props?: Record<string, unknown> }).props;
  if (!props) return out;
  if (match(props)) out.push(props);
  for (const value of Object.values(props)) findProps(value, match, out, seen);
  return out;
}

describe("guests: share links and things shared with them", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const people = {} as Record<Who, SeedUser>;
  const ids = {} as Record<string, string>;
  const routes = {} as Record<string, Record<string, Handler>>;
  const pages = {} as Record<string, { default: PageFn }>;

  function as(who: Who | null) {
    harness.signInAs(who ? people[who] : null);
  }

  /** Calls a route; reads JSON, never a ZIP or file body. `keep` runs after() work (Activity, notices). */
  async function call(route: string, method: string, who: Who | null, url: string, body?: unknown, ctx?: Record<string, string>, keep = false) {
    as(who);
    setRequestPath(url.split("?")[0]);
    const res = await routes[route][method](jsonRequest(url, method, body), ctx ? params(ctx) : undefined);
    let json: Record<string, unknown> = {};
    if ((res.headers.get("content-type") ?? "").includes("application/json")) json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    else await res.body?.cancel().catch(() => undefined);
    if (keep) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      await harness.flushAfter();
    } else harness.dropAfter();
    return { status: res.status, json, location: res.headers.get("location") };
  }

  async function render(name: string, who: Who | null, path: string, props: Record<string, unknown>): Promise<unknown> {
    as(who);
    setRequestPath(path);
    const element = await pages[name].default(props);
    harness.dropAfter();
    return element;
  }

  /** The share page's gallery items, as a signed-out visitor or a person sees them. */
  async function shareGallery(who: Who | null, token: string) {
    const element = await render("share", who, `/s/${token}`, { params: Promise.resolve({ token }) });
    const gallery = findProps(element, (props) => Array.isArray(props.assets) && "note" in props)[0];
    assert.ok(gallery, "the gallery renders");
    return gallery as { note: string | null; assets: { id: string; previewUrl: string | null; downloads: { name: string; href: string }[] }[] };
  }

  async function galleryPage(who: Who | null, token: string) {
    const element = await render("gallery", who, `/c/${token}`, { params: Promise.resolve({ token }) });
    // The gallery's first screen of files goes to GalleryGrid (a screen at a time, Nov 12, 2026).
    const grid = findProps(element, (props) => Array.isArray(props.initial) && props.token === token)[0] as
      | { initial: { filename: string; media: { grid: string } }[] }
      | undefined;
    const images = (grid?.initial ?? []).map((file) => [file.filename, file.media.grid] as const);
    const zip = findProps(element, (props) => props.href === `/api/c/${token}/zip`).length > 0;
    return { images, zip };
  }

  /** Library grid pictures for this person: file id → grid URL, plus the guest_download flags. */
  async function library(who: Who) {
    const res = await call("library", "GET", who, "/api/library?q=harbor");
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const assets = res.json.assets as { id: string; media: { grid: string }; guest_download?: boolean }[];
    return new Map(assets.map((asset) => [asset.id, asset]));
  }

  async function filePage(who: Who, id: string) {
    const element = (await render("asset", who, `/assets/${id}`, {
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve({}),
    })) as { props: { asset: { media: { detail: string; full: string } }; actions: { download: boolean; shareWithGuests: boolean } } };
    return { detail: element.props.asset.media.detail, actions: element.props.actions };
  }

  async function collectionPage(who: Who, id: string) {
    const element = await render("collection", who, `/collections/${id}`, { params: Promise.resolve({ id }) });
    const grid = findProps(element, (props) => Array.isArray(props.assets) && "canDownloadFiles" in props)[0] as {
      canDownloadFiles: boolean;
      assets: { id: string; media: { grid: string }; guest_download?: boolean }[];
    };
    const zip = findProps(element, (props) => props.href === `/api/collections/${id}/zip`).length > 0;
    return { grid, zip };
  }

  const download = (who: Who | null, id: string) =>
    call("download", "GET", who, `/api/assets/${id}/download?preset=original`, undefined, { id });

  async function addToCollection(who: Who, level: "viewer" | "full" | "none") {
    const res = await call("access", "POST", "admin", `/api/collections/${ids.collection}/access`, { action: "person", user_id: people[who].id, level }, { id: ids.collection }, true);
    assert.equal(res.status, 200, JSON.stringify(res.json));
  }

  async function shareFile(by: Who, who: Who, id: string, level: "viewer" | "full" | "none") {
    return call("guestShares", "POST", by, `/api/assets/${id}/guest-shares`, { user_id: people[who].id, level }, { id }, true);
  }

  before(async () => {
    assert.ok(migrationFiles().includes(MIGRATION));
    db = await createTestDatabase("almdam_t_guest_shares");
    await applyMigrations(db.adminUrl, migrationFiles());
    // Safe to run twice.
    await applyMigrations(db.adminUrl, [MIGRATION]);
    admin = new Pool({ connectionString: db.adminUrl });
    const roles: Record<Who, SeedUser["role"]> = {
      admin: "admin",
      approver: "approver",
      contributor: "contributor",
      viewer: "viewer",
      guest: "guest",
      otherGuest: "guest",
    };
    for (const who of Object.keys(roles) as Who[]) {
      people[who] = await seedUser(admin, `${who.toLowerCase()}@${roles[who] === "guest" ? "vendor.example" : "autumnhc.net"}`, roles[who]);
      await admin.query(`update asset_library.app_users set display_name = $2 where id = $1`, [people[who].id, `${who} Person`]);
    }
    ids.inCollection = await seedAsset(admin, { filename: "harbor-board-1.jpg" });
    ids.restricted = await seedAsset(admin, { filename: "harbor-board-restricted.jpg", status: "restricted" });
    await admin.query(`update asset_library.assets set restriction_reason = 'manual' where id = $1`, [ids.restricted]);
    ids.single = await seedAsset(admin, { filename: "harbor-single.jpg" });
    ids.other = await seedAsset(admin, { filename: "harbor-other.jpg" });
    ids.pending = await seedAsset(admin, { filename: "harbor-pending.jpg", status: "pending" });
    ids.pdf = await seedAsset(admin, { filename: "harbor-brochure.pdf", mimeType: "application/pdf" });
    await admin.query(
      `update asset_library.asset_versions set original_storage = 'r2', original_storage_path = 'originals/00000000-0000-4000-8000-000000000001/00000000-0000-4000-8000-000000000002', original_bytes = $2 where asset_id = $1`,
      [ids.pdf, PDF.length],
    );
    ids.collection = (
      await admin.query<{ id: string }>(`insert into asset_library.collections (name, visibility) values ('Harbor Board', 'members') returning id::text as id`)
    ).rows[0].id;
    for (const [position, asset] of [ids.inCollection, ids.restricted, ids.pdf, ids.pending].entries()) {
      await admin.query(`insert into asset_library.collection_assets (collection_id, asset_id, position) values ($1, $2, $3)`, [ids.collection, asset, position]);
    }
    ids.shareCollection = (await admin.query<{ id: string }>(`insert into asset_library.collections (name) values ('Harbor Share') returning id::text as id`)).rows[0].id;
    for (const [position, asset] of [ids.other, ids.single, ids.restricted].entries()) {
      await admin.query(`insert into asset_library.collection_assets (collection_id, asset_id, position) values ($1, $2, $3)`, [ids.shareCollection, asset, position]);
    }

    harness = installRouteHarness(db.appUrl);
    const r2 = load<Record<string, unknown>>("lib/r2.ts");
    fakeModule("lib/r2.ts", { ...r2, readObjectBytes: async () => PDF });

    routes.library = load("app/api/library/route.ts");
    routes.download = load("app/api/assets/[id]/download/route.ts");
    routes.pdfPages = load("app/api/assets/[id]/pdf-pages/route.ts");
    routes.zip = load("app/api/collections/[id]/zip/route.ts");
    routes.collections = load("app/api/collections/route.ts");
    routes.access = load("app/api/collections/[id]/access/route.ts");
    routes.guestShares = load("app/api/assets/[id]/guest-shares/route.ts");
    routes.shares = load("app/api/libraries/[id]/shares/route.ts");
    routes.gallery = load("app/api/collections/[id]/share/route.ts");
    routes.shareDownload = load("app/api/share/[token]/download/route.ts");
    routes.galleryZip = load("app/api/c/[token]/zip/route.ts");
    routes.accountAccess = load("app/api/account/access/route.ts");
    pages.share = load("app/s/[token]/page.tsx");
    pages.gallery = load("app/c/[token]/page.tsx");
    pages.asset = load("app/(staff)/assets/[id]/page.tsx");
    pages.collection = load("app/(staff)/collections/[id]/page.tsx");

    // Share links on the open collection: one full, one watermarked; a gallery link with downloads.
    const full = await call("shares", "POST", "admin", `/api/libraries/${ids.shareCollection}/shares`, { access_mode: "full" }, { id: ids.shareCollection });
    assert.equal(full.status, 200, JSON.stringify(full.json));
    ids.fullToken = String((full.json.link as { token: string }).token);
    const marked = await call(
      "shares",
      "POST",
      "admin",
      `/api/libraries/${ids.shareCollection}/shares`,
      { access_mode: "watermarked", watermark_enabled: true, watermark_text: "Autumn Lake" },
      { id: ids.shareCollection },
    );
    assert.equal(marked.status, 200, JSON.stringify(marked.json));
    ids.markedToken = String((marked.json.link as { token: string }).token);
    const gallery = await call("gallery", "POST", "admin", `/api/collections/${ids.shareCollection}/share`, { allow_download: true }, { id: ids.shareCollection });
    assert.equal(gallery.status, 200, JSON.stringify(gallery.json));
    ids.galleryToken = String((gallery.json.link as { token: string }).token);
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

  test("schema: one additive table; the app role reads, adds, and changes rows but never deletes them", async () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${MIGRATION}`, "utf8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n")
      .replace(/^\s*(grant|revoke)\b[^;]*;/gim, "");
    assert.doesNotMatch(sql, /\b(drop|truncate|delete\s+from|alter\s+table\s+\S+\s+(drop|rename))\b/i);
    const [privileges] = await adminQuery<{ s: boolean; i: boolean; u: boolean; d: boolean }>(
      db.adminUrl,
      `select has_table_privilege('asset_library_app', 'asset_library.asset_guest_shares', 'select') as s,
              has_table_privilege('asset_library_app', 'asset_library.asset_guest_shares', 'insert') as i,
              has_table_privilege('asset_library_app', 'asset_library.asset_guest_shares', 'update') as u,
              has_table_privilege('asset_library_app', 'asset_library.asset_guest_shares', 'delete') as d`,
    );
    assert.deepEqual(privileges, { s: true, i: true, u: true, d: false });
    const [anon] = await adminQuery<{ any: boolean }>(
      db.adminUrl,
      `select has_table_privilege('anon', 'asset_library.asset_guest_shares', 'select') as any`,
    );
    assert.equal(anon.any, false);
  });

  // -------------------------------------------------------------------------------------------
  // Item 2: share links
  // -------------------------------------------------------------------------------------------

  test("item 2: on a full share link a signed-in Guest gets exactly the signed-out view: clean pictures, same downloads", async () => {
    const anonymous = await shareGallery(null, ids.fullToken);
    const guest = await shareGallery("guest", ids.fullToken);
    assert.deepEqual(guest, anonymous);
    assert.equal(guest.note, null, "no 'Preview only' note");
    const approved = guest.assets.filter((asset) => asset.id === ids.other || asset.id === ids.single);
    assert.equal(approved.length, 2);
    for (const asset of approved) {
      assert.ok(asset.previewUrl);
      assert.doesNotMatch(asset.previewUrl ?? "", MARK, "clean picture on a full link");
      assert.ok(asset.downloads.length > 0, "the same download sizes as signed out");
    }
    // The restricted file is not on the link at all, for either.
    assert.ok(!guest.assets.some((asset) => asset.id === ids.restricted));
    // Downloading works for the Guest as for a visitor (before: 403 "Guests cannot download files.").
    for (const who of [null, "guest"] as const) {
      const res = await call("shareDownload", "GET", who, `/api/share/${ids.fullToken}/download?asset=${ids.other}&preset=original`, undefined, { token: ids.fullToken });
      assert.equal(res.status, 302, `${who ?? "signed out"}: ${JSON.stringify(res.json)}`);
    }
    // The restricted file stays off the link for both.
    for (const who of [null, "guest"] as const) {
      const res = await call("shareDownload", "GET", who, `/api/share/${ids.fullToken}/download?asset=${ids.restricted}&preset=original`, undefined, { token: ids.fullToken });
      assert.equal(res.status, 404, who ?? "signed out");
    }
  });

  test("item 2: a watermarked link stays watermarked for both, and is view only for both (Oct 29, item 1)", async () => {
    const anonymous = await shareGallery(null, ids.markedToken);
    const guest = await shareGallery("guest", ids.markedToken);
    assert.deepEqual(guest, anonymous);
    assert.match(guest.note ?? "", /View only/);
    for (const asset of guest.assets) {
      assert.match(asset.previewUrl ?? "", MARK, "watermarked on a watermarked link");
      assert.deepEqual(asset.downloads, [], "no download of any size");
    }
    const res = await call("shareDownload", "GET", "guest", `/api/share/${ids.markedToken}/download?asset=${ids.other}&preset=web-large`, undefined, { token: ids.markedToken });
    assert.equal(res.status, 403);
    assert.equal(res.location, null);
  });

  test("item 2: gallery links (/c) also treat a signed-in Guest as a visitor: same pictures, ZIP offered and served", async () => {
    const anonymous = await galleryPage(null, ids.galleryToken);
    const guest = await galleryPage("guest", ids.galleryToken);
    assert.deepEqual(guest, anonymous);
    assert.equal(guest.images.length, 2, "the two approved files");
    assert.equal(guest.zip, true);
    for (const [, src] of guest.images) assert.doesNotMatch(String(src), MARK);
    const zip = await call("galleryZip", "GET", "guest", `/api/c/${ids.galleryToken}/zip`, undefined, { token: ids.galleryToken });
    assert.equal(zip.status, 200);
  });

  // -------------------------------------------------------------------------------------------
  // Item 3: things shared with one Guest
  // -------------------------------------------------------------------------------------------

  test("item 3: before anything is shared a Guest sees every picture watermarked and downloads nothing", async () => {
    const lib = await library("guest");
    for (const id of [ids.inCollection, ids.single, ids.other, ids.pdf]) {
      assert.match(lib.get(id)?.media.grid ?? "", MARK, id);
      assert.equal(lib.get(id)?.guest_download, undefined);
    }
    assert.equal((await download("guest", ids.single)).status, 403);
    assert.equal((await call("collections", "GET", "guest", "/api/collections")).status, 403);
    assert.equal((await filePage("guest", ids.single)).actions.download, false);
  });

  test("item 3: a Guest added to a collection as Viewer sees its files clean (restricted stay marked), no downloads", async () => {
    await addToCollection("guest", "viewer");
    const listed = await call("collections", "GET", "guest", "/api/collections");
    assert.equal(listed.status, 200);
    assert.deepEqual((listed.json.collections as { id: string }[]).map((row) => row.id), [ids.collection]);

    const page = await collectionPage("guest", ids.collection);
    assert.equal(page.grid.canDownloadFiles, false);
    assert.equal(page.zip, false, "no ZIP at Viewer level");
    const byId = new Map(page.grid.assets.map((asset) => [asset.id, asset]));
    assert.doesNotMatch(byId.get(ids.inCollection)?.media.grid ?? "", MARK);
    assert.match(byId.get(ids.restricted)?.media.grid ?? "", MARK, "restricted stays watermarked inside the collection");
    assert.ok(!byId.has(ids.pending), "a file waiting for review never shows to a Guest");

    // The Library shows the shared file clean and everything else marked.
    const lib = await library("guest");
    assert.doesNotMatch(lib.get(ids.inCollection)?.media.grid ?? "", MARK);
    assert.match(lib.get(ids.single)?.media.grid ?? "", MARK);
    assert.match(lib.get(ids.other)?.media.grid ?? "", MARK);
    // Another Guest, not added: all marked.
    assert.match((await library("otherGuest")).get(ids.inCollection)?.media.grid ?? "", MARK);

    // File page: clean, no Download.
    const file = await filePage("guest", ids.inCollection);
    assert.doesNotMatch(file.detail, MARK);
    assert.equal(file.actions.download, false);
    assert.equal((await download("guest", ids.inCollection)).status, 403);
    assert.equal((await call("zip", "GET", "guest", `/api/collections/${ids.collection}/zip`, undefined, { id: ids.collection })).status, 403);

    // PDF pages: clean for this Guest, watermarked for the other one.
    const pdf = await call("pdfPages", "GET", "guest", `/api/assets/${ids.pdf}/pdf-pages`, undefined, { id: ids.pdf });
    assert.equal(pdf.status, 200, JSON.stringify(pdf.json));
    const pagesShown = pdf.json.pages as { detail: string; full: string }[];
    assert.equal(pagesShown.length, 2);
    for (const one of pagesShown) {
      assert.doesNotMatch(one.detail, MARK);
      assert.doesNotMatch(one.full, MARK);
    }
    const other = await call("pdfPages", "GET", "otherGuest", `/api/assets/${ids.pdf}/pdf-pages`, undefined, { id: ids.pdf });
    for (const one of other.json.pages as { detail: string; full: string }[]) {
      assert.match(one.detail, MARK);
      assert.match(one.full, MARK);
    }
    // The other Guest cannot open the collection at all.
    assert.equal((await call("collections", "GET", "otherGuest", "/api/collections")).status, 403);
  });

  test("item 3: Full access on the collection adds downloads (file and ZIP), never for restricted files", async () => {
    await addToCollection("guest", "full");
    const page = await collectionPage("guest", ids.collection);
    assert.equal(page.grid.canDownloadFiles, true);
    assert.equal(page.zip, true);
    const lib = await library("guest");
    assert.equal(lib.get(ids.inCollection)?.guest_download, true);
    assert.equal(lib.get(ids.single)?.guest_download, undefined);
    assert.equal((await filePage("guest", ids.inCollection)).actions.download, true);
    assert.equal((await download("guest", ids.inCollection)).status, 302);
    assert.equal((await download("guest", ids.restricted)).status, 403, "restricted: no download");
    assert.equal((await download("guest", ids.single)).status, 403, "not shared: no download");
    assert.equal((await call("zip", "GET", "guest", `/api/collections/${ids.collection}/zip`, undefined, { id: ids.collection })).status, 200);
    // Still never changes the collection or its links.
    const access = await call("access", "GET", "guest", `/api/collections/${ids.collection}/access`, undefined, { id: ids.collection });
    assert.equal(access.status, 403);
  });

  test("item 3: an Approver shares one file with one Guest; only Guests, only Approvers and up", async () => {
    // Searching offers Guests only.
    const found = await call("guestShares", "GET", "approver", `/api/assets/${ids.single}/guest-shares?q=person`, undefined, { id: ids.single });
    assert.equal(found.status, 200);
    assert.deepEqual(
      (found.json.people as { id: string }[]).map((person) => person.id).sort(),
      [people.guest.id, people.otherGuest.id].sort(),
    );
    assert.equal((await shareFile("approver", "viewer", ids.single, "viewer")).status, 400, "not a Guest");
    assert.equal((await shareFile("contributor", "guest", ids.single, "viewer")).status, 403);
    assert.equal((await shareFile("guest", "guest", ids.single, "full")).status, 403);
    assert.equal((await shareFile("approver", "guest", ids.pending, "viewer")).status, 400, "not approved yet");

    const shared = await shareFile("approver", "guest", ids.single, "viewer");
    assert.equal(shared.status, 200, JSON.stringify(shared.json));
    assert.equal(shared.json.changed, true);
    const listed = await call("guestShares", "GET", "approver", `/api/assets/${ids.single}/guest-shares`, undefined, { id: ids.single });
    assert.deepEqual((listed.json.shares as { userId: string; level: string }[]).map((row) => [row.userId, row.level]), [[people.guest.id, "viewer"]]);
    // Already shared: no longer offered by the search.
    const again = await call("guestShares", "GET", "approver", `/api/assets/${ids.single}/guest-shares?q=person`, undefined, { id: ids.single });
    assert.deepEqual((again.json.people as { id: string }[]).map((person) => person.id), [people.otherGuest.id]);

    // That file is clean for that Guest only; no download at Viewer.
    assert.doesNotMatch((await filePage("guest", ids.single)).detail, MARK);
    assert.match((await filePage("otherGuest", ids.single)).detail, MARK);
    assert.match((await library("guest")).get(ids.other)?.media.grid ?? "", MARK, "other files stay watermarked");
    assert.equal((await download("guest", ids.single)).status, 403);

    // Full access: downloads that file.
    assert.equal((await shareFile("approver", "guest", ids.single, "full")).status, 200);
    assert.equal((await filePage("guest", ids.single)).actions.download, true);
    assert.equal((await download("guest", ids.single)).status, 302);
    assert.equal((await download("otherGuest", ids.single)).status, 403);

    // The Approver's file page offers Share with a person; a Viewer's does not.
    assert.equal((await filePage("approver", ids.single)).actions.shareWithGuests, true);
    assert.equal((await filePage("viewer", ids.single)).actions.shareWithGuests, false);

    // Activity and the Guest's bell.
    const activity = await adminQuery<{ summary: string; entity_id: string }>(
      db.adminUrl,
      `select summary, entity_id::text as entity_id from asset_library.audit_log where action = 'guest_share.file' order by occurred_at, id`,
    );
    assert.equal(activity.length, 2);
    assert.match(activity[0].summary, /Shared with guest Person \(Viewer\)/);
    assert.match(activity[1].summary, /Viewer → Full access/);
    const notices = await adminQuery<{ kind: string; link_path: string }>(
      db.adminUrl,
      `select kind, link_path from asset_library.notifications where recipient_user_id = $1 order by created_at`,
      [people.guest.id],
    );
    assert.deepEqual(
      notices.map((row) => [row.kind, row.link_path]),
      [
        ["shared_with_you", `/collections/${ids.collection}`],
        ["shared_with_you", `/assets/${ids.single}`],
      ],
    );
  });

  test("item 3: removing a share or the collection takes it back on the next request", async () => {
    const stampBefore = String((await call("accountAccess", "GET", "guest", "/api/account/access")).json.stamp);
    assert.equal((await shareFile("approver", "guest", ids.single, "none")).status, 200);
    const stampAfter = String((await call("accountAccess", "GET", "guest", "/api/account/access")).json.stamp);
    assert.notEqual(stampAfter, stampBefore, "an open tab refreshes");
    assert.match((await filePage("guest", ids.single)).detail, MARK);
    assert.equal((await download("guest", ids.single)).status, 403);

    await addToCollection("guest", "none");
    assert.equal((await call("collections", "GET", "guest", "/api/collections")).status, 403);
    assert.match((await library("guest")).get(ids.inCollection)?.media.grid ?? "", MARK);
    assert.equal((await download("guest", ids.inCollection)).status, 403);
    const pdf = await call("pdfPages", "GET", "guest", `/api/assets/${ids.pdf}/pdf-pages`, undefined, { id: ids.pdf });
    for (const one of pdf.json.pages as { detail: string }[]) assert.match(one.detail, MARK);
  });

  test("item 3: a facility grant never reaches a Guest", async () => {
    const facility = (
      await admin.query<{ id: string }>(`insert into asset_library.facilities (name) values ('Harbor Point Test') on conflict (name) do update set name = excluded.name returning id::text as id`)
    ).rows[0].id;
    await admin.query(`update asset_library.app_users set facility_id = $2 where id = $1`, [people.otherGuest.id, facility]);
    const res = await call("access", "POST", "admin", `/api/collections/${ids.collection}/access`, { action: "facility", facility_id: facility, level: "viewer" }, { id: ids.collection });
    assert.equal(res.status, 200);
    assert.equal((await call("collections", "GET", "otherGuest", "/api/collections")).status, 403);
    assert.match((await library("otherGuest")).get(ids.inCollection)?.media.grid ?? "", MARK);
  });
});
