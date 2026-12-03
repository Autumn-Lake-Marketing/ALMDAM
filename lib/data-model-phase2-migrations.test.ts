/**
 * Data model phase 2 migrations on a real Postgres (see lib/test-support/pg-harness.ts).
 *
 * Builds the database from every migration before phase 2, adds rows the way older app versions
 * wrote them, then applies 20261023120000_asset_creators.sql and 20261023120100_core_assets.sql
 * and checks: no file is left without a Creator (the verification query from the migration),
 * each uploader format maps to the right Creator, every Branding kit file is linked to a core
 * asset, and running both migrations a second time changes nothing. Then, as the app's own role,
 * the triggers that keep it that way: new files get a Creator, the last one cannot be removed,
 * and new kit files are grouped.
 */

import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import {
  adminQuery,
  applyMigrations,
  createTestDatabase,
  dbSkipReason,
  dropTestDatabase,
  migrationFiles,
  type TestDatabase,
} from "./test-support/pg-harness";
import { seedAsset, seedKit, seedKitFile, seedUploadLink, seedUser } from "./test-support/seed";
import { load } from "./test-support/route-harness";

const PHASE2 = ["20261023120000_asset_creators.sql", "20261023120100_core_assets.sql"];
const DB_NAME = "almdam_t_phase2_migrations";

/** The verification query shipped in the migration and the PR. */
export const ASSETS_WITHOUT_CREATOR_SQL = `select count(*)::int as assets_without_creator
  from asset_library.assets a
 where not exists (select 1 from asset_library.asset_creators c where c.asset_id = a.id)`;
const FILES_WITHOUT_CORE_ASSET_SQL = `select count(*)::int as n from asset_library.core_kit_variants where core_asset_id is null`;

const skip = dbSkipReason();

