/**
 * Batch 10-28, items 3 and 5, called directly (no browser) on a database built from every migration
 * (lib/test-support/pg-harness.ts) as `asset_library_app`. Faked: sign-in and Next's request helpers
 * (lib/test-support/route-harness.ts).
 *
 *   item 3   A Guest asks for access to one file and to several at once; the request goes to the
 *            queue with a bell notice, duplicates are skipped, and the people who answer requests
 *            approve or deny each file or all of them. Approving shares the file with the Guest at
 *            the asked level (restricted files stay watermarked); the Guest hears the outcome.
 *            "Only files I can fully use" filters the Library on the server with matching counts.
 *   item 5   The Share dialog: Add people offers every account (only Guests are saved), and
 *            "Anyone with the link" makes an ordinary /s link on a hidden one-file collection that
 *            never shows in Collections; changing the delivery makes a new link and Off stops it.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, MIGRATIONS_DIR, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedUser, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();
const REQUESTS_MIGRATION = "20261101120000_guest_access_requests.sql";
const LINKS_MIGRATION = "20261101120100_file_share_links.sql";

type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Who = "admin" | "approver" | "viewer" | "guest" | "otherGuest";

/** A protected (tiled) or share watermark in a picture address. */
const MARK = /l_text:Arial_\d+_bold/;

