/**
 * Batch of Oct 29, 2026, called directly (no browser) on a database built from every migration
 * (lib/test-support/pg-harness.ts) as `asset_library_app`. Faked: sign-in and Next's request helpers
 * (lib/test-support/route-harness.ts), R2 reads (they return real generated PDFs), rendition
 * fetches (page 2 of a PDF answers 400, as Cloudinary and the image engine do for a page that does
 * not exist), and the AI provider (it records what it was sent).
 *
 *   item 1  Watermarked means view only, on the server: a Watermarked share link offers no download
 *           and its download address answers 403; a Full link still downloads. A file a person sees
 *           watermarked (expired below Approver, a Guest's shared restricted file, anything the
 *           picture rule marks) is refused by the single download, its previews, the sizes bundle,
 *           the bulk ZIP, and the AI apps' download links, even when called directly. Approvers and
 *           Guests with Full access to a clean file still download.
 *   item 3  A new one-page PDF gets AI tags and a description: the reading asks for page 1 only, and
 *           a page that fails (page 2 of a two-page PDF here) no longer throws the reading away.
 *   item 5  Approving a guest's request with 1 day: clean and downloadable; once the end has passed:
 *           watermarked, no download, not in "Only files I can fully use". The Share dialog sets and
 *           changes a person's end and the link's end (same address); an ended link stops working.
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
import { seedAsset, seedUser, setSetting, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();
const MIGRATION = "20261102120000_access_expiry.sql";
const ONE_PAGE = multiPagePdf([["Fall festival", "Saturday at noon on the lawn."]]);
const TWO_PAGES = multiPagePdf([["Dining menu"], ["Desserts", "Apple crisp"]]);
const ONE_PAGE_KEY = "originals/00000000-0000-4000-8000-0000000000a1/00000000-0000-4000-8000-0000000000a2";
const TWO_PAGES_KEY = "originals/00000000-0000-4000-8000-0000000000b1/00000000-0000-4000-8000-0000000000b2";

type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;
type PageFn = (props: Record<string, unknown>) => unknown;
type Who = "admin" | "approver" | "viewer" | "guest" | "otherGuest";

/** A protected (tiled) or share watermark in a picture address. */
const MARK = /l_text:Arial_\d+_bold/;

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