describe("data model phase 2 migrations", { skip }, () => {
  let db: TestDatabase;
  const legacy: Record<string, string> = {};
  let jane: { id: string; email: string };
  let kits: { facility: string; corporate: string };
  /** What the new app code saw on the database before the migrations (deploy before migrate). */
  const early: { uploadedId?: string; creatorsBefore?: unknown[]; coreAssetBefore?: unknown } = {};

  before(async () => {
    db = await createTestDatabase(DB_NAME);
    const before = migrationFiles().filter((file) => !PHASE2.includes(file));
    assert.equal(before.length + PHASE2.length, migrationFiles().length, "phase 2 migrations are present");
    await applyMigrations(db.adminUrl, before);

    const admin = new Pool({ connectionString: db.adminUrl });
    try {
      jane = await seedUser(admin, "jane@autumnlakemarketing.com", "contributor");
      await seedUser(admin, "bob@autumnhc.net", "approver");
      const link = await seedUploadLink(admin, "Summer event photos");
      legacy.namedStaff = await seedAsset(admin, { uploadedBy: "Jane Doe <jane@autumnlakemarketing.com>" });
      legacy.bareEmail = await seedAsset(admin, { uploadedBy: "bob@autumnhc.net" });
      legacy.unknownEmail = await seedAsset(admin, { uploadedBy: "Former Staff <former@autumnhc.net>" });
      legacy.dropbox = await seedAsset(admin, { uploadedBy: "Dropbox", source: "dropbox" });
      legacy.core = await seedAsset(admin, { uploadedBy: "core-folder-import", filename: "AL_Stacked_Orange.svg", mimeType: "image/svg+xml" });
      legacy.linkNamed = await seedAsset(admin, { uploadedBy: "Pat Visitor <pat@example.com>", source: "upload_link", uploadLinkId: link });
      legacy.linkAnonymous = await seedAsset(admin, { uploadedBy: null, source: "upload_link", uploadLinkId: link });
      legacy.blank = await seedAsset(admin, { uploadedBy: "   " });
      legacy.freeText = await seedAsset(admin, { uploadedBy: "Marketing team" });

      // Branding: a facility kit with several layouts (one file with no stored layout) and a corporate kit.
      kits = { facility: await seedKit(admin, "Facility · Alice Manor"), corporate: await seedKit(admin, "Corporate · Stacked") };
      const files: [string, string, string, string | null][] = [
        [kits.facility, "Alice_Manor_Stacked_Orange.png", "Stacked · Orange", "Stacked"],
        [kits.facility, "Alice_Manor_Stacked_White.png", "Stacked · White", "Stacked"],
        [kits.facility, "Alice_Manor_Stacked.svg", "Stacked · SVG", "Stacked"],
        [kits.facility, "Alice_Manor_Horizontal_Orange.png", "Horizontal · Orange", "Horizontal"],
        [kits.facility, "Alice_Manor_Icon.png", "Icon", null],
        [kits.corporate, "ALH_Stacked_TwoColor.svg", "Two color", "Stacked"],
      ];
      for (const [index, [kitId, filename, label, layout]] of files.entries()) {
        const assetId = await seedAsset(admin, { uploadedBy: "core-folder-import", filename, mimeType: "image/png" });
        legacy[`kit:${filename}`] = assetId;
        await seedKitFile(admin, { kitId, assetId, label, position: index, layout });
      }
      // The legacy rows really have no Creator table yet.
      const tables = await admin.query(`select to_regclass('asset_library.asset_creators') as t`);
      assert.equal(tables.rows[0].t, null);
    } finally {
      await admin.end();
    }

    // Vercel deploys on merge, before the Director applies the migrations: the new code must keep
    // uploading and reading files on the old schema.
    process.env.DATABASE_URL = db.appUrl;
    process.env.DATABASE_SSL = "false";
    // Activity rows are written after the response; there is no request here.
    load<Record<string, unknown>>("node_modules/next/server.js").after = () => undefined;
    const assets = load<typeof import("./assets")>("lib/assets.ts");
    const coreAssets = load<typeof import("./core-assets")>("lib/core-assets.ts");
    early.uploadedId = "6b3f0f0e-1d1e-4f43-9a54-0c9d7d6b1a01";
    await assets.insertAsset({
      id: early.uploadedId,
      cloudinaryPublicId: `asset-library/unassigned/${early.uploadedId}`,
      cloudinaryUrl: `https://res.cloudinary.com/demo/image/upload/asset-library/unassigned/${early.uploadedId}.jpg`,
      filename: "before-migration.jpg",
      mimeType: "image/jpeg",
      fileSizeBytes: 1000,
      facilityIds: [],
      uploadedBy: "Jane Doe <jane@autumnlakemarketing.com>",
      tags: ["early"],
      contentSha256: "a".repeat(64),
      reviewNotice: false,
      creators: [{ userId: jane.id, name: "Jane Doe", email: jane.email }, { userId: null, name: "Studio North", email: null }],
    });
    early.creatorsBefore = (await assets.getAsset(early.uploadedId))?.creators;
    early.coreAssetBefore = await coreAssets.coreAssetIdForFile(legacy["kit:Alice_Manor_Icon.png"]);

    await applyMigrations(db.adminUrl, PHASE2);
  });

  after(async () => {
    try {
      await load<typeof import("./db")>("lib/db.ts").db().end();
    } catch {
      // never connected
    }
    if (db) await dropTestDatabase(db.name);
  });

  async function creatorsOf(assetId: string) {
    return adminQuery<{ name: string; email: string | null; user_id: string | null; origin: string }>(
      db.adminUrl,
      `select name, email, user_id::text as user_id, origin from asset_library.asset_creators where asset_id = $1 order by position`,
      [assetId],
    );
  }

  test("before the migrations, the new code still uploads (Creators read as empty, no core asset)", () => {
    assert.deepEqual(early.creatorsBefore, []);
    assert.equal(early.coreAssetBefore, null);
  });

  test("backfill: no file is left without a Creator", async () => {
    const [row] = await adminQuery<{ assets_without_creator: number }>(db.adminUrl, ASSETS_WITHOUT_CREATOR_SQL);
    assert.equal(row.assets_without_creator, 0);
    const [{ n }] = await adminQuery<{ n: number }>(db.adminUrl, `select count(*)::int as n from asset_library.assets`);
    assert.equal(n, 9 + 6 + 1);
    // The file uploaded before the migration gets its uploader, like every other existing file.
    assert.deepEqual((await creatorsOf(early.uploadedId!)).map((c) => [c.name, c.origin]), [["Jane Doe", "backfill"]]);
  });

  test("backfill: each file's original uploader becomes its Creator", async () => {
    assert.deepEqual(await creatorsOf(legacy.namedStaff), [
      { name: "Jane Doe", email: "jane@autumnlakemarketing.com", user_id: jane.id, origin: "backfill" },
    ]);
    const [bob] = await creatorsOf(legacy.bareEmail);
    assert.equal(bob.email, "bob@autumnhc.net");
    assert.equal(bob.name, "bob@autumnhc.net");
    assert.ok(bob.user_id, "linked to the app user with that email");
    assert.deepEqual(await creatorsOf(legacy.unknownEmail), [
      { name: "Former Staff", email: "former@autumnhc.net", user_id: null, origin: "backfill" },
    ]);
    assert.equal((await creatorsOf(legacy.dropbox))[0].name, "Dropbox");
    assert.equal((await creatorsOf(legacy.core))[0].name, "Branding import");
    assert.deepEqual(await creatorsOf(legacy.linkNamed), [
      { name: "Pat Visitor", email: "pat@example.com", user_id: null, origin: "backfill" },
    ]);
    assert.equal((await creatorsOf(legacy.linkAnonymous))[0].name, "Outside upload: Summer event photos");
    assert.equal((await creatorsOf(legacy.blank))[0].name, "Unknown");
    assert.equal((await creatorsOf(legacy.freeText))[0].name, "Marketing team");
    // uploaded_by itself is untouched (Branding exclusion depends on the exact marker).
    const [core] = await adminQuery<{ uploaded_by: string }>(db.adminUrl, `select uploaded_by from asset_library.assets where id = $1`, [legacy.core]);
    assert.equal(core.uploaded_by, "core-folder-import");
  });

  test("backfill: every Branding kit file is linked to one core asset per kit and layout", async () => {
    const [{ n }] = await adminQuery<{ n: number }>(db.adminUrl, FILES_WITHOUT_CORE_ASSET_SQL);
    assert.equal(n, 0);
    const groups = await adminQuery<{ kit_id: string; layout: string; files: number }>(
      db.adminUrl,
      `select ca.kit_id::text as kit_id, ca.layout, count(v.asset_id)::int as files
         from asset_library.core_assets ca
         join asset_library.core_kit_variants v on v.core_asset_id = ca.id
        group by 1, 2 order by 1, 2`,
    );
    const facility = groups.filter((g) => g.kit_id === kits.facility).map((g) => [g.layout, g.files]);
    assert.deepEqual(facility, [
      ["Horizontal", 1],
      ["Icon", 1],
      ["Stacked", 3],
    ]);
    assert.deepEqual(groups.filter((g) => g.kit_id === kits.corporate).map((g) => [g.layout, g.files]), [["Stacked", 1]]);
    // Labels, layouts, and positions are unchanged (the null layout stays null).
    const [icon] = await adminQuery<{ layout: string | null; label: string; position: number }>(
      db.adminUrl,
      `select layout, label, position from asset_library.core_kit_variants where asset_id = $1`,
      [legacy["kit:Alice_Manor_Icon.png"]],
    );
    assert.deepEqual(icon, { layout: null, label: "Icon", position: 4 });
  });

  test("both migrations are safe to run twice", async () => {
    const snapshot = async () => ({
      creators: await adminQuery(db.adminUrl, `select id, asset_id, name, email, origin from asset_library.asset_creators order by id`),
      coreAssets: await adminQuery(db.adminUrl, `select id, kit_id, layout from asset_library.core_assets order by id`),
      links: await adminQuery(db.adminUrl, `select kit_id, asset_id, core_asset_id from asset_library.core_kit_variants order by asset_id`),
    });
    const first = await snapshot();
    await applyMigrations(db.adminUrl, PHASE2);
    assert.deepEqual(await snapshot(), first);
    const [row] = await adminQuery<{ assets_without_creator: number }>(db.adminUrl, ASSETS_WITHOUT_CREATOR_SQL);
    assert.equal(row.assets_without_creator, 0);
  });

  test("app role: a new file with no Creator gets its uploader when the insert commits", async () => {
    const app = new Pool({ connectionString: db.appUrl });
    try {
      const id = await seedAsset(app, { uploadedBy: "jane@autumnlakemarketing.com", status: "pending" });
      assert.deepEqual(await creatorsOf(id), [
        { name: "jane@autumnlakemarketing.com", email: "jane@autumnlakemarketing.com", user_id: jane.id, origin: "upload" },
      ]);
    } finally {
      await app.end();
    }
  });

  test("app role: Creators written in the upload transaction replace the default", async () => {
    const app = new Pool({ connectionString: db.appUrl });
    const client = await app.connect();
    try {
      await client.query("begin");
      const id = await seedAsset(client, { uploadedBy: "jane@autumnlakemarketing.com", status: "pending" });
      await client.query(
        `insert into asset_library.asset_creators (asset_id, position, name, origin) values ($1, 0, 'Studio North', 'upload'), ($1, 1, 'Sam Freelance', 'upload')`,
        [id],
      );
      await client.query("commit");
      assert.deepEqual((await creatorsOf(id)).map((c) => c.name), ["Studio North", "Sam Freelance"]);
    } finally {
      client.release();
      await app.end();
    }
  });

  test("app role: removing a file's last Creator is refused at commit; replacing is fine", async () => {
    const app = new Pool({ connectionString: db.appUrl });
    const client = await app.connect();
    try {
      const id = await seedAsset(app, { uploadedBy: "bob@autumnhc.net" });
      await client.query("begin");
      await client.query(`delete from asset_library.asset_creators where asset_id = $1`, [id]);
      await assert.rejects(client.query("commit"), /at least one Creator/);
      assert.equal((await creatorsOf(id)).length, 1);

      await client.query("begin");
      await client.query(`delete from asset_library.asset_creators where asset_id = $1`, [id]);
      await client.query(`insert into asset_library.asset_creators (asset_id, position, name, origin) values ($1, 0, 'Agency X', 'admin')`, [id]);
      await client.query("commit");
      assert.deepEqual((await creatorsOf(id)).map((c) => c.name), ["Agency X"]);
    } finally {
      client.release();
      await app.end();
    }
  });

  test("app role: a file added to a kit is linked to its core asset", async () => {
    const app = new Pool({ connectionString: db.appUrl });
    try {
      const assetId = await seedAsset(app, { uploadedBy: "jane@autumnlakemarketing.com", filename: "Alice_Manor_Stacked_Black.png" });
      await seedKitFile(app, { kitId: kits.facility, assetId, label: "Stacked · Black", position: 9, layout: "Stacked" });
      const newLayout = await seedAsset(app, { uploadedBy: "jane@autumnlakemarketing.com", filename: "Alice_Manor_Wordmark.png" });
      await seedKitFile(app, { kitId: kits.facility, assetId: newLayout, label: "Wordmark", position: 10, layout: "Wordmark" });
      const rows = await adminQuery<{ asset_id: string; layout: string }>(
        db.adminUrl,
        `select v.asset_id::text as asset_id, ca.layout from asset_library.core_kit_variants v
           join asset_library.core_assets ca on ca.id = v.core_asset_id
          where v.asset_id = any($1::uuid[]) order by v.position`,
        [[assetId, newLayout]],
      );
      assert.deepEqual(rows.map((r) => r.layout), ["Stacked", "Wordmark"]);
      const [{ stacked }] = await adminQuery<{ stacked: number }>(
        db.adminUrl,
        `select count(*)::int as stacked from asset_library.core_kit_variants v
           join asset_library.core_assets ca on ca.id = v.core_asset_id
          where ca.kit_id = $1 and ca.layout = 'Stacked'`,
        [kits.facility],
      );
      assert.equal(stacked, 4, "joined the existing Stacked core asset");
    } finally {
      await app.end();
    }
  });
});