describe("batch 10-28: guest access requests, the usable filter, and the Share dialog", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const people = {} as Record<Who, SeedUser>;
  const ids = {} as Record<string, string>;
  const routes = {} as Record<string, Record<string, Handler>>;
  let fulfil: Record<string, Handler>;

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
    return { status: res.status, json, location: res.headers.get("location") };
  }

  const ask = (who: Who, assetIds: string[], level: "viewer" | "full", message?: string) =>
    call("guestAccess", "POST", who, "/api/requests/guest-access", { asset_ids: assetIds, level, message }, undefined, true);
  const decide = (who: Who, requestId: string, body: unknown) =>
    call("decide", "POST", who, `/api/requests/${requestId}/files`, body, { id: requestId }, true);

  async function libraryIds(who: Who, query: string) {
    const res = await call("library", "GET", who, `/api/library?${query}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    const assets = res.json.assets as { id: string; media: { grid: string } }[];
    return { total: res.json.total as number, assets: new Map(assets.map((asset) => [asset.id, asset])) };
  }

  async function facets(who: Who, query: string) {
    const res = await call("facets", "GET", who, `/api/library/facets?${query}`);
    assert.equal(res.status, 200, JSON.stringify(res.json));
    return res.json as { usable: number; limited: number; restricted: number };
  }

  before(async () => {
    const files = migrationFiles();
    assert.ok(files.includes(REQUESTS_MIGRATION) && files.includes(LINKS_MIGRATION));
    db = await createTestDatabase("almdam_t_batch_oct28");
    await applyMigrations(db.adminUrl, files);
    // Both are safe to run twice.
    await applyMigrations(db.adminUrl, [REQUESTS_MIGRATION, LINKS_MIGRATION]);
    admin = new Pool({ connectionString: db.adminUrl });
    const roles: Record<Who, SeedUser["role"]> = { admin: "admin", approver: "approver", viewer: "viewer", guest: "guest", otherGuest: "guest" };
    for (const who of Object.keys(roles) as Who[]) {
      people[who] = await seedUser(admin, `${who.toLowerCase()}@${roles[who] === "guest" ? "vendor.example" : "autumnhc.net"}`, roles[who]);
      await admin.query(`update asset_library.app_users set display_name = $2 where id = $1`, [people[who].id, `${who} Person`]);
    }
    ids.one = await seedAsset(admin, { filename: "dock-one.jpg" });
    ids.two = await seedAsset(admin, { filename: "dock-two.jpg" });
    ids.three = await seedAsset(admin, { filename: "dock-three.jpg" });
    ids.four = await seedAsset(admin, { filename: "dock-four.jpg" });
    ids.restricted = await seedAsset(admin, { filename: "dock-restricted.jpg", status: "restricted" });
    await admin.query(`update asset_library.assets set restriction_reason = 'manual' where id = $1`, [ids.restricted]);
    ids.pending = await seedAsset(admin, { filename: "dock-pending.jpg", status: "pending" });

    harness = installRouteHarness(db.appUrl);
    routes.guestAccess = load("app/api/requests/guest-access/route.ts");
    routes.decide = load("app/api/requests/[id]/files/route.ts");
    routes.request = load("app/api/requests/[id]/route.ts");
    routes.library = load("app/api/library/route.ts");
    routes.facets = load("app/api/library/facets/route.ts");
    routes.download = load("app/api/assets/[id]/download/route.ts");
    routes.link = load("app/api/assets/[id]/link/route.ts");
    routes.guestShares = load("app/api/assets/[id]/guest-shares/route.ts");
    routes.collections = load("app/api/collections/route.ts");
    routes.shareDownload = load("app/api/share/[token]/download/route.ts");
    fulfil = load("app/api/requests/[id]/fulfil/route.ts");
    routes.fulfil = fulfil;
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

  test("migrations: additive; the app role reads, adds, and changes request files but never deletes them", async () => {
    for (const name of [REQUESTS_MIGRATION, LINKS_MIGRATION]) {
      const sql = readFileSync(`${MIGRATIONS_DIR}/${name}`, "utf8")
        .split("\n")
        .filter((line) => !line.trim().startsWith("--"))
        .join("\n")
        .replace(/^\s*(grant|revoke)\b[^;]*;/gim, "")
        // The request type check is dropped and added again with one more value.
        .replace(/drop constraint if exists asset_requests_request_type_check/i, "");
      assert.doesNotMatch(sql, /\b(drop|truncate|delete\s+from|update\s+asset_library|alter\s+table\s+\S+\s+(drop|rename))\b/i, name);
    }
    const [privileges] = await adminQuery<{ s: boolean; i: boolean; u: boolean; d: boolean; anon: boolean }>(
      db.adminUrl,
      `select has_table_privilege('asset_library_app', 'asset_library.asset_request_files', 'select') as s,
              has_table_privilege('asset_library_app', 'asset_library.asset_request_files', 'insert') as i,
              has_table_privilege('asset_library_app', 'asset_library.asset_request_files', 'update') as u,
              has_table_privilege('asset_library_app', 'asset_library.asset_request_files', 'delete') as d,
              has_table_privilege('anon', 'asset_library.asset_request_files', 'select') as anon`,
    );
    assert.deepEqual(privileges, { s: true, i: true, u: true, d: false, anon: false });
  });

  test("item 3: only guests ask; a guest asks for one file, the queue hears about it, and asking again is skipped", async () => {
    assert.equal((await ask("viewer", [ids.one], "viewer")).status, 403, "Viewers already see approved files clean");
    const first = await ask("guest", [ids.one], "full", "For the open house flyer");
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.deepEqual(first.json.ok, [ids.one]);
    ids.singleRequest = String(first.json.request_id);
    const [row] = await adminQuery<{ request_type: string; status: string; title: string; details: string; target_asset_id: string }>(
      db.adminUrl,
      `select request_type, status, title, details, target_asset_id::text as target_asset_id from asset_library.asset_requests where id = $1`,
      [ids.singleRequest],
    );
    assert.deepEqual(row, { request_type: "guest_access", status: "new", title: "Access to dock-one.jpg", details: "For the open house flyer", target_asset_id: ids.one });
    // Approvers and Admins (See Requests) get a bell notice that opens the request.
    const notices = await adminQuery<{ recipient_user_id: string; link_path: string }>(
      db.adminUrl,
      `select recipient_user_id::text as recipient_user_id, link_path from asset_library.notifications where entity_id = $1 order by recipient_user_id`,
      [ids.singleRequest],
    );
    assert.deepEqual(new Set(notices.map((n) => n.recipient_user_id)), new Set([people.admin.id, people.approver.id]));
    assert.ok(notices.every((n) => n.link_path === `/requests/${ids.singleRequest}`));
    // The same file again: skipped, no second request.
    const again = await ask("guest", [ids.one], "full");
    assert.equal(again.status, 200);
    assert.deepEqual(again.json.ok, []);
    assert.equal(again.json.request_id, null);
    assert.match(JSON.stringify(again.json.failed), /already asked/);
    // A file waiting for review cannot be asked for.
    const pending = await ask("guest", [ids.pending], "viewer");
    assert.match(JSON.stringify(pending.json.failed), /can't be shared/);
  });

  test("item 3: several files at once become one request; approvers answer per file, and the guest gets the outcome", async () => {
    const many = await ask("guest", [ids.two, ids.three, ids.restricted], "viewer");
    assert.equal(many.status, 200, JSON.stringify(many.json));
    assert.deepEqual(new Set(many.json.ok as string[]), new Set([ids.two, ids.three, ids.restricted]));
    const requestId = String(many.json.request_id);
    // The generic fulfil and status change refuse a guest's request: it is answered file by file.
    assert.equal((await call("fulfil", "POST", "approver", `/api/requests/${requestId}/fulfil`, { kind: "assets", asset_ids: [ids.two] }, { id: requestId })).status, 400);
    assert.equal((await call("request", "PATCH", "approver", `/api/requests/${requestId}`, { status: "in_progress" }, { id: requestId })).status, 409);
    // Only people who work the queue decide.
    assert.equal((await decide("viewer", requestId, { all: "approve" })).status, 403);

    // Before: watermarked for the guest.
    assert.match((await libraryIds("guest", "q=dock")).assets.get(ids.two)?.media.grid ?? "", MARK);
    const firstPass = await decide("approver", requestId, {
      decisions: [
        { asset_id: ids.two, decision: "approve" },
        { asset_id: ids.three, decision: "deny" },
      ],
    });
    assert.equal(firstPass.status, 200, JSON.stringify(firstPass.json));
    assert.equal(firstPass.json.status, "in_progress");
    const rest = await decide("admin", requestId, { all: "approve" });
    assert.equal(rest.status, 200, JSON.stringify(rest.json));
    assert.deepEqual(rest.json.approved, [ids.restricted]);
    assert.equal(rest.json.status, "fulfilled");
    // Nothing left to answer.
    assert.equal((await decide("admin", requestId, { all: "deny" })).status, 409);

    const shares = await adminQuery<{ asset_id: string; level: string }>(
      db.adminUrl,
      `select asset_id::text as asset_id, level from asset_library.asset_guest_shares where user_id = $1 order by asset_id`,
      [people.guest.id],
    );
    assert.deepEqual(new Map(shares.map((row) => [row.asset_id, row.level])), new Map([[ids.two, "viewer"], [ids.restricted, "viewer"]]));
    // After: approved clean; denied and restricted stay watermarked; the other guest is unchanged.
    const lib = await libraryIds("guest", "q=dock&restricted=1");
    assert.doesNotMatch(lib.assets.get(ids.two)?.media.grid ?? "", MARK, "approved: clean");
    assert.match(lib.assets.get(ids.three)?.media.grid ?? "", MARK, "denied: still watermarked");
    assert.match(lib.assets.get(ids.restricted)?.media.grid ?? "", MARK, "restricted: watermarked even after approval");
    assert.match((await libraryIds("otherGuest", "q=dock")).assets.get(ids.two)?.media.grid ?? "", MARK);
    // Viewer level: no downloads.
    assert.equal((await call("download", "GET", "guest", `/api/assets/${ids.two}/download?preset=original`, undefined, { id: ids.two })).status, 403);
    // One outcome notice for the guest.
    const answer = await adminQuery<{ title: string; link_path: string }>(
      db.adminUrl,
      `select title, link_path from asset_library.notifications where recipient_user_id = $1 and entity_id = $2`,
      [people.guest.id, requestId],
    );
    assert.deepEqual(answer, [{ title: "Your access request: 2 approved, 1 declined", link_path: `/requests/mine/${requestId}` }]);
    const activity = await adminQuery<{ action: string }>(
      db.adminUrl,
      `select action from asset_library.audit_log where entity_id in ($1, $2, $3) order by occurred_at, id`,
      [requestId, ids.two, ids.restricted],
    );
    assert.ok(activity.some((row) => row.action === "request.fulfil"));
    assert.equal(activity.filter((row) => row.action === "guest_share.file").length, 2);
  });

  test("item 3: approving 'view and download' gives downloads; a single-file answer opens the file", async () => {
    const res = await decide("approver", ids.singleRequest, { all: "approve" });
    assert.equal(res.status, 200, JSON.stringify(res.json));
    assert.equal((await call("download", "GET", "guest", `/api/assets/${ids.one}/download?preset=original`, undefined, { id: ids.one })).status, 302);
    const [notice] = await adminQuery<{ title: string; link_path: string }>(
      db.adminUrl,
      `select title, link_path from asset_library.notifications where recipient_user_id = $1 and entity_id = $2`,
      [people.guest.id, ids.singleRequest],
    );
    assert.deepEqual(notice, { title: "Your access request was approved", link_path: `/assets/${ids.one}` });
    // A stronger share is never lowered by a later viewer-level approval.
    const lower = await ask("guest", [ids.one], "viewer");
    assert.match(JSON.stringify(lower.json.failed), /already have this access/);
  });

  test("item 3: 'Only files I can fully use' filters on the server, with matching counts", async () => {
    // Guest: only Full-access, approved files (dock-one). Viewer-level and restricted ones are limited.
    const all = await libraryIds("guest", "q=dock&restricted=1");
    const usable = await libraryIds("guest", "q=dock&restricted=1&usable=1");
    assert.deepEqual([...usable.assets.keys()], [ids.one]);
    assert.equal(usable.total, 1);
    const guestCounts = await facets("guest", "q=dock&restricted=1");
    assert.equal(guestCounts.usable, 1);
    assert.equal(guestCounts.limited, all.total - 1);
    // Viewer: everything approved is usable; restricted is limited (only when it is shown).
    const viewerCounts = await facets("viewer", "q=dock&restricted=1");
    assert.equal(viewerCounts.limited, 1);
    const viewerUsable = await libraryIds("viewer", "q=dock&restricted=1&usable=1");
    assert.ok(!viewerUsable.assets.has(ids.restricted));
    assert.equal(viewerUsable.total, 4);
    assert.equal((await facets("viewer", "q=dock")).limited, 0, "nothing limited: the filter stays hidden");
  });

  test("item 5: Add people offers every account, but only guests are saved", async () => {
    const guestsOnly = await call("guestShares", "GET", "approver", `/api/assets/${ids.four}/guest-shares?q=person`, undefined, { id: ids.four });
    assert.ok((guestsOnly.json.people as { role: string }[]).every((person) => person.role === "guest"));
    const everyone = await call("guestShares", "GET", "approver", `/api/assets/${ids.four}/guest-shares?q=person&everyone=1`, undefined, { id: ids.four });
    assert.ok((everyone.json.people as { role: string }[]).some((person) => person.role === "viewer"));
    const viewer = await call("guestShares", "POST", "approver", `/api/assets/${ids.four}/guest-shares`, { user_id: people.viewer.id, level: "full" }, { id: ids.four });
    assert.equal(viewer.status, 400);
    // Add a guest with view and download, change to view only, then remove.
    assert.equal((await call("guestShares", "POST", "approver", `/api/assets/${ids.four}/guest-shares`, { user_id: people.otherGuest.id, level: "full" }, { id: ids.four }, true)).status, 200);
    assert.equal((await call("download", "GET", "otherGuest", `/api/assets/${ids.four}/download?preset=original`, undefined, { id: ids.four })).status, 302);
    assert.equal((await call("guestShares", "POST", "approver", `/api/assets/${ids.four}/guest-shares`, { user_id: people.otherGuest.id, level: "viewer" }, { id: ids.four }, true)).status, 200);
    assert.equal((await call("download", "GET", "otherGuest", `/api/assets/${ids.four}/download?preset=original`, undefined, { id: ids.four })).status, 403);
    assert.equal((await call("guestShares", "POST", "approver", `/api/assets/${ids.four}/guest-shares`, { user_id: people.otherGuest.id, level: "none" }, { id: ids.four }, true)).status, 200);
    assert.match((await libraryIds("otherGuest", "q=dock-four")).assets.get(ids.four)?.media.grid ?? "", MARK, "removed: back to watermarked");
  });

  test("item 5: 'Anyone with the link' makes an /s link for one file that works signed out, never shows in Collections, and stops when off", async () => {
    assert.equal((await call("link", "GET", "viewer", `/api/assets/${ids.four}/link`, undefined, { id: ids.four })).status, 403);
    const before = await call("link", "GET", "approver", `/api/assets/${ids.four}/link`, undefined, { id: ids.four });
    assert.deepEqual(before.json, { ready: true, mode: "off", token: null, expiresAt: null, links_on: true });

    const full = await call("link", "POST", "approver", `/api/assets/${ids.four}/link`, { mode: "full" }, { id: ids.four }, true);
    assert.equal(full.status, 200, JSON.stringify(full.json));
    assert.equal(full.json.mode, "full");
    const fullToken = String(full.json.token);
    // Signed out: the original downloads.
    const signedOut = await call("shareDownload", "GET", null, `/api/share/${fullToken}/download?asset=${ids.four}&preset=original`, undefined, { token: fullToken });
    assert.equal(signedOut.status, 302);
    // The hidden collection is not a collection anyone sees.
    const listed = await call("collections", "GET", "admin", "/api/collections");
    assert.ok(!(listed.json.collections as { name: string }[]).some((row) => row.name === "dock-four.jpg"));
    // Asking again for the same delivery keeps the same link.
    const same = await call("link", "POST", "approver", `/api/assets/${ids.four}/link`, { mode: "full" }, { id: ids.four });
    assert.equal(same.json.token, fullToken);
    assert.equal(same.json.changed, false);

    // Watermarked: a new link; the old full one stops.
    const marked = await call("link", "POST", "approver", `/api/assets/${ids.four}/link`, { mode: "watermarked" }, { id: ids.four }, true);
    const markedToken = String(marked.json.token);
    assert.notEqual(markedToken, fullToken);
    assert.equal((await call("shareDownload", "GET", null, `/api/share/${fullToken}/download?asset=${ids.four}&preset=original`, undefined, { token: fullToken })).status, 404);
    // Watermarked links are view only (Oct 29, 2026, item 1).
    const markedDownload = await call("shareDownload", "GET", null, `/api/share/${markedToken}/download?asset=${ids.four}&preset=web-large`, undefined, { token: markedToken });
    assert.equal(markedDownload.status, 403);
    assert.match(String(markedDownload.json.error), /view only/);

    // Off: the link stops working.
    const off = await call("link", "POST", "approver", `/api/assets/${ids.four}/link`, { mode: "off" }, { id: ids.four }, true);
    assert.deepEqual({ mode: off.json.mode, token: off.json.token }, { mode: "off", token: null });
    assert.equal((await call("shareDownload", "GET", null, `/api/share/${markedToken}/download?asset=${ids.four}&preset=web-large`, undefined, { token: markedToken })).status, 404);

    // Restricted files never get a link.
    const restricted = await call("link", "POST", "approver", `/api/assets/${ids.restricted}/link`, { mode: "full" }, { id: ids.restricted });
    assert.equal(restricted.status, 400);
    const activity = await adminQuery<{ action: string; n: number }>(
      db.adminUrl,
      `select action, count(*)::int as n from asset_library.audit_log where asset_id = $1 and action like 'share_link.%' group by action order by action`,
      [ids.four],
    );
    assert.deepEqual(activity, [
      { action: "share_link.create", n: 2 },
      { action: "share_link.revoke", n: 2 },
    ]);
  });
});