describe("batch Oct 29: view-only watermarks, PDF AI tags, expiring access", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const people = {} as Record<Who, SeedUser>;
  const ids = {} as Record<string, string>;
  const routes = {} as Record<string, Record<string, Handler>>;
  const pages = {} as Record<string, { default: PageFn }>;
  const fetched: string[] = [];
  const sentToAi: { images: number; documentText: string | null }[] = [];
  let runAfterUpload: (ids: readonly string[]) => Promise<void>;
  let resolveStaffDownload: (user: unknown, input: { assetId: string; preset?: string | null }) => Promise<{ ok: boolean; status?: number; error?: string }>;
  let loadAccess: (userId: string) => Promise<unknown>;

  async function call(route: string, method: string, who: Who | null, url: string, body?: unknown, ctx?: Record<string, string>, keep = false) {
    harness.signInAs(who ? people[who] : null);
    setRequestPath(url.split("?")[0]);
    const res = await routes[route][method](jsonRequest(url, method, body), ctx ? params(ctx) : undefined);
    let json: Record<string, unknown> = {};
    if ((res.headers.get("content-type") ?? "").includes("application/json")) json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    else await res.body?.cancel().catch(() => undefined);
    if (keep) {
      await new Promise((resolve) => setTimeout(resolve, 30));
      await harness.flushAfter();
    } else harness.dropAfter();
    return { status: res.status, json, location: res.headers.get("location"), headers: res.headers };
  }

  async function render(name: string, who: Who | null, path: string, props: Record<string, unknown>): Promise<unknown> {
    harness.signInAs(who ? people[who] : null);
    setRequestPath(path);
    const element = await pages[name].default(props);
    harness.dropAfter();
    return element;
  }

  async function shareGallery(token: string) {
    const element = await render("share", null, `/s/${token}`, { params: Promise.resolve({ token }) });
    const gallery = findProps(element, (props) => Array.isArray(props.assets) && "note" in props)[0];
    assert.ok(gallery, "the gallery renders");
    return gallery as { note: string | null; assets: { id: string; previewUrl: string | null; downloads: { name: string; href: string }[] }[] };
  }

  async function filePage(who: Who, id: string) {
    const element = (await render("asset", who, `/assets/${id}`, {
      params: Promise.resolve({ id }),
      searchParams: Promise.resolve({}),
    })) as {
      props: {
        asset: { media: { detail: string } };
        actions: { download: boolean };
        guestAccess: { level: string | null; expiresAt?: string | null } | null;
      };
    };
    return { detail: element.props.asset.media.detail, actions: element.props.actions, guestAccess: element.props.guestAccess };
  }

  const download = (who: Who | null, id: string, query = "preset=original") =>
    call("download", "GET", who, `/api/assets/${id}/download?${query}`, undefined, { id });

  async function library(who: Who, query: string) {
    const res = await call("library", "GET", who, `/api/library?${query}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const assets = res.json.assets as { id: string; media: { grid: string }; guest_download?: boolean }[];
    return { total: res.json.total as number, assets: new Map(assets.map((asset) => [asset.id, asset])) };
  }

  before(async () => {
    assert.ok(migrationFiles().includes(MIGRATION));
    db = await createTestDatabase("almdam_t_batch_oct29");
    await applyMigrations(db.adminUrl, migrationFiles());
    // Safe to run twice.
    await applyMigrations(db.adminUrl, [MIGRATION]);
    admin = new Pool({ connectionString: db.adminUrl });
    const roles: Record<Who, SeedUser["role"]> = { admin: "admin", approver: "approver", viewer: "viewer", guest: "guest", otherGuest: "guest" };
    for (const who of Object.keys(roles) as Who[]) {
      people[who] = await seedUser(admin, `${who.toLowerCase()}@${roles[who] === "guest" ? "vendor.example" : "autumnhc.net"}`, roles[who]);
      await admin.query(`update asset_library.app_users set display_name = $2 where id = $1`, [people[who].id, `${who} Person`]);
    }
    ids.photo = await seedAsset(admin, { filename: "pier-photo.jpg" });
    ids.second = await seedAsset(admin, { filename: "pier-second.jpg" });
    ids.third = await seedAsset(admin, { filename: "pier-third.jpg" });
    ids.expired = await seedAsset(admin, { filename: "pier-expired.jpg", status: "restricted" });
    await admin.query(
      `update asset_library.assets set restriction_reason = 'asset_expired', expires_at = now() - interval '2 days', expired_at = now() - interval '1 day' where id = $1`,
      [ids.expired],
    );
    ids.restricted = await seedAsset(admin, { filename: "pier-restricted.jpg", status: "restricted" });
    await admin.query(`update asset_library.assets set restriction_reason = 'manual' where id = $1`, [ids.restricted]);
    // Approved, but its own expiry date already passed: the picture rule watermarks it below Approver.
    ids.markedApproved = await seedAsset(admin, { filename: "pier-marked.jpg" });
    await admin.query(`update asset_library.assets set expired_at = now() - interval '1 day' where id = $1`, [ids.markedApproved]);
    ids.onePage = await seedAsset(admin, { filename: "fall-festival.pdf", mimeType: "application/pdf", status: "pending" });
    ids.twoPages = await seedAsset(admin, { filename: "dining-menu.pdf", mimeType: "application/pdf", status: "pending" });
    for (const [id, key, bytes] of [
      [ids.onePage, ONE_PAGE_KEY, ONE_PAGE],
      [ids.twoPages, TWO_PAGES_KEY, TWO_PAGES],
    ] as const) {
      await admin.query(
        `update asset_library.asset_versions set original_storage = 'r2', original_storage_path = $2, original_bytes = $3 where asset_id = $1`,
        [id, key, bytes.length],
      );
    }
    ids.shareCollection = (await admin.query<{ id: string }>(`insert into asset_library.collections (name) values ('Pier share') returning id::text as id`)).rows[0].id;
    await admin.query(`insert into asset_library.collection_assets (collection_id, asset_id, position) values ($1, $2, 0)`, [ids.shareCollection, ids.photo]);

    harness = installRouteHarness(db.appUrl);
    const r2 = load<Record<string, unknown>>("lib/r2.ts");
    fakeModule("lib/r2.ts", {
      ...r2,
      readObjectBytes: async (key: string) => (key === TWO_PAGES_KEY ? TWO_PAGES : ONE_PAGE),
    });
    // Page 2 of a PDF fails the way Cloudinary and the image engine fail for a page that is not there.
    fakeModule("lib/media-fetch.ts", {
      fetchMedia: async (_media: unknown, url: string) => {
        fetched.push(url);
        if (/\/pg_2,/.test(url)) return new Response("Invalid page", { status: 400 });
        return new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { "content-type": "image/jpeg" } });
      },
    });
    const gateway = load<Record<string, unknown>>("lib/ai-gateway.ts");
    fakeModule("lib/ai-gateway.ts", {
      ...gateway,
      gatewayCredentialsPresent: async () => true,
      analyzeImages: async (input: { images: Uint8Array[]; documentText?: { text: string } | null }) => {
        sentToAi.push({ images: input.images.length, documentText: input.documentText?.text ?? null });
        return {
          ok: true,
          model: "anthropic/claude-haiku-5.5",
          value: {
            description: "A one-page flyer for a fall festival on the lawn.",
            keywords: ["flyer", "fall festival", "lawn", "event", "Flyer"],
            visible_text: "Fall festival",
            phi: { categories: [], reasons: [] },
            confidence: "high",
          },
        };
      },
      embedTexts: async (input: { values: string[] }) => ({ ok: true, vectors: input.values.map(() => Array.from({ length: 1536 }, (_, i) => (i === 0 ? 1 : 0))) }),
      embedSearchQuery: async () => ({ ok: false, code: "auth" }),
    });

    routes.download = load("app/api/assets/[id]/download/route.ts");
    routes.bundle = load("app/api/assets/[id]/download/bundle/route.ts");
    routes.bulk = load("app/api/assets/bulk/route.ts");
    routes.library = load("app/api/library/route.ts");
    routes.shares = load("app/api/libraries/[id]/shares/route.ts");
    routes.shareDownload = load("app/api/share/[token]/download/route.ts");
    routes.guestAccess = load("app/api/requests/guest-access/route.ts");
    routes.decide = load("app/api/requests/[id]/files/route.ts");
    routes.guestShares = load("app/api/assets/[id]/guest-shares/route.ts");
    routes.link = load("app/api/assets/[id]/link/route.ts");
    pages.share = load("app/s/[token]/page.tsx");
    pages.asset = load("app/(staff)/assets/[id]/page.tsx");
    ({ runAfterUpload } = load<{ runAfterUpload: typeof runAfterUpload }>("lib/ai-followup.ts"));
    ({ resolveStaffDownload } = load<{ resolveStaffDownload: typeof resolveStaffDownload }>("lib/staff-download.ts"));
    const grants = load<{ loadGuestFiles: (id: string) => Promise<unknown> }>("lib/guest-shares.ts");
    loadAccess = grants.loadGuestFiles;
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
  // Item 1: watermarked means view only
  // -------------------------------------------------------------------------------------------

  test("item 1: a Watermarked share link shows no download and refuses its download address; a Full link downloads", async () => {
    const marked = await call(
      "shares",
      "POST",
      "admin",
      `/api/libraries/${ids.shareCollection}/shares`,
      { access_mode: "watermarked", watermark_enabled: true, watermark_text: "Autumn Lake" },
      { id: ids.shareCollection },
    );
    assert.equal(marked.status, 200, JSON.stringify(marked.json));
    const markedToken = String((marked.json.link as { token: string }).token);
    const page = await shareGallery(markedToken);
    assert.match(page.note ?? "", /View only/);
    for (const asset of page.assets) {
      assert.match(asset.previewUrl ?? "", MARK, "the watermark is unchanged");
      assert.deepEqual(asset.downloads, []);
    }
    for (const preset of ["original", "web-large", "social-square", ""]) {
      const res = await call("shareDownload", "GET", null, `/api/share/${markedToken}/download?asset=${ids.photo}&preset=${preset}`, undefined, { token: markedToken });
      assert.equal(res.status, 403, preset);
      assert.equal(res.json.error, "This link is view only. Downloads are off for watermarked links.");
      assert.equal(res.location, null);
    }

    const full = await call("shares", "POST", "admin", `/api/libraries/${ids.shareCollection}/shares`, { access_mode: "full" }, { id: ids.shareCollection });
    const fullToken = String((full.json.link as { token: string }).token);
    const fullPage = await shareGallery(fullToken);
    assert.equal(fullPage.note, null);
    assert.ok(fullPage.assets.every((asset) => asset.downloads.length > 0));
    assert.ok(fullPage.assets.every((asset) => !MARK.test(asset.previewUrl ?? "")));
    const ok = await call("shareDownload", "GET", null, `/api/share/${fullToken}/download?asset=${ids.photo}&preset=original`, undefined, { token: fullToken });
    assert.equal(ok.status, 302);
  });

  test("item 1: an expired file is view only below Approver, even when the bypass role says Viewer", async () => {
    await setSetting(admin, "asset_expiry_bypass_role", "viewer");
    try {
      for (const query of ["preset=original", "preset=web-large", "preset=web-large&preview=240"]) {
        assert.equal((await download("viewer", ids.expired, query)).status, 403, query);
      }
      assert.equal((await filePage("viewer", ids.expired)).actions.download, false);
      const bundle = await call("bundle", "POST", "viewer", `/api/assets/${ids.expired}/download/bundle`, { items: [{ preset: "web-large" }] }, { id: ids.expired });
      assert.equal(bundle.status, 403);
      const zip = await call("bulk", "POST", "viewer", "/api/assets/bulk", { action: "download", ids: [ids.expired], preset: "original" });
      assert.deepEqual((zip.json.ok as string[]) ?? [], []);
      assert.ok(((zip.json.failed as { id: string }[]) ?? []).some((row) => row.id === ids.expired), JSON.stringify(zip.json));
      // Approvers see it clean, so they still download it.
      assert.equal((await download("approver", ids.expired)).status, 302);
      assert.equal((await filePage("approver", ids.expired)).actions.download, true);
    } finally {
      await setSetting(admin, "asset_expiry_bypass_role", "approver");
    }
  });

  test("item 1: whatever the picture rule watermarks is refused by the download route with the view-only message", async () => {
    const viewer = await download("viewer", ids.markedApproved);
    assert.equal(viewer.status, 403);
    assert.equal(viewer.json.error, "You can only view this file: it shows with a watermark for you, so it can't be downloaded.");
    assert.match((await filePage("viewer", ids.markedApproved)).detail, MARK);
    assert.equal((await filePage("viewer", ids.markedApproved)).actions.download, false);
    assert.equal((await download("viewer", ids.photo)).status, 302, "a clean file still downloads");
  });

  test("item 1: a Guest with Full access downloads a clean file, never a restricted one it sees watermarked", async () => {
    for (const id of [ids.third, ids.restricted]) {
      const res = await call("guestShares", "POST", "approver", `/api/assets/${id}/guest-shares`, { user_id: people.otherGuest.id, level: "full" }, { id }, true);
      assert.equal(res.status, 200, JSON.stringify(res.json));
    }
    assert.equal((await download("otherGuest", ids.third)).status, 302);
    assert.equal((await download("otherGuest", ids.restricted)).status, 403);
    assert.equal((await filePage("otherGuest", ids.restricted)).actions.download, false);
    assert.equal((await download("otherGuest", ids.photo)).status, 403, "not shared: watermarked, view only");
  });

  test("item 1: AI apps' download links follow the same rule (get_download_link and its ticket use resolveStaffDownload)", async () => {
    const viewer = { email: people.viewer.email, role: "viewer", capabilities: [] as string[] };
    const refused = await resolveStaffDownload(viewer, { assetId: ids.markedApproved, preset: "web-large" });
    assert.deepEqual({ ok: refused.ok, status: refused.status }, { ok: false, status: 403 });
    assert.match(refused.error ?? "", /only view this file/);
    assert.equal((await resolveStaffDownload(viewer, { assetId: ids.photo })).ok, true);
    const guest = { email: people.otherGuest.email, role: "guest", capabilities: [], guestFiles: await loadAccess(people.otherGuest.id) };
    assert.equal((await resolveStaffDownload(guest, { assetId: ids.restricted })).ok, false);
  });

  // -------------------------------------------------------------------------------------------
  // Item 3: PDFs get AI tags
  // -------------------------------------------------------------------------------------------

  async function aiTags(id: string): Promise<string[]> {
    const rows = await adminQuery<{ name: string }>(
      db.adminUrl,
      `select t.name from asset_library.asset_ai_tags aat join asset_library.ai_tags t on t.id = aat.ai_tag_id where aat.asset_id = $1 order by t.name`,
      [id],
    );
    return rows.map((row) => row.name);
  }

  async function analysis(id: string) {
    const [row] = await adminQuery<{ status: string; error_code: string | null; description: string | null }>(
      db.adminUrl,
      `select status, error_code, description from asset_library.asset_ai_analysis where asset_id = $1`,
      [id],
    );
    return row;
  }

  test("item 3: a new one-page PDF gets AI tags and a description; only page 1 is asked for", async () => {
    fetched.length = 0;
    sentToAi.length = 0;
    await runAfterUpload([ids.onePage]);
    harness.dropAfter();
    const row = await analysis(ids.onePage);
    assert.equal(row?.status, "done", JSON.stringify(row));
    assert.equal(row?.error_code, null);
    assert.match(row?.description ?? "", /fall festival/);
    assert.deepEqual(await aiTags(ids.onePage), ["event", "fall festival", "flyer", "lawn"]);
    assert.ok(fetched.length >= 1 && fetched.every((url) => !/\/pg_2,/.test(url)), JSON.stringify(fetched));
    assert.ok(fetched.some((url) => /\/pg_1,c_limit,w_1536/.test(url)));
    assert.equal(sentToAi.at(-1)?.images, 1);
    assert.match(sentToAi.at(-1)?.documentText ?? "", /Fall festival/);
  });

  test("item 3: a two-page PDF whose page 2 fails to render is still read from page 1 and its text", async () => {
    fetched.length = 0;
    sentToAi.length = 0;
    await runAfterUpload([ids.twoPages]);
    harness.dropAfter();
    assert.equal((await analysis(ids.twoPages))?.status, "done");
    assert.ok(fetched.some((url) => /\/pg_2,/.test(url)), "page 2 was asked for (it exists)");
    assert.equal(sentToAi.at(-1)?.images, 1, "and the reading went ahead without it");
    assert.match(sentToAi.at(-1)?.documentText ?? "", /Page 2\nDesserts/);
    assert.ok((await aiTags(ids.twoPages)).length > 0);
  });

  // -------------------------------------------------------------------------------------------
  // Item 5: access that ends
  // -------------------------------------------------------------------------------------------

  test("migration: one nullable column, additive, safe to run twice; the app role still cannot delete", async () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${MIGRATION}`, "utf8")
      .split("\n")
      .filter((line) => !line.trim().startsWith("--"))
      .join("\n");
    assert.doesNotMatch(sql, /\b(drop|truncate|delete\s+from|update\s+asset_library|rename)\b/i);
    const [column] = await adminQuery<{ data_type: string; is_nullable: string }>(
      db.adminUrl,
      `select data_type, is_nullable from information_schema.columns
        where table_schema = 'asset_library' and table_name = 'asset_guest_shares' and column_name = 'expires_at'`,
    );
    assert.deepEqual(column, { data_type: "timestamp with time zone", is_nullable: "YES" });
    const [privileges] = await adminQuery<{ u: boolean; d: boolean }>(
      db.adminUrl,
      `select has_table_privilege('asset_library_app', 'asset_library.asset_guest_shares', 'update') as u,
              has_table_privilege('asset_library_app', 'asset_library.asset_guest_shares', 'delete') as d`,
    );
    assert.deepEqual(privileges, { u: true, d: false });
  });

  test("item 5: approving a request for 1 day: clean and downloadable; after the end: watermarked, view only, not 'fully usable'", async () => {
    const asked = await call("guestAccess", "POST", "guest", "/api/requests/guest-access", { asset_ids: [ids.second], level: "full" }, undefined, true);
    assert.equal(asked.status, 200, JSON.stringify(asked.json));
    const requestId = String(asked.json.request_id);
    assert.equal((await call("decide", "POST", "approver", `/api/requests/${requestId}/files`, { all: "approve", expires: "yesterday" }, { id: requestId })).status, 400);
    const before = Date.now();
    const approved = await call("decide", "POST", "approver", `/api/requests/${requestId}/files`, { all: "approve", expires: "1d" }, { id: requestId }, true);
    assert.equal(approved.status, 200, JSON.stringify(approved.json));
    const [share] = await adminQuery<{ level: string; expires_at: Date }>(
      db.adminUrl,
      `select level, expires_at from asset_library.asset_guest_shares where asset_id = $1 and user_id = $2`,
      [ids.second, people.guest.id],
    );
    assert.equal(share.level, "full");
    const ends = share.expires_at.getTime() - before;
    assert.ok(ends > 23.9 * 3600_000 && ends < 24.1 * 3600_000, `ends in about a day: ${ends}`);

    const live = await library("guest", "q=pier");
    assert.doesNotMatch(live.assets.get(ids.second)?.media.grid ?? "", MARK, "clean while it lasts");
    assert.equal(live.assets.get(ids.second)?.guest_download, true);
    assert.equal((await download("guest", ids.second)).status, 302);
    const page = await filePage("guest", ids.second);
    assert.equal(page.actions.download, true);
    assert.equal(page.guestAccess?.expiresAt, share.expires_at.toISOString(), "the guest is told when it ends");
    assert.ok((await library("guest", "q=pier&usable=1")).assets.has(ids.second));

    // The end passes.
    await admin.query(`update asset_library.asset_guest_shares set expires_at = now() - interval '1 minute' where asset_id = $1 and user_id = $2`, [ids.second, people.guest.id]);
    const ended = await library("guest", "q=pier");
    assert.match(ended.assets.get(ids.second)?.media.grid ?? "", MARK, "watermarked again");
    assert.equal(ended.assets.get(ids.second)?.guest_download, undefined);
    assert.equal((await download("guest", ids.second)).status, 403);
    assert.equal((await filePage("guest", ids.second)).actions.download, false);
    assert.ok(!(await library("guest", "q=pier&usable=1")).assets.has(ids.second));
    // The Share dialog no longer lists the ended share, and asking again is possible.
    const listed = await call("guestShares", "GET", "approver", `/api/assets/${ids.second}/guest-shares`, undefined, { id: ids.second });
    assert.ok(!(listed.json.shares as { userId: string }[]).some((row) => row.userId === people.guest.id));
    const again = await call("guestAccess", "POST", "guest", "/api/requests/guest-access", { asset_ids: [ids.second], level: "viewer" }, undefined, true);
    assert.deepEqual(again.json.ok, [ids.second]);
  });

  test("item 5: the Share dialog sets, shows, and changes when a person's access ends", async () => {
    const id = ids.photo;
    const shared = await call("guestShares", "POST", "approver", `/api/assets/${id}/guest-shares`, { user_id: people.guest.id, level: "viewer", expires: "1w" }, { id }, true);
    assert.equal(shared.status, 200, JSON.stringify(shared.json));
    assert.match(String(shared.json.message), /until .* UTC/);
    let list = await call("guestShares", "GET", "approver", `/api/assets/${id}/guest-shares`, undefined, { id });
    const row = () => (list.json.shares as { userId: string; level: string; expiresAt: string | null }[]).find((item) => item.userId === people.guest.id);
    assert.ok(row()?.expiresAt, "the end is shown");
    // Changing only the level keeps the end.
    await call("guestShares", "POST", "approver", `/api/assets/${id}/guest-shares`, { user_id: people.guest.id, level: "full" }, { id }, true);
    list = await call("guestShares", "GET", "approver", `/api/assets/${id}/guest-shares`, undefined, { id });
    assert.equal(row()?.level, "full");
    assert.ok(row()?.expiresAt);
    // Changing only the end is a change too.
    const never = await call("guestShares", "POST", "approver", `/api/assets/${id}/guest-shares`, { user_id: people.guest.id, level: "full", expires: "never" }, { id }, true);
    assert.equal(never.json.changed, true);
    list = await call("guestShares", "GET", "approver", `/api/assets/${id}/guest-shares`, undefined, { id });
    assert.equal(row()?.expiresAt, null);
    const bad = await call("guestShares", "POST", "approver", `/api/assets/${id}/guest-shares`, { user_id: people.guest.id, level: "full", expires: "2020-01-01" }, { id });
    assert.equal(bad.status, 400);
    const activity = await adminQuery<{ after: { expires_at?: string | null } }>(
      db.adminUrl,
      `select after from asset_library.audit_log where asset_id = $1 and action = 'guest_share.file' order by occurred_at`,
      [id],
    );
    assert.ok(activity.some((entry) => entry.after?.expires_at), "Activity records the end");
  });

  test("item 5: the link's end is set when it is made, changed in place (same address), and an ended link stops", async () => {
    const id = ids.third;
    const made = await call("link", "POST", "approver", `/api/assets/${id}/link`, { mode: "full", expires: "1d" }, { id }, true);
    assert.equal(made.status, 200, JSON.stringify(made.json));
    const token = String(made.json.token);
    assert.ok(made.json.expiresAt);
    assert.equal((await call("shareDownload", "GET", null, `/api/share/${token}/download?asset=${id}&preset=original`, undefined, { token })).status, 302);

    const moved = await call("link", "POST", "approver", `/api/assets/${id}/link`, { mode: "full", expires: "1w" }, { id }, true);
    assert.equal(moved.json.token, token, "same address");
    assert.equal(moved.json.changed, true);
    assert.ok(Date.parse(String(moved.json.expiresAt)) > Date.parse(String(made.json.expiresAt)));
    const [audit] = await adminQuery<{ n: number }>(
      db.adminUrl,
      `select count(*)::int as n from asset_library.audit_log where asset_id = $1 and action = 'share_link.expiry_change'`,
      [id],
    );
    assert.equal(audit.n, 1);

    await admin.query(`update asset_library.library_share_links set expires_at = now() - interval '1 minute' where token = $1`, [token]);
    assert.equal((await call("shareDownload", "GET", null, `/api/share/${token}/download?asset=${id}&preset=original`, undefined, { token })).status, 404);
    await assert.rejects(() => shareGallery(token), "the page is not found");
    const state = await call("link", "GET", "approver", `/api/assets/${id}/link`, undefined, { id });
    assert.equal(state.json.mode, "off");
  });
});
