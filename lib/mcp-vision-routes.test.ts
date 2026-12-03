/**
 * MCP vision (phase 5, V1/V2), called directly: the AI app endpoint (POST /api/mcp) with real
 * tokens, real permission checks, and real SQL on a database built from every migration
 * (lib/test-support/pg-harness.ts). Faked: sign-in plumbing and Next's request helpers
 * (lib/test-support/route-harness.ts), and the one server read of a picture (lib/media-fetch.ts),
 * which here answers every request with a picture far bigger than the cap, so the test also proves
 * the server shrinks whatever comes back.
 *
 * What these prove, for every role, with and without access grants:
 *   V1  view_asset answers with one small JPEG (at most 768 px on the longest side and 200 KB, no
 *       EXIF), the file's tags and AI tags, and the AI description only for people who have "See
 *       AI descriptions" (Admins by default, or a grant; never after it is taken away).
 *   V2  It answers only for files the person could open and would see clean in ALMDAM: pending and
 *       rejected need the Review queue, archived needs Approver, restricted (including a release
 *       that ended at read time) and expired need Approver or the Review queue; deleted files and
 *       open privacy flags are refused for everyone. A refused call fetches nothing. No answer
 *       carries a Cloudinary, engine, or original link; every picture fetched is a capped
 *       derivative (c_limit,w_768,h_768), never the stored file. Guests cannot call it at all, and
 *       an admin's tool switch turns it off for a role.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import sharp from "sharp";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, type RouteHarness } from "./test-support/route-harness";
import { seedAiTag, seedAnalysis, seedAsset, seedTags, seedUser, setSetting, type SeedUser } from "./test-support/seed";
import type { AppRole } from "./auth-rules";
import type { Capability } from "./access-grant-rules";

const skip = dbSkipReason();

const MARK = "VISION-DESC-5d1e a resident waters tomatoes in the raised garden beds";
const MARK_ID = "VISION-DESC-5d1e";
const MAX_EDGE = 768;
const MAX_BYTES = 200 * 1024;

type Handler = (request: Request) => Promise<Response>;
type Effect = "add" | "remove";
type Person = SeedUser & { label: string; grants: Partial<Record<Capability, Effect>>; token: string; connectionId: string };
type FileKey =
  | "approved"
  | "video"
  | "pdf"
  | "document"
  | "restricted"
  | "releaseEnded"
  | "expired"
  | "pending"
  | "rejected"
  | "archived"
  | "purged"
  | "phi";

const RANK: Record<AppRole, number> = { guest: 0, viewer: 1, contributor: 2, approver: 3, admin: 4 };

/** The rules as the phase sets them out, written independently of lib/mcp-vision-rules.ts. */
function hasReviewQueue(p: Person): boolean {
  // Decisions of Oct 25, 2026 (item 9): a stored Review queue addition below Approver no longer counts.
  return RANK[p.role] >= RANK.approver && p.grants.review_queue !== "remove";
}
/** Approvers and Admins by default since Oct 27, 2026 (item 3); a grant adds or removes it. */
function seesDescription(p: Person): boolean {
  if (p.grants.ai_description === "add") return true;
  return (p.role === "admin" || p.role === "approver") && p.grants.ai_description !== "remove";
}
function expectedAllowed(file: FileKey, p: Person): boolean {
  switch (file) {
    case "approved":
    case "video":
    case "pdf":
    case "document":
      return true;
    case "restricted":
    case "releaseEnded":
    case "expired":
      // The file page shows these clean to Approvers and Admins, and to anyone given the Review queue.
      return RANK[p.role] >= RANK.approver || hasReviewQueue(p);
    case "pending":
    case "rejected":
      return hasReviewQueue(p);
    case "archived":
      return RANK[p.role] >= RANK.approver;
    case "purged":
    case "phi":
      return false;
  }
}
const HAS_PICTURE: Record<FileKey, boolean> = {
  approved: true,
  video: true,
  pdf: true,
  document: false,
  restricted: true,
  releaseEnded: true,
  expired: true,
  pending: true,
  rejected: true,
  archived: true,
  purged: false,
  phi: true,
};

