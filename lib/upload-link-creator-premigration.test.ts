/**
 * "Require who made this" on outside upload links before its migration
 * (20261027120000_upload_link_require_creator.sql) is applied: links still list, save, and take
 * uploads with the setting read as off; turning it on says to apply the migration and saves nothing.
 * A database built from every other migration; direct calls only. Its own file, so it gets its own
 * process and database connection.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedUser, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();
const MIGRATION = "20261027120000_upload_link_require_creator.sql";

type Handler = (request: Request, context?: unknown) => Promise<Response>;

describe("upload links: Require who made this, before the migration is applied", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  let approver: SeedUser;
  const routes = {} as Record<string, Record<string, Handler>>;

  async function body<T = Record<string, unknown>>(res: Response): Promise<{ status: number; json: T }> {
    const json = (await res.json().catch(() => ({}))) as T;
    harness.dropAfter();
    return { status: res.status, json };
  }

  before(async () => {
    assert.ok(migrationFiles().includes(MIGRATION));
    db = await createTestDatabase("almdam_t_link_creator_pre");
    await applyMigrations(db.adminUrl, migrationFiles().filter((file) => file !== MIGRATION));
    admin = new Pool({ connectionString: db.adminUrl });
    approver = await seedUser(admin, "pre.approver@autumnlakemarketing.com", "approver");
    harness = installRouteHarness(db.appUrl);
    fakeModule("lib/upload-register.ts", {
      verifyUploadedAsset: async (input: { publicId: string; url: string; clientHex: unknown; declaredSize?: number }) => ({
        cloudinaryPublicId: input.publicId,
        cloudinaryUrl: input.url,
        contentSha256: String(input.clientHex),
        embedded: null,
        fileSizeBytes: input.declaredSize ?? 1000,
        original: null,
        pixels: null,
      }),
    });
    routes.links = load("app/api/links/route.ts");
    routes.link = load("app/api/links/[id]/route.ts");
    routes.upload = load("app/api/upload/route.ts");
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

  test("the column is not there", async () => {
    const rows = await adminQuery(
      db.adminUrl,
      `select 1 from information_schema.columns where table_schema = 'asset_library' and table_name = 'upload_links' and column_name = 'require_creator'`,
    );
    assert.equal(rows.length, 0);
  });

  test("links save and read as off; turning it on says to apply the migration and saves nothing", async () => {
    harness.signInAs(approver);
    const created = await body<{ id: string; token: string; link: { require_creator: boolean } }>(
      await routes.links.POST(jsonRequest("/api/links", "POST", { name: "Before", require_name: true })),
    );
    assert.equal(created.status, 200, JSON.stringify(created.json));
    assert.equal(created.json.link.require_creator, false);

    const [{ before }] = await adminQuery<{ before: number }>(db.adminUrl, `select count(*)::int as before from asset_library.upload_links`);
    harness.signInAs(approver);
    const refused = await body<{ error?: string }>(await routes.links.POST(jsonRequest("/api/links", "POST", { name: "Strict", require_creator: true })));
    assert.equal(refused.status, 409);
    assert.match(refused.json.error ?? "", /Apply the latest migration/);
    const [{ count }] = await adminQuery<{ count: number }>(db.adminUrl, `select count(*)::int as count from asset_library.upload_links`);
    assert.equal(count, before, "the refused link was not created");

    const id = created.json.id;
    harness.signInAs(approver);
    const edit = await body<{ error?: string }>(await routes.link.PATCH(jsonRequest(`/api/links/${id}`, "PATCH", { name: "Renamed", require_creator: true }), params({ id })));
    assert.equal(edit.status, 409);
    const [row] = await adminQuery<{ name: string }>(db.adminUrl, `select name from asset_library.upload_links where id = $1`, [id]);
    assert.equal(row.name, "Before", "the refused edit changed nothing");
    harness.signInAs(approver);
    const offEdit = await body(await routes.link.PATCH(jsonRequest(`/api/links/${id}`, "PATCH", { name: "Renamed", require_creator: false }), params({ id })));
    assert.equal(offEdit.status, 200);

    // Uploads work as before PR #120: blank credits the submitter.
    harness.signInAs(null);
    setRequestPath("/api/upload");
    const assetId = randomUUID();
    const uploaded = await routes.upload.POST(
      jsonRequest("/api/upload", "POST", {
        upload_link_token: created.json.token,
        submitter_name: "Early Bird",
        assets: [
          {
            id: assetId,
            cloudinary_public_id: `asset-library/unassigned/${assetId}`,
            cloudinary_url: `https://res.cloudinary.com/demo/image/upload/v1/asset-library/unassigned/${assetId}.jpg`,
            filename: "early.jpg",
            mime_type: "image/jpeg",
            file_size_bytes: 1000,
            content_sha256: assetId.replace(/-/g, "").padEnd(64, "d"),
          },
        ],
      }),
    );
    assert.equal(uploaded.status, 200, await uploaded.clone().text());
    harness.dropAfter();
    const creators = await adminQuery<{ name: string }>(db.adminUrl, `select name from asset_library.asset_creators where asset_id = $1`, [assetId]);
    assert.deepEqual(creators.map((c) => c.name), ["Early Bird"]);
  });
});
