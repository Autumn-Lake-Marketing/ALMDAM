/**
 * Review's batch decisions in one request (Nov 9, 2026): POST /api/review/decisions.
 *
 * Approve all, Restrict all, and Reject all used to send one PATCH /api/review/<id> per file, one
 * after another, and the page ticked rows away one by one. Now the page sends the whole batch at once
 * and `decideReviewMany` (lib/review-decisions.ts) checks the same per-file gates for every file in a
 * few queries and saves the files that pass in one transaction. These tests call the real route on a
 * database built from every migration:
 *
 * - a batch of 50 that all pass: every file changes, one Activity row each, open review requests close;
 * - a batch with refusals (possible PHI not ticked, the privacy checklist, an expired file, an ended
 *   photo release, a bad Creator list, a label that cannot be saved): the others change, the refused
 *   files stay exactly as they were, and each says the same thing the one-file route says;
 * - Restrict all and Reject all (a reason is required);
 * - who may call it, the bulk switch, and the size cap.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable local Postgres (see lib/test-support/pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedUser, setSetting, type SeedUser } from "./test-support/seed";
import { REVIEW_DECISION_BATCH_MAX, reviewDecisionBody, reviewDecisionItem } from "./review-bulk-rules";

const skip = dbSkipReason();

type Handler = (request: Request, context?: unknown) => Promise<Response>;
type Failed = { id: string; error: string; status: number; blockers?: string[] };
type BatchAnswer = { ok: string[]; failed: Failed[]; error?: string };

describe("Review batch decisions: POST /api/review/decisions", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const routes = {} as Record<string, Record<string, Handler>>;
  const users = {} as Record<"admin" | "approver" | "noApprove" | "contributor", SeedUser>;
  let facilityId = "";

  async function decide(user: SeedUser, payload: Record<string, unknown>): Promise<{ status: number; json: BatchAnswer }> {
    harness.signInAs(user);
    setRequestPath("/api/review/decisions");
    const res = await routes.batch.POST(jsonRequest("/api/review/decisions", "POST", payload));
    const json = (await res.json().catch(() => ({}))) as BatchAnswer;
    await harness.flushAfter();
    return { status: res.status, json };
  }

  /** The one-file route, for comparing what it says about the same file. */
  async function decideOne(user: SeedUser, id: string, payload: Record<string, unknown>): Promise<{ status: number; json: { error?: string; blockers?: string[] } }> {
    harness.signInAs(user);
    setRequestPath(`/api/review/${id}`);
    const res = await routes.one.PATCH(jsonRequest(`/api/review/${id}`, "PATCH", payload), params({ id }));
    const json = (await res.json().catch(() => ({}))) as { error?: string; blockers?: string[] };
    await harness.flushAfter();
    return { status: res.status, json };
  }

  /** The body the Review page sends for one file (no labels unless given). */
  function item(id: string, action: "approve" | "restrict" | "reject", extra: { phiChecked?: boolean; tags?: string[]; facilityIds?: string[]; creators?: unknown[] } = {}) {
    const labels = extra.tags !== undefined || extra.facilityIds !== undefined;
    return reviewDecisionItem(
      id,
      reviewDecisionBody({
        action,
        canEditLabels: labels,
        facilityIds: extra.facilityIds ?? [],
        tags: extra.tags ?? [],
        creators: extra.creators ?? null,
        phiChecked: extra.phiChecked,
      }),
    );
  }

  async function pending(prefix: string): Promise<string> {
    return seedAsset(admin, { filename: `${prefix}-${randomUUID().slice(0, 6)}.jpg`, status: "pending", uploadedBy: "up@autumnhc.net" });
  }

  async function statusOf(ids: readonly string[]): Promise<Record<string, string>> {
    const rows = await adminQuery<{ id: string; status: string }>(
      db.adminUrl,
      `select id::text as id, status::text as status from asset_library.assets where id = any($1::uuid[])`,
      [ids],
    );
    return Object.fromEntries(rows.map((row) => [row.id, row.status]));
  }

  async function auditCount(action: string, ids: readonly string[]): Promise<number> {
    const [row] = await adminQuery<{ n: number }>(
      db.adminUrl,
      `select count(*)::int as n from asset_library.audit_log where action = $1 and asset_id = any($2::uuid[])`,
      [action, ids],
    );
    return row.n;
  }

  async function flagPhi(assetId: string): Promise<void> {
    await admin.query(
      `insert into asset_library.asset_ai_analysis (asset_id, status, model, description, keywords, visible_text, phi_flags, phi_reasons, phi_severity, source_fingerprint, analyzed_at)
       values ($1, 'done', 'anthropic/claude-haiku-5.5', 'A room sign.', '{}', 'Room 12', '{room_or_bed_number}', '{"A room number is visible"}', 'review', $2, now())`,
      [assetId, `fp-${assetId}`],
    );
  }

  /** "Contains identifiable people: No", which is all the checklist needs for a file without people. */
  async function answerNoPeople(assetId: string): Promise<void> {
    await admin.query(
      `insert into asset_library.review_privacy_checks (asset_id, version_id, item, checked, checked_by)
       select id, current_version_id, 'contains_people', false, 'seed@test' from asset_library.assets where id = $1`,
      [assetId],
    );
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_review_batch");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    users.admin = await seedUser(admin, "ada.admin@autumnlakemarketing.com", "admin");
    users.approver = await seedUser(admin, "april.approver@autumnlakemarketing.com", "approver");
    users.noApprove = await seedUser(admin, "nina.noapprove@autumnlakemarketing.com", "approver");
    users.contributor = await seedUser(admin, "cory.contributor@autumnlakemarketing.com", "contributor");
    await admin.query(
      `insert into asset_library.user_access_grants (user_id, capability, effect, updated_by_email) values ($1, 'approve_uploads', 'remove', 'seed@test')`,
      [users.noApprove.id],
    );
    // Most tests are about PHI and the other gates; the checklist test turns this back on.
    await setSetting(admin, "photo_releases_require_checklist_on_approve", false);
    const [facility] = await adminQuery<{ id: string }>(db.adminUrl, `select id::text as id from asset_library.facilities order by name limit 1`);
    facilityId = facility.id;

    harness = installRouteHarness(db.appUrl);
    routes.batch = load("app/api/review/decisions/route.ts");
    routes.one = load("app/api/review/[id]/route.ts");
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

  test("a batch of 50 approves in one request: every file, one Activity row each, review requests closed", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 50; i += 1) ids.push(await pending("fifty"));
    // A few rows carry their own labels, as the Review page sends them.
    const labelled = new Set(ids.slice(0, 5));
    await admin.query(
      `insert into asset_library.review_requests (asset_id, reviewer_user_id, reviewer_email, requested_by_email) values ($1, $2, $3, $4)`,
      [ids[7], users.contributor.id, users.contributor.email, users.approver.email],
    );

    const started = Date.now();
    const res = await decide(users.approver, {
      action: "approve",
      items: ids.map((id) => item(id, "approve", labelled.has(id) ? { tags: ["Spring fair", "Lobby"], facilityIds: [facilityId] } : {})),
    });
    const elapsed = Date.now() - started;
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.failed, []);
    assert.deepEqual(new Set(res.json.ok), new Set(ids));
    assert.ok(elapsed < 10_000, `50 files took ${elapsed} ms`);

    const statuses = await statusOf(ids);
    assert.ok(ids.every((id) => statuses[id] === "approved"));
    const [stamp] = await adminQuery<{ n: number; by: string }>(
      db.adminUrl,
      `select count(*)::int as n, min(approved_by) as by from asset_library.assets where id = any($1::uuid[]) and approved_at is not null`,
      [ids],
    );
    assert.equal(stamp.n, 50);
    assert.equal(stamp.by, users.approver.email);
    assert.equal(await auditCount("asset.approve", ids), 50);
    assert.equal(await auditCount("asset.metadata_edit", ids), 5, "only the rows whose labels changed log a metadata edit");

    const tags = await adminQuery<{ name: string }>(
      db.adminUrl,
      `select t.name from asset_library.asset_descriptive_tags adt join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
        where adt.asset_id = $1 order by t.name`,
      [ids[0]],
    );
    assert.deepEqual(tags.map((row) => row.name), ["Lobby", "Spring fair"]);
    const [request] = await adminQuery<{ status: string; outcome: string }>(
      db.adminUrl,
      `select status, outcome from asset_library.review_requests where asset_id = $1`,
      [ids[7]],
    );
    assert.deepEqual(request, { status: "done", outcome: "decided_elsewhere" });
  });

  test("refused files stay as they were and say what the one-file route says; the rest are approved", async () => {
    const passes = [await pending("ok"), await pending("ok")];
    const phiTicked = await pending("phi-ticked");
    const phiUnticked = await pending("phi-unticked");
    await flagPhi(phiTicked);
    await flagPhi(phiUnticked);

    const expired = await pending("expired");
    await admin.query(
      `update asset_library.assets set expires_at = now() - interval '2 days', expired_at = now() - interval '1 day', restriction_reason = 'asset_expired' where id = $1`,
      [expired],
    );

    const [release] = await adminQuery<{ id: string }>(
      db.adminUrl,
      `insert into asset_library.photo_releases (signed_on, scopes, created_by, revoked_at, revoked_by, revoke_reason)
       values (current_date - 30, '{internal}', 'seed@test', now(), 'seed@test', 'Withdrawn') returning id::text as id`,
    );
    const releaseEnded = await pending("release");
    await admin.query(`insert into asset_library.asset_releases (asset_id, release_id, linked_by) values ($1, $2, 'seed@test')`, [releaseEnded, release.id]);

    const badCreators = await pending("creators");
    const badLabel = await pending("label");
    const all = [...passes, phiTicked, phiUnticked, expired, releaseEnded, badCreators, badLabel];
    const before = await statusOf(all);

    const res = await decide(users.approver, {
      action: "approve",
      items: [
        item(passes[0], "approve"),
        item(phiTicked, "approve", { phiChecked: true }),
        item(phiUnticked, "approve", { phiChecked: false }),
        item(expired, "approve"),
        item(releaseEnded, "approve"),
        { ...item(badCreators, "approve"), creators: [] },
        // A facility that does not exist: the label save fails for this file only.
        item(badLabel, "approve", { facilityIds: [randomUUID()], tags: [] }),
        item(passes[1], "approve"),
      ],
    });
    assert.equal(res.status, 200);
    assert.deepEqual(new Set(res.json.ok), new Set([...passes, phiTicked]));
    const failed = new Map(res.json.failed.map((row) => [row.id, row]));
    assert.deepEqual([...failed.keys()], [phiUnticked, expired, releaseEnded, badCreators, badLabel], "refusals in the order sent");

    assert.equal(failed.get(phiUnticked)?.status, 409);
    assert.deepEqual(failed.get(phiUnticked)?.blockers, ["phi_flags_unreviewed"]);
    assert.equal(failed.get(expired)?.status, 403);
    assert.equal(failed.get(releaseEnded)?.status, 409);
    assert.match(failed.get(releaseEnded)?.error ?? "", /photo release has expired or was revoked/);
    assert.equal(failed.get(badCreators)?.status, 400);
    assert.equal(failed.get(badLabel)?.status, 500);
    assert.equal(failed.get(badLabel)?.error, "Could not save this file. Try again.");

    const after = await statusOf(all);
    for (const id of [...passes, phiTicked]) assert.equal(after[id], "approved");
    for (const id of [phiUnticked, expired, badCreators, badLabel]) assert.equal(after[id], before[id], "a refused file keeps its status");
    // The ended release restricts its file at once (the same as one file on its own).
    assert.equal(after[releaseEnded], "restricted");
    const [labelRow] = await adminQuery<{ n: number }>(
      db.adminUrl,
      `select count(*)::int as n from asset_library.asset_facilities where asset_id = $1`,
      [badLabel],
    );
    assert.equal(labelRow.n, 0, "the failed label save was rolled back");
    assert.equal(await auditCount("asset.approve", [phiUnticked, expired, releaseEnded, badCreators, badLabel]), 0);

    const reviews = await adminQuery<{ asset_id: string; outcome: string }>(
      db.adminUrl,
      `select asset_id::text as asset_id, outcome from asset_library.asset_phi_reviews where asset_id = any($1::uuid[])`,
      [[phiTicked, phiUnticked]],
    );
    assert.deepEqual(reviews, [{ asset_id: phiTicked, outcome: "checked_on_approve" }]);
    assert.equal(await auditCount("ai.phi_checked", [phiTicked]), 1);

    // The one-file route says the same about each file the gates refused.
    for (const [id, body] of [
      [phiUnticked, reviewDecisionBody({ action: "approve", canEditLabels: false, facilityIds: [], tags: [], phiChecked: false })],
      [expired, { action: "approve", phi_checked: false }],
      [releaseEnded, { action: "approve", phi_checked: false }],
      [badCreators, { action: "approve", phi_checked: false, creators: [] }],
    ] as const) {
      const one = await decideOne(users.approver, id, body);
      assert.equal(one.status, failed.get(id)?.status, `status for ${id}`);
      if (id !== releaseEnded) assert.equal(one.json.error, failed.get(id)?.error, `reason for ${id}`);
    }
  });

  test("the privacy checklist refuses unfinished files with the same reason, and an admin approves an expired file and clears its expiry", async () => {
    await setSetting(admin, "photo_releases_require_checklist_on_approve", true);
    try {
      const unanswered = await pending("checklist");
      const answered = await pending("checklist-ok");
      await answerNoPeople(answered);
      const expired = await pending("expired-admin");
      await answerNoPeople(expired);
      await admin.query(
        `update asset_library.assets set expires_at = now() - interval '2 days', expired_at = now() - interval '1 day', restriction_reason = 'asset_expired' where id = $1`,
        [expired],
      );

      const res = await decide(users.admin, { action: "approve", items: [unanswered, answered, expired].map((id) => item(id, "approve")) });
      assert.equal(res.status, 200);
      assert.deepEqual(new Set(res.json.ok), new Set([answered, expired]));
      assert.equal(res.json.failed.length, 1);
      const refused = res.json.failed[0];
      assert.equal(refused.id, unanswered);
      assert.equal(refused.status, 409);
      assert.match(refused.error, /^Privacy checklist incomplete: /);
      const one = await decideOne(users.admin, unanswered, { action: "approve", phi_checked: false });
      assert.equal(one.status, 409);
      assert.equal(one.json.error, refused.error);
      assert.deepEqual(one.json.blockers, refused.blockers);

      const [row] = await adminQuery<{ status: string; expired_at: string | null; expires_at: string | null }>(
        db.adminUrl,
        `select status::text as status, expired_at::text as expired_at, expires_at::text as expires_at from asset_library.assets where id = $1`,
        [expired],
      );
      assert.deepEqual(row, { status: "approved", expired_at: null, expires_at: null });
      assert.equal(await auditCount("asset.expiry_cleared", [expired]), 1);
    } finally {
      await setSetting(admin, "photo_releases_require_checklist_on_approve", false);
    }
  });

  test("Restrict all and Reject all: one request each; Reject needs a reason", async () => {
    const toRestrict = [await pending("restrict"), await pending("restrict"), await pending("restrict")];
    const restricted = await decide(users.approver, { action: "restrict", items: toRestrict.map((id) => item(id, "restrict")) });
    assert.equal(restricted.status, 200);
    assert.equal(restricted.json.ok.length, 3);
    const rows = await adminQuery<{ status: string; restriction_reason: string; restricted_by: string }>(
      db.adminUrl,
      `select status::text as status, restriction_reason, restricted_by from asset_library.assets where id = any($1::uuid[])`,
      [toRestrict],
    );
    assert.ok(rows.every((row) => row.status === "restricted" && row.restriction_reason === "manual" && row.restricted_by === users.approver.email));
    assert.equal(await auditCount("asset.restrict", toRestrict), 3);

    const toReject = [await pending("reject"), await pending("reject")];
    const noReason = await decide(users.approver, { action: "reject", rejection_reason: "  ", items: toReject.map((id) => item(id, "reject")) });
    assert.equal(noReason.status, 200);
    assert.deepEqual(noReason.json.ok, []);
    assert.deepEqual(noReason.json.failed.map((row) => [row.id, row.status]), toReject.map((id) => [id, 400]));
    assert.deepEqual(Object.values(await statusOf(toReject)), ["pending", "pending"]);

    const rejected = await decide(users.approver, { action: "reject", rejection_reason: "Blurry photo", items: toReject.map((id) => item(id, "reject")) });
    assert.equal(rejected.json.ok.length, 2);
    const rejectedRows = await adminQuery<{ status: string; rejection_reason: string; rejected_by: string }>(
      db.adminUrl,
      `select status::text as status, rejection_reason, rejected_by from asset_library.assets where id = any($1::uuid[])`,
      [toReject],
    );
    assert.ok(rejectedRows.every((row) => row.status === "rejected" && row.rejection_reason === "Blurry photo" && row.rejected_by === users.approver.email));
    assert.equal(await auditCount("asset.reject", toReject), 2);
  });

  test("who may call it, the bulk switch, and the size cap", async () => {
    const ids = [await pending("access"), await pending("access")];
    const items = ids.map((id) => item(id, "approve"));
    assert.equal((await decide(users.contributor, { action: "approve", items })).status, 403);
    assert.equal((await decide(users.noApprove, { action: "approve", items })).status, 403, "Approve needs Approve uploads");
    assert.equal((await decide(users.noApprove, { action: "restrict", items: ids.map((id) => item(id, "restrict")) })).status, 200, "Restrict needs only the Review queue");

    const more = [await pending("switch"), await pending("switch")];
    await setSetting(admin, "bulk_actions_enabled", false);
    try {
      const off = await decide(users.approver, { action: "approve", items: more.map((id) => item(id, "approve")) });
      assert.equal(off.status, 403);
      assert.deepEqual(Object.values(await statusOf(more)), ["pending", "pending"]);
      const single = await decide(users.approver, { action: "approve", items: [item(more[0], "approve")] });
      assert.equal(single.status, 200, "one file is not a bulk action");
    } finally {
      await setSetting(admin, "bulk_actions_enabled", true);
    }

    const tooMany = Array.from({ length: REVIEW_DECISION_BATCH_MAX + 1 }, () => ({ id: randomUUID() }));
    assert.equal((await decide(users.approver, { action: "approve", items: tooMany })).status, 400);
    assert.equal((await decide(users.approver, { action: "archive", items })).status, 400);
    assert.equal((await decide(users.approver, { action: "approve", items: [] })).status, 400);
    const unknown = await decide(users.approver, { action: "approve", items: [{ id: "not-a-uuid" }] });
    assert.deepEqual(unknown.json.failed, [{ id: "not-a-uuid", error: "Not found", status: 404 }]);
  });
});