type McpAnswer = {
  status: number;
  raw: string;
  refused: boolean;
  images: { data: string; mimeType: string }[];
  text: string;
};

describe("MCP vision phase 5: view_asset called directly", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let mcp: { POST: Handler };
  let createPersonalKey: (input: { userId: string; name: string; levels: string[]; expiresAt: Date | null }) => Promise<{ token: string; id?: string }>;
  const ids = {} as Record<FileKey, string>;
  const people: Person[] = [];
  const fetched: { url: string; assetId: string | null }[] = [];

  async function person(label: string, role: AppRole, grants: Partial<Record<Capability, Effect>> = {}): Promise<Person> {
    const user = await seedUser(admin, `${label.replace(/[^a-z0-9]+/gi, ".")}.${randomUUID().slice(0, 6)}@autumnhc.net`, role);
    for (const [capability, effect] of Object.entries(grants)) {
      await admin.query(
        `insert into asset_library.user_access_grants (user_id, capability, effect, updated_by_email) values ($1, $2, $3, 'seed@test')`,
        [user.id, capability, effect],
      );
    }
    await admin.query(`insert into asset_library.ai_user_overrides (user_id, max_level) values ($1, 'admin')`, [user.id]);
    const { token } = await createPersonalKey({ userId: user.id, name: `vision ${label}`, levels: ["read", "contribute", "review", "admin"], expiresAt: null });
    const { rows } = await admin.query<{ id: string }>(
      `select id::text as id from asset_library.ai_connections where user_id = $1 order by created_at desc limit 1`,
      [user.id],
    );
    return { ...user, label, grants, token, connectionId: rows[0].id };
  }

  async function rpc(p: Person, method: string, params: Record<string, unknown>): Promise<{ status: number; raw: string }> {
    const res = await mcp.POST(
      jsonRequest("/api/mcp", "POST", { jsonrpc: "2.0", id: 1, method, params }, {
        authorization: `Bearer ${p.token}`,
        accept: "application/json, text/event-stream",
      }),
    );
    const raw = await res.text();
    harness.dropAfter();
    return { status: res.status, raw };
  }

  async function view(p: Person, assetId: string): Promise<McpAnswer> {
    const { status, raw } = await rpc(p, "tools/call", { name: "view_asset", arguments: { asset_id: assetId } });
    const parsed = (status === 200 ? JSON.parse(raw) : {}) as {
      result?: { isError?: boolean; content?: { type: string; text?: string; data?: string; mimeType?: string }[] };
      error?: unknown;
    };
    const content = parsed.result?.content ?? [];
    return {
      status,
      raw,
      refused: status !== 200 || Boolean(parsed.error) || parsed.result?.isError === true,
      images: content.filter((item) => item.type === "image").map((item) => ({ data: item.data ?? "", mimeType: item.mimeType ?? "" })),
      text: content
        .filter((item) => item.type === "text")
        .map((item) => item.text ?? "")
        .join("\n"),
    };
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_mcp_vision");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    harness = installRouteHarness(db.appUrl);

    // The one server read of a picture. Whatever ALMDAM asks for, this answers with a picture far
    // over the cap (with camera and GPS data), so the size cap is the server's own doing.
    const big = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: "#7a9a5c" } })
      .jpeg({ quality: 95 })
      .withMetadata({ exif: { IFD0: { Make: "VisionTestCam" }, IFD3: { GPSLatitudeRef: "N" } } })
      .toBuffer();
    const page = await sharp({ create: { width: 1275, height: 1650, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
      .composite([{ input: { create: { width: 900, height: 300, channels: 4, background: "#751c1b" } }, left: 180, top: 200 }])
      .png()
      .toBuffer();
    fakeModule("lib/media-fetch.ts", {
      fetchMedia: async (_media: unknown, url: string, ref: { assetId: string | null }) => {
        fetched.push({ url, assetId: ref.assetId });
        const body = url.includes("pg_1") ? page : big;
        return new Response(new Uint8Array(body), { status: 200, headers: { "content-type": url.includes("pg_1") ? "image/png" : "image/jpeg" } });
      },
    });

    ({ createPersonalKey } = load<{ createPersonalKey: typeof createPersonalKey }>("lib/ai-connections.ts"));
    mcp = load<{ POST: Handler }>("app/api/mcp/route.ts");
    await setSetting(admin, "ai_connector_enabled", true);

    // Files, one per rule.
    ids.approved = await seedAsset(admin, { filename: "garden-beds.jpg" });
    await seedTags(admin, ids.approved, ["garden", "summer"]);
    await seedAiTag(admin, ids.approved, "tomato");
    await seedAnalysis(admin, { assetId: ids.approved, description: MARK, keywords: ["garden"] });

    ids.video = await seedAsset(admin, { filename: "walk.mp4", mimeType: "video/mp4" });
    await admin.query(
      `update asset_library.assets set cloudinary_url = replace(replace(cloudinary_url, '/image/upload/', '/video/upload/'), '.jpg', '.mp4') where id = $1`,
      [ids.video],
    );
    ids.pdf = await seedAsset(admin, { filename: "flyer.pdf", mimeType: "application/pdf" });
    await admin.query(`update asset_library.assets set cloudinary_url = replace(cloudinary_url, '.jpg', '.pdf') where id = $1`, [ids.pdf]);
    ids.document = await seedAsset(admin, {
      filename: "notes.docx",
      mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    });

    ids.restricted = await seedAsset(admin, { filename: "restricted.jpg", status: "restricted" });
    await admin.query(`update asset_library.assets set restriction_reason = 'manual' where id = $1`, [ids.restricted]);

    // Approved, but its photo release was withdrawn: the read-time check restricts it on the call.
    ids.releaseEnded = await seedAsset(admin, { filename: "release-ended.jpg" });
    const release = await admin.query<{ id: string }>(
      `insert into asset_library.photo_releases (signed_on, scopes, created_by, revoked_at, revoked_by, revoke_reason)
       values (current_date - 30, array['social'], 'seed@test', now(), 'seed@test', 'withdrawn') returning id::text as id`,
    );
    await admin.query(`insert into asset_library.asset_releases (asset_id, release_id, linked_by) values ($1, $2, 'seed@test')`, [
      ids.releaseEnded,
      release.rows[0].id,
    ]);

    ids.expired = await seedAsset(admin, { filename: "expired.jpg", status: "restricted" });
    await admin.query(
      `update asset_library.assets
          set restriction_reason = 'asset_expired', expires_at = now() - interval '2 days', expired_at = now() - interval '1 day'
        where id = $1`,
      [ids.expired],
    );
    ids.pending = await seedAsset(admin, { filename: "pending.jpg", status: "pending" });
    ids.rejected = await seedAsset(admin, { filename: "rejected.jpg", status: "rejected" });
    ids.archived = await seedAsset(admin, { filename: "archived.jpg", status: "archived" });
    ids.purged = await seedAsset(admin, { filename: "purged.jpg", status: "rejected" });
    await admin.query(`update asset_library.assets set rejected_at = now() - interval '40 days', purged_at = now() where id = $1`, [ids.purged]);

    // Approved, with an open privacy flag (possible PHI nobody has checked).
    ids.phi = await seedAsset(admin, { filename: "chart-visible.jpg" });
    await admin.query(
      `insert into asset_library.asset_ai_analysis (asset_id, status, model, description, keywords, visible_text, phi_flags, phi_reasons, phi_severity, source_fingerprint, analyzed_at)
       values ($1, 'done', 'test', 'a hallway', '{}', '', array['medical_info'], array['Chart visible on a cart (left)'], 'review', 'fp-1', now())`,
      [ids.phi],
    );

    const plan: [string, AppRole, Partial<Record<Capability, Effect>>][] = [
      ["viewer", "viewer", {}],
      ["contributor", "contributor", {}],
      ["approver", "approver", {}],
      ["admin", "admin", {}],
      ["viewer + old Review queue grant", "viewer", { review_queue: "add" }],
      ["viewer + See AI descriptions", "viewer", { ai_description: "add" }],
      ["contributor + See AI descriptions", "contributor", { ai_description: "add" }],
      ["contributor + old Review queue grant", "contributor", { review_queue: "add" }],
      ["approver - Review queue", "approver", { review_queue: "remove" }],
      ["approver + See AI descriptions", "approver", { ai_description: "add" }],
      ["admin - See AI descriptions", "admin", { ai_description: "remove" }],
    ];
    for (const [label, role, grants] of plan) people.push(await person(label, role, grants));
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

  test("every staff role's AI app lists the tool", async () => {
    for (const p of people) {
      const { status, raw } = await rpc(p, "tools/list", {});
      assert.equal(status, 200, p.label);
      const names = ((JSON.parse(raw) as { result: { tools: { name: string }[] } }).result.tools ?? []).map((tool) => tool.name);
      assert.ok(names.includes("view_asset"), `${p.label} lists view_asset`);
    }
  });

  test("each person gets exactly the files they could see clean in ALMDAM, as a small JPEG, never the original", async () => {
    for (const p of people) {
      for (const key of Object.keys(ids) as FileKey[]) {
        const before = fetched.length;
        const out = await view(p, ids[key]);
        const label = `${p.label} → ${key}`;
        const want = expectedAllowed(key, p);
        assert.equal(out.status, 200, label);
        assert.equal(out.refused, !want, `${label}: expected ${want ? "a picture" : "a refusal"}: ${out.text.slice(0, 200)}`);

        // No answer ever carries a link to a picture, an engine token, or the stored file.
        assert.doesNotMatch(out.raw, /res\.cloudinary\.com|\/api\/media\/|cloudinary_url|cloudinary_public_id|r2_key|originals\//, label);
        for (const link of out.raw.match(/https?:\/\/[^\s"\\]+/g) ?? []) {
          assert.match(link, /^http:\/\/localhost:3000\/assets\/[0-9a-f-]{36}$/, `${label}: only the file page link (${link})`);
        }

        if (!want) {
          assert.equal(out.images.length, 0, `${label}: no picture on a refusal`);
          assert.equal(fetched.length, before, `${label}: nothing fetched for a refused file`);
          assert.ok(!out.raw.includes(MARK_ID), `${label}: no description on a refusal`);
          continue;
        }

        const data = JSON.parse(out.text) as {
          id: string;
          tags: string[];
          ai_tags: string[];
          ai_description?: string;
          picture: { format?: string; width?: number; height?: number; bytes?: number; none?: string };
          page_url: string;
        };
        assert.equal(data.id, ids[key], label);
        assert.equal(data.page_url, `http://localhost:3000/assets/${ids[key]}`, label);

        if (!HAS_PICTURE[key]) {
          assert.equal(out.images.length, 0, `${label}: no picture for a file without one`);
          assert.ok(data.picture.none, label);
          assert.equal(fetched.length, before, `${label}: nothing fetched`);
          continue;
        }

        assert.equal(out.images.length, 1, `${label}: one picture`);
        assert.equal(out.images[0].mimeType, "image/jpeg", label);
        const bytes = Buffer.from(out.images[0].data, "base64");
        const meta = await sharp(bytes).metadata();
        assert.equal(meta.format, "jpeg", label);
        assert.ok(Math.max(meta.width ?? 0, meta.height ?? 0) <= MAX_EDGE, `${label}: ${meta.width}×${meta.height}`);
        assert.ok(bytes.length <= MAX_BYTES, `${label}: ${bytes.length} bytes`);
        assert.equal(meta.exif, undefined, `${label}: no EXIF`);
        assert.ok(!bytes.includes(Buffer.from("VisionTestCam")), `${label}: no camera data`);
        assert.deepEqual([data.picture.format, data.picture.width, data.picture.height, data.picture.bytes], ["image/jpeg", meta.width, meta.height, bytes.length], label);

        // What was fetched for it: one capped derivative of this file, never the stored file.
        const reads = fetched.slice(before);
        assert.equal(reads.length, 1, `${label}: one read`);
        assert.equal(reads[0].assetId, ids[key], label);
        assert.match(reads[0].url, /\/upload\/(pg_1,)?c_limit,w_768,h_768,f_(jpg|png)/, `${label}: ${reads[0].url}`);

        if (key === "approved") {
          assert.deepEqual(data.tags.sort(), ["garden", "summer"], label);
          assert.deepEqual(data.ai_tags, ["tomato"], label);
          assert.equal(data.ai_description === MARK, seesDescription(p), `${label}: description only with See AI descriptions`);
          assert.equal(out.raw.includes(MARK_ID), seesDescription(p), `${label}: nowhere else in the answer either`);
        } else {
          assert.ok(!out.raw.includes(MARK_ID), label);
        }
      }
    }
  });

  test("refusals say why, in plain words", async () => {
    const viewer = people.find((p) => p.label === "viewer")!;
    const adminPerson = people.find((p) => p.label === "admin")!;
    assert.match((await view(viewer, ids.restricted)).text, /only see this file with a watermark/);
    assert.match((await view(viewer, ids.pending)).text, /do not have access/);
    assert.match((await view(adminPerson, ids.phi)).text, /open privacy flag/);
    assert.match((await view(adminPerson, ids.purged)).text, /stored copies were deleted/);
    assert.match((await view(adminPerson, randomUUID())).text, /No file has that id/);
    const { rows } = await admin.query<{ status: string; restriction_reason: string }>(
      `select status::text as status, restriction_reason from asset_library.assets where id = $1`,
      [ids.releaseEnded],
    );
    assert.deepEqual(rows[0], { status: "restricted", restriction_reason: "release_revoked" }, "the withdrawn release restricted it at read time");
  });

  test("guests cannot call it: a person demoted to Guest is cut off", async () => {
    const demoted = await person("soon guest", "viewer");
    assert.equal((await view(demoted, ids.approved)).refused, false);
    await admin.query(`update asset_library.app_users set role = 'guest' where id = $1`, [demoted.id]);
    const out = await view(demoted, ids.approved);
    assert.ok(out.status === 401 || out.status === 403, `status ${out.status}`);
    assert.equal(out.images.length, 0);
  });

  test("an admin can turn the tool off for a role, and the call is refused", async () => {
    const viewer = people.find((p) => p.label === "viewer")!;
    await admin.query(
      `insert into asset_library.ai_role_tool_switches (role, tool, enabled, updated_by_email) values ('viewer', 'view_asset', false, 'seed@test')`,
    );
    const before = fetched.length;
    const out = await view(viewer, ids.approved);
    assert.equal(out.refused, true);
    assert.equal(out.images.length, 0);
    assert.equal(fetched.length, before, "nothing fetched");
    await admin.query(`update asset_library.ai_role_tool_switches set enabled = true where role = 'viewer' and tool = 'view_asset'`);
    assert.equal((await view(viewer, ids.approved)).refused, false);
  });

  test("each picture is recorded in Activity (file id, no picture) and counts toward the daily link limit", async () => {
    const p = people.find((person) => person.label === "contributor")!;
    const res = await mcp.POST(
      jsonRequest("/api/mcp", "POST", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "view_asset", arguments: { asset_id: ids.approved } } }, {
        authorization: `Bearer ${p.token}`,
        accept: "application/json, text/event-stream",
      }),
    );
    assert.equal(res.status, 200);
    await res.text();
    await harness.flushAfter();
    const { rows } = await admin.query<{ asset_id: string; actor_kind: string; payload: string }>(
      `select asset_id::text as asset_id, actor_kind, (coalesce(before::text, '') || coalesce(after::text, '') || coalesce(summary, '')) as payload
         from asset_library.audit_log
        where action = 'ai.tool_call' and ai_connection_id = $1
        order by occurred_at desc limit 1`,
      [p.connectionId],
    );
    assert.equal(rows[0]?.asset_id, ids.approved);
    assert.equal(rows[0]?.actor_kind, "ai");
    assert.ok((rows[0]?.payload.length ?? 0) < 4000, "no picture bytes in the log");
    const windows = await admin.query<{ bucket: string }>(`select bucket from asset_library.ai_rate_windows where connection_id = $1`, [p.connectionId]);
    assert.ok(windows.rows.some((row) => row.bucket === "download_link"), "counted as a download link");
  });
});
