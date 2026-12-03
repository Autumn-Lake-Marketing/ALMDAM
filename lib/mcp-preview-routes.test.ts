/**
 * Item 9 (Oct 26, 2026): preview_url in AI tool answers, called directly: POST /api/mcp with real
 * personal keys, and GET /api/mcp/preview/<ticket>, on a database built from every migration
 * (lib/test-support/pg-harness.ts). Faked: sign-in plumbing and Next's request helpers
 * (lib/test-support/route-harness.ts), and the one server read of a picture (lib/media-fetch.ts),
 * which answers with a picture far bigger than the cap so the size cap is the server's own doing.
 *
 * What these prove:
 *   - preview_url is never a Cloudinary, image-engine, or original link: it is a link through ALMDAM
 *     (/api/mcp/preview/<ticket>) that works for 5 minutes.
 *   - Watermark by role: a person who only sees a file with a watermark (restricted, expired, or
 *     not approved, below Approver) gets no preview_url, and a link opened after the file became
 *     watermark-only for them answers the grey "Image unavailable" picture, never the clean one
 *     (and never a marked one). Approvers still get the picture of a restricted file.
 *   - Every fetch re-checks: an expired link answers 410; with AI apps off it answers 503 with
 *     Retry-After; a disconnected connection or a person demoted to guest answers 403; a release
 *     that ended or an open privacy flag stops it, like view_asset.
 *   - What it serves is the same small JPEG as view_asset (at most 768 px), made from a capped
 *     derivative, never the stored original.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import sharp from "sharp";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, params, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedUser, setSetting, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();
const LINK = /^http:\/\/localhost:3000\/api\/mcp\/preview\/([A-Za-z0-9_-]+\.[A-Za-z0-9_-]+)$/;

type Handler = (request: Request) => Promise<Response>;
type TicketHandler = (request: Request, context: { params: Promise<{ ticket: string }> }) => Promise<Response>;
type Person = SeedUser & { token: string; connectionId: string };
type FileKey = "approved" | "restricted" | "expired" | "pending" | "document" | "releaseEnded" | "phi" | "later";

describe("MCP preview links (item 9)", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let mcp: { POST: Handler };
  let preview: { GET: TicketHandler };
  let tickets: {
    downloadTicketKey: (secret: string) => Buffer | null;
    signDownloadTicket: (payload: unknown, key: Buffer) => string;
  };
  const ids = {} as Record<FileKey, string>;
  const fetched: string[] = [];
  let viewer: Person;
  let approver: Person;

  async function person(label: string, role: SeedUser["role"]): Promise<Person> {
    const user = await seedUser(admin, `preview.${label}.${randomUUID().slice(0, 6)}@autumnhc.net`, role);
    await admin.query(`insert into asset_library.ai_user_overrides (user_id, max_level) values ($1, 'admin')`, [user.id]);
    const conn = load<{ createPersonalKey: (input: { userId: string; name: string; levels: string[]; expiresAt: Date | null }) => Promise<{ token: string; connectionId: string }> }>(
      "lib/ai-connections.ts",
    );
    const key = await conn.createPersonalKey({ userId: user.id, name: `preview ${label}`, levels: ["read", "contribute", "review", "admin"], expiresAt: null });
    return { ...user, token: key.token, connectionId: key.connectionId };
  }

  async function call(p: Person, name: string, args: Record<string, unknown>): Promise<{ raw: string; data: Record<string, unknown> }> {
    const res = await mcp.POST(
      jsonRequest("/api/mcp", "POST", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, {
        authorization: `Bearer ${p.token}`,
        accept: "application/json, text/event-stream",
      }),
    );
    const raw = await res.text();
    harness.dropAfter();
    assert.equal(res.status, 200, `${name}: ${raw.slice(0, 200)}`);
    const parsed = JSON.parse(raw) as { result?: { isError?: boolean; content?: { type: string; text?: string }[] } };
    assert.notEqual(parsed.result?.isError, true, `${name} refused: ${raw.slice(0, 300)}`);
    const text = (parsed.result?.content ?? []).find((item) => item.type === "text")?.text ?? "{}";
    return { raw, data: JSON.parse(text) as Record<string, unknown> };
  }

  async function open(link: string): Promise<Response> {
    const match = LINK.exec(link);
    assert.ok(match, `a preview link: ${link}`);
    const res = await preview.GET(jsonRequest(link, "GET"), params({ ticket: match[1] }));
    harness.dropAfter();
    return res;
  }

  function forge(p: Person, assetId: string, expiresAt = Math.floor(Date.now() / 1000) + 300): string {
    const key = tickets.downloadTicketKey(process.env.CRON_SECRET!)!;
    return `http://localhost:3000/api/mcp/preview/${tickets.signDownloadTicket({ v: 1, k: "preview", c: p.connectionId, a: assetId, e: expiresAt }, key)}`;
  }

  async function assertUnavailable(res: Response, status: number, label: string) {
    assert.equal(res.status, status, label);
    assert.equal(res.headers.get("content-type"), "image/png", `${label}: the grey placeholder, not a picture of the file`);
    assert.match(res.headers.get("cache-control") ?? "", /no-store/, label);
    await res.arrayBuffer();
  }

  before(async () => {
    process.env.CRON_SECRET = "test-cron-secret-for-previews";
    db = await createTestDatabase("almdam_t_mcp_preview");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    harness = installRouteHarness(db.appUrl);
    const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#7a9a5c" } }).jpeg({ quality: 90 }).toBuffer();
    fakeModule("lib/media-fetch.ts", {
      fetchMedia: async (_media: unknown, url: string) => {
        fetched.push(url);
        return new Response(new Uint8Array(big), { status: 200, headers: { "content-type": "image/jpeg" } });
      },
    });
    mcp = load<{ POST: Handler }>("app/api/mcp/route.ts");
    preview = load<{ GET: TicketHandler }>("app/api/mcp/preview/[ticket]/route.ts");
    tickets = load("lib/ai-download-ticket.ts");
    await setSetting(admin, "ai_connector_enabled", true);

    ids.approved = await seedAsset(admin, { filename: "preview-garden.jpg" });
    ids.later = await seedAsset(admin, { filename: "preview-later.jpg" });
    ids.restricted = await seedAsset(admin, { filename: "preview-restricted.jpg", status: "restricted" });
    await admin.query(`update asset_library.assets set restriction_reason = 'manual' where id = $1`, [ids.restricted]);
    ids.expired = await seedAsset(admin, { filename: "preview-expired.jpg", status: "restricted" });
    await admin.query(
      `update asset_library.assets set restriction_reason = 'asset_expired', expires_at = now() - interval '2 days', expired_at = now() - interval '1 day' where id = $1`,
      [ids.expired],
    );
    ids.pending = await seedAsset(admin, { filename: "preview-pending.jpg", status: "pending" });
    ids.document = await seedAsset(admin, {
      filename: "preview-notes.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });
    ids.releaseEnded = await seedAsset(admin, { filename: "preview-release-ended.jpg" });
    const release = await admin.query<{ id: string }>(
      `insert into asset_library.photo_releases (signed_on, scopes, created_by, revoked_at, revoked_by, revoke_reason)
       values (current_date - 30, array['social'], 'seed@test', now(), 'seed@test', 'withdrawn') returning id::text as id`,
    );
    await admin.query(`insert into asset_library.asset_releases (asset_id, release_id, linked_by) values ($1, $2, 'seed@test')`, [
      ids.releaseEnded,
      release.rows[0].id,
    ]);
    ids.phi = await seedAsset(admin, { filename: "preview-chart.jpg" });
    await admin.query(
      `insert into asset_library.asset_ai_analysis (asset_id, status, model, description, keywords, visible_text, phi_flags, phi_reasons, phi_severity, source_fingerprint, analyzed_at)
       values ($1, 'done', 'test', 'a hallway', '{}', '', array['medical_info'], array['Chart visible'], 'review', 'fp-preview', now())`,
      [ids.phi],
    );

    viewer = await person("viewer", "viewer");
    approver = await person("approver", "approver");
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

  test("search_library: ALMDAM links that last 5 minutes, and none for files the person only sees watermarked", async () => {
    const { raw, data } = await call(viewer, "search_library", { query: "preview", include_restricted: true });
    assert.doesNotMatch(raw, /res\.cloudinary\.com|\/api\/media\/|cloudinary_url|originals\//, "no picture host or stored-file link anywhere");
    const results = data.results as { id: string; preview_url: string | null }[];
    const byId = new Map(results.map((row) => [row.id, row.preview_url]));
    assert.match(byId.get(ids.approved) ?? "", LINK, "approved file: a preview link");
    assert.ok(byId.has(ids.restricted), "the restricted file is listed with include_restricted");
    assert.equal(byId.get(ids.restricted), null, "restricted for a viewer: no preview");
    if (byId.has(ids.expired)) assert.equal(byId.get(ids.expired), null, "expired for a viewer: no preview");

    const ticket = LINK.exec(byId.get(ids.approved)!)![1];
    const payload = JSON.parse(Buffer.from(ticket.split(".")[0], "base64url").toString("utf8")) as { k: string; a: string; c: string; e: number };
    assert.equal(payload.k, "preview");
    assert.equal(payload.a, ids.approved);
    assert.equal(payload.c, viewer.connectionId);
    const left = payload.e - Date.now() / 1000;
    assert.ok(left > 240 && left <= 301, `expires in about 5 minutes (${Math.round(left)} s)`);

    const approverView = await call(approver, "search_library", { query: "preview", include_restricted: true });
    const approverRows = new Map((approverView.data.results as { id: string; preview_url: string | null }[]).map((row) => [row.id, row.preview_url]));
    assert.match(approverRows.get(ids.restricted) ?? "", LINK, "an approver sees the restricted file clean, so gets a link");
  });

  test("get_asset: link for clean files, null for watermark-only and files with no picture", async () => {
    assert.match(String((await call(viewer, "get_asset", { asset_id: ids.approved })).data.preview_url), LINK);
    assert.equal((await call(viewer, "get_asset", { asset_id: ids.restricted })).data.preview_url, null);
    assert.equal((await call(viewer, "get_asset", { asset_id: ids.expired })).data.preview_url, null);
    assert.equal((await call(viewer, "get_asset", { asset_id: ids.document })).data.preview_url, null, "a document has no picture");
    assert.match(String((await call(approver, "get_asset", { asset_id: ids.pending })).data.preview_url), LINK, "approvers see pending files clean");
  });

  test("opening a link: the same small JPEG as view_asset, from a capped derivative, never cached", async () => {
    const link = String((await call(viewer, "get_asset", { asset_id: ids.approved })).data.preview_url);
    const before = fetched.length;
    const res = await open(link);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("content-type"), "image/jpeg");
    assert.match(res.headers.get("cache-control") ?? "", /no-store/);
    assert.equal(res.headers.get("referrer-policy"), "no-referrer");
    assert.equal(res.headers.get("location"), null, "never a redirect");
    const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
    assert.ok(Math.max(meta.width ?? 0, meta.height ?? 0) <= 768, "capped at 768 px");
    assert.equal(fetched.length, before + 1);
    assert.match(fetched[fetched.length - 1], /c_limit,w_768,h_768/, "made from a capped derivative, never the original");
  });

  test("watermark by role: a link opened after the file became watermark-only for the person is refused, never clean", async () => {
    const link = String((await call(viewer, "get_asset", { asset_id: ids.later })).data.preview_url);
    assert.match(link, LINK);
    await admin.query(`update asset_library.assets set status = 'restricted', restriction_reason = 'manual' where id = $1`, [ids.later]);
    const before = fetched.length;
    await assertUnavailable(await open(link), 403, "viewer, now restricted");
    assert.equal(fetched.length, before, "nothing was fetched for it");
    // The same rule for links made any other way, and for every watermark-only file.
    for (const key of ["restricted", "expired", "pending", "releaseEnded"] as const) {
      await assertUnavailable(await open(forge(viewer, ids[key])), 403, `viewer → ${key}`);
    }
    // Approvers see restricted files clean in ALMDAM, so their link still works.
    const ok = await open(forge(approver, ids.later));
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "image/jpeg");
    await ok.arrayBuffer();
  });

  test("an open privacy flag stops the picture, like view_asset", async () => {
    await assertUnavailable(await open(forge(approver, ids.phi)), 403, "privacy flag");
  });

  test("links expire", async () => {
    await assertUnavailable(await open(forge(viewer, ids.approved, Math.floor(Date.now() / 1000) - 1)), 410, "expired link");
    const tampered = forge(viewer, ids.approved).replace(/.$/, (c) => (c === "A" ? "B" : "A"));
    await assertUnavailable(await open(tampered), 410, "tampered link");
  });

  test("with AI apps off the link stops working (503, Retry-After), and works again once they are back on", async () => {
    const link = forge(viewer, ids.approved);
    await setSetting(admin, "ai_connector_enabled", false);
    try {
      const res = await open(link);
      await assertUnavailable(res, 503, "AI apps off");
      assert.equal(res.headers.get("retry-after"), "300");
    } finally {
      await setSetting(admin, "ai_connector_enabled", true);
    }
    const back = await open(link);
    assert.equal(back.status, 200);
    await back.arrayBuffer();
  });

  test("turning off “Show me this image” turns preview links off too, made before or after", async () => {
    const link = String((await call(viewer, "get_asset", { asset_id: ids.approved })).data.preview_url);
    assert.match(link, LINK);
    await admin.query(
      `insert into asset_library.ai_connection_tool_switches (connection_id, tool, enabled, locked, updated_by_email) values ($1, 'view_asset', false, false, 'test@autumnhc.net')`,
      [viewer.connectionId],
    );
    try {
      assert.equal((await call(viewer, "get_asset", { asset_id: ids.approved })).data.preview_url, null, "no new links");
      await assertUnavailable(await open(link), 403, "a link made earlier stops");
    } finally {
      await admin.query(`delete from asset_library.ai_connection_tool_switches where connection_id = $1`, [viewer.connectionId]);
    }
  });

  test("each fetch counts toward the 500 pictures and download links a day", async () => {
    const counter = await person("counter", "viewer");
    const link = forge(counter, ids.approved);
    const ok = await open(link);
    assert.equal(ok.status, 200);
    await ok.arrayBuffer();
    const { rows } = await admin.query<{ count: number }>(
      `select count from asset_library.ai_rate_windows where connection_id = $1 and bucket = 'download_link'`,
      [counter.connectionId],
    );
    assert.equal(rows[0]?.count, 1);
    await admin.query(`update asset_library.ai_rate_windows set count = 500 where connection_id = $1 and bucket = 'download_link'`, [counter.connectionId]);
    const capped = await open(link);
    await assertUnavailable(capped, 429, "over the daily cap");
    assert.ok(Number(capped.headers.get("retry-after")) > 0);
  });

  test("a disconnected connection or a person demoted to guest gets nothing", async () => {
    const demoted = await person("demoted", "viewer");
    const link = forge(demoted, ids.approved);
    await admin.query(`update asset_library.app_users set role = 'guest' where id = $1`, [demoted.id]);
    await assertUnavailable(await open(link), 403, "guest now");
    await admin.query(`update asset_library.app_users set role = 'viewer' where id = $1`, [demoted.id]);
    const ok = await open(link);
    assert.equal(ok.status, 200, "allowed again");
    await ok.arrayBuffer();
    await admin.query(`update asset_library.ai_connections set revoked_at = now() where id = $1`, [demoted.connectionId]);
    await assertUnavailable(await open(link), 403, "disconnected");
  });
});
