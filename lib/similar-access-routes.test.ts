/**
 * "More like this" and the AI app's find_similar, called directly (no browser): the in-app route
 * (GET /api/assets/[id]/similar) and the AI app endpoint (POST /api/mcp) with real sessions and
 * tokens, real permission checks, and real SQL on a database built from every migration
 * (lib/test-support/pg-harness.ts). Faked: sign-in plumbing and Next's request helpers
 * (lib/test-support/route-harness.ts).
 *
 * What these prove, for every role, with and without access grants:
 *   - Similar files are listed only when the person could open the starting file on the file
 *     page: pending and rejected (deleted ones included) need the Review queue (Approvers and
 *     Admins by default, or a grant; never after it is taken away), archived needs Approver
 *     (including a file archived by its own expiry at read time). Approved and restricted files
 *     (manual, ended photo release, expired) open for everyone who can browse, as on the file page.
 *   - A refusal is the same answer as an unknown id (404 "Not found" on the route, one refusal
 *     sentence on the AI tool), so it does not say whether the file exists, and it carries no
 *     similar file.
 *   - People who may open the file still get results.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, params, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedTags, seedUser, setSetting, type SeedUser } from "./test-support/seed";
import type { AppRole } from "./auth-rules";
import type { Capability } from "./access-grant-rules";

const skip = dbSkipReason();

type Handler = (request: Request, context?: unknown) => Promise<Response>;
type Effect = "add" | "remove";
type Person = SeedUser & { label: string; grants: Partial<Record<Capability, Effect>>; token: string };
type FileKey =
  | "approved"
  | "restricted"
  | "releaseEnded"
  | "expired"
  | "expiredArchived"
  | "pending"
  | "rejected"
  | "purged"
  | "archived"
  | "missing";

const RANK: Record<AppRole, number> = { guest: 0, viewer: 1, contributor: 2, approver: 3, admin: 4 };

/** The file page's open rule, written independently of lib/mcp-vision-rules.ts. */
function hasReviewQueue(p: Person): boolean {
  if (p.role === "guest") return false;
  // Decisions of Oct 25, 2026 (item 9): a stored Review queue addition below Approver no longer counts.
  return RANK[p.role] >= RANK.approver && p.grants.review_queue !== "remove";
}
function canOpen(file: FileKey, p: Person): boolean {
  switch (file) {
    case "approved":
    case "restricted":
    case "releaseEnded":
    case "expired":
      return true;
    case "pending":
    case "rejected":
    case "purged":
      return hasReviewQueue(p);
    case "archived":
    case "expiredArchived":
      return RANK[p.role] >= RANK.approver;
    case "missing":
      return false;
  }
}

describe("find similar checks access to the starting file", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let mcp: { POST: Handler };
  let similarRoute: { GET: Handler };
  let refusalWords: string;
  let createPersonalKey: (input: { userId: string; name: string; levels: string[]; expiresAt: Date | null }) => Promise<{ token: string }>;
  const ids = {} as Record<FileKey, string>;
  const neighbors: string[] = [];
  const people: Person[] = [];
  // Every file has an uploader, as staff uploads do (the candidate SQL compares uploaded_by).
  const by = { uploadedBy: "seed@autumnhc.net" };

  async function person(label: string, role: AppRole, grants: Partial<Record<Capability, Effect>> = {}): Promise<Person> {
    const user = await seedUser(admin, `${label.replace(/[^a-z0-9]+/gi, ".")}.${randomUUID().slice(0, 6)}@autumnhc.net`, role);
    for (const [capability, effect] of Object.entries(grants)) {
      await admin.query(
        `insert into asset_library.user_access_grants (user_id, capability, effect, updated_by_email) values ($1, $2, $3, 'seed@test')`,
        [user.id, capability, effect],
      );
    }
    let token = "";
    if (role !== "guest") {
      await admin.query(`insert into asset_library.ai_user_overrides (user_id, max_level) values ($1, 'admin')`, [user.id]);
      token = (await createPersonalKey({ userId: user.id, name: `similar ${label}`, levels: ["read", "contribute", "review", "admin"], expiresAt: null })).token;
    }
    return { ...user, label, grants, token };
  }

  async function viaRoute(p: Person, assetId: string): Promise<{ status: number; raw: string }> {
    harness.signInAs({ id: p.id, email: p.email });
    const res = await similarRoute.GET(jsonRequest(`/api/assets/${assetId}/similar`, "GET"), params({ id: assetId }));
    const raw = await res.text();
    harness.dropAfter();
    return { status: res.status, raw };
  }

  async function viaTool(p: Person, assetId: string): Promise<{ status: number; raw: string; refused: boolean; text: string }> {
    const res = await mcp.POST(
      jsonRequest(
        "/api/mcp",
        "POST",
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "find_similar", arguments: { asset_id: assetId } } },
        { authorization: `Bearer ${p.token}`, accept: "application/json, text/event-stream" },
      ),
    );
    const raw = await res.text();
    harness.dropAfter();
    const parsed = (res.status === 200 ? JSON.parse(raw) : {}) as {
      result?: { isError?: boolean; content?: { type: string; text?: string }[] };
      error?: unknown;
    };
    return {
      status: res.status,
      raw,
      refused: res.status !== 200 || Boolean(parsed.error) || parsed.result?.isError === true,
      text: (parsed.result?.content ?? []).map((item) => item.text ?? "").join("\n"),
    };
  }

  /** Every neighbour is listed, and nothing but files that are approved and unrestricted right now. */
  async function assertResults(found: string[], self: string, label: string): Promise<void> {
    for (const id of neighbors) assert.ok(found.includes(id), `${label}: lists neighbour ${id}`);
    const { rows } = await admin.query<{ id: string }>(
      `select id::text as id from asset_library.assets
        where status = 'approved' and restriction_reason is null and expired_at is null and (expires_at is null or expires_at > now())`,
    );
    const approved = new Set(rows.map((row) => row.id));
    for (const id of found) assert.ok(approved.has(id) && id !== self, `${label}: ${id} is another approved file`);
  }

  function mentionsNeighbor(raw: string): boolean {
    return neighbors.some((id) => raw.includes(id));
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_similar_access");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    harness = installRouteHarness(db.appUrl);
    ({ createPersonalKey } = load<{ createPersonalKey: typeof createPersonalKey }>("lib/ai-connections.ts"));
    ({ SIMILAR_NOT_FOUND: refusalWords } = load<{ SIMILAR_NOT_FOUND: string }>("lib/mcp-tools.ts"));
    mcp = load<{ POST: Handler }>("app/api/mcp/route.ts");
    similarRoute = load<{ GET: Handler }>("app/api/assets/[id]/similar/route.ts");
    await setSetting(admin, "ai_connector_enabled", true);

    // Approved files that share a tag with every starting file, so an allowed call always finds some.
    for (let i = 0; i < 3; i += 1) {
      const id = await seedAsset(admin, { ...by, filename: `greenhouse-${i}.jpg` });
      await seedTags(admin, id, ["greenhouse"]);
      neighbors.push(id);
    }

    ids.approved = await seedAsset(admin, { ...by, filename: "approved.jpg" });
    ids.restricted = await seedAsset(admin, { ...by, filename: "restricted.jpg", status: "restricted" });
    await admin.query(`update asset_library.assets set restriction_reason = 'manual' where id = $1`, [ids.restricted]);

    // Approved, but its photo release was withdrawn: the read-time check restricts it on the call.
    ids.releaseEnded = await seedAsset(admin, { ...by, filename: "release-ended.jpg" });
    const release = await admin.query<{ id: string }>(
      `insert into asset_library.photo_releases (signed_on, scopes, created_by, revoked_at, revoked_by, revoke_reason)
       values (current_date - 30, array['social'], 'seed@test', now(), 'seed@test', 'withdrawn') returning id::text as id`,
    );
    await admin.query(`insert into asset_library.asset_releases (asset_id, release_id, linked_by) values ($1, $2, 'seed@test')`, [
      ids.releaseEnded,
      release.rows[0].id,
    ]);

    ids.expired = await seedAsset(admin, { ...by, filename: "expired.jpg", status: "restricted" });
    await admin.query(
      `update asset_library.assets
          set restriction_reason = 'asset_expired', expires_at = now() - interval '2 days', expired_at = now() - interval '1 day'
        where id = $1`,
      [ids.expired],
    );
    // Approved, with an expiry date that passed and the "archive" action: the read-time check archives it.
    ids.expiredArchived = await seedAsset(admin, { ...by, filename: "expired-archive.jpg" });
    await admin.query(`update asset_library.assets set expires_at = now() - interval '1 hour', expiry_action = 'archive' where id = $1`, [
      ids.expiredArchived,
    ]);

    ids.pending = await seedAsset(admin, { ...by, filename: "pending.jpg", status: "pending" });
    ids.rejected = await seedAsset(admin, { ...by, filename: "rejected.jpg", status: "rejected" });
    ids.purged = await seedAsset(admin, { ...by, filename: "purged.jpg", status: "rejected" });
    await admin.query(`update asset_library.assets set rejected_at = now() - interval '40 days', purged_at = now() where id = $1`, [ids.purged]);
    ids.archived = await seedAsset(admin, { ...by, filename: "archived.jpg", status: "archived" });
    for (const key of Object.keys(ids) as FileKey[]) await seedTags(admin, ids[key], ["greenhouse"]);
    ids.missing = randomUUID();

    const plan: [string, AppRole, Partial<Record<Capability, Effect>>][] = [
      ["guest", "guest", {}],
      ["viewer", "viewer", {}],
      ["contributor", "contributor", {}],
      ["approver", "approver", {}],
      ["admin", "admin", {}],
      ["viewer + old Review queue grant", "viewer", { review_queue: "add" }],
      ["contributor + old Review queue grant", "contributor", { review_queue: "add" }],
      ["contributor + Approve uploads", "contributor", { approve_uploads: "add" }],
      ["approver - Review queue", "approver", { review_queue: "remove" }],
      ["admin - Review queue", "admin", { review_queue: "remove" }],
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

  test("More like this (GET /api/assets/[id]/similar): results only for files the person could open", async () => {
    const unknown = await viaRoute(people.find((p) => p.label === "admin")!, ids.missing);
    assert.equal(unknown.status, 404);
    for (const p of people) {
      for (const key of Object.keys(ids) as FileKey[]) {
        const label = `${p.label} → ${key}`;
        const out = await viaRoute(p, ids[key]);
        if (canOpen(key, p)) {
          assert.equal(out.status, 200, `${label}: ${out.raw.slice(0, 200)}`);
          const found = (JSON.parse(out.raw) as { assets: { id: string }[] }).assets.map((asset) => asset.id);
          await assertResults(found, ids[key], label);
        } else {
          // Exactly the unknown-id answer: nothing says the file exists, and nothing similar is listed.
          assert.deepEqual(out, unknown, `${label}: refused like an unknown id`);
          assert.equal(mentionsNeighbor(out.raw), false, label);
        }
      }
    }
  });

  test("find_similar (POST /api/mcp): results only for files the person could open", async () => {
    const unknown = await viaTool(people.find((p) => p.label === "admin")!, ids.missing);
    assert.equal(unknown.refused, true);
    assert.equal(unknown.text, refusalWords);
    for (const p of people) {
      if (p.role === "guest") continue; // guests never hold an AI app connection
      for (const key of Object.keys(ids) as FileKey[]) {
        const label = `${p.label} → ${key}`;
        const out = await viaTool(p, ids[key]);
        assert.equal(out.status, 200, label);
        if (canOpen(key, p)) {
          assert.equal(out.refused, false, `${label}: ${out.text.slice(0, 200)}`);
          const found = (JSON.parse(out.text) as { results: { id: string }[] }).results.map((item) => item.id);
          await assertResults(found, ids[key], label);
        } else {
          assert.equal(out.refused, true, label);
          assert.equal(out.text, refusalWords, `${label}: the same words as an unknown id`);
          assert.equal(mentionsNeighbor(out.raw), false, `${label}: nothing similar in a refusal`);
        }
      }
    }
  });

  test("the read-time checks run before the access check", async () => {
    const viewer = people.find((p) => p.label === "viewer")!;
    // Release ended: restricted at read time, still opens for a Viewer. Expired with "archive": archived first, so refused.
    assert.equal((await viaRoute(viewer, ids.releaseEnded)).status, 200);
    assert.equal((await viaRoute(viewer, ids.expiredArchived)).status, 404);
    const { rows } = await admin.query<{ id: string; status: string; restriction_reason: string | null }>(
      `select id::text as id, status::text as status, restriction_reason from asset_library.assets where id = any($1::uuid[])`,
      [[ids.releaseEnded, ids.expiredArchived]],
    );
    const byId = new Map(rows.map((row) => [row.id, row]));
    assert.equal(byId.get(ids.releaseEnded)?.status, "restricted");
    assert.equal(byId.get(ids.releaseEnded)?.restriction_reason, "release_revoked");
    assert.equal(byId.get(ids.expiredArchived)?.status, "archived");
  });
});
