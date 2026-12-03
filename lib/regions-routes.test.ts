/**
 * Regions (Nov 24, 2026), called directly (no browser) on a database built from every migration
 * (lib/test-support/pg-harness.ts). Faked: sign-in plumbing and Next's request helpers
 * (lib/test-support/route-harness.ts) and the byte check on upload.
 *
 * What these prove:
 *   before     With every migration but 20261124120000_regions.sql the app works: Settings says to
 *              apply it, links save and load (no regions), a link saved with regions is refused
 *              (409, nothing saved), uploads through links still save, and adding a region
 *              answers "apply the migration".
 *   migration  Runs twice; RLS on every new table; asset_library_app grants and policies match the
 *              facility tables (plus update/delete on the list itself); nothing for anon,
 *              authenticated, or PUBLIC.
 *   settings   Only admins add, rename, and remove (approvers and viewers get 403 from the
 *              server actions); names are unique ignoring case; changes are in Activity.
 *   links      POST/PATCH /api/links save region_ids and the link reads them back; a pause-only
 *              edit keeps them; unknown ids are ignored.
 *   uploads    An upload through a link gets the link's regions plus the visitor's picks; a staff
 *              upload gets its picks; the file page shows them; removing a region unassigns it
 *              from links and files (the files stay).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, MIGRATIONS_DIR, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedUser, type SeedUser } from "./test-support/seed";
import { REGIONS_UNAVAILABLE_MESSAGE, REGION_NAME_TAKEN } from "./region-rules";

const skip = dbSkipReason();
const MIGRATION = "20261124120000_regions.sql";
const NEW_TABLES = ["regions", "upload_link_regions", "asset_regions"];

type Handler = (request: Request, context?: unknown) => Promise<Response>;
type Notice = { ok: boolean; message: string };
type Action = (prev: Notice | null, form: FormData) => Promise<Notice>;

/** Every element in a rendered tree whose props satisfy `match` (server components are not run). */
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

describe("regions", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const routes = {} as Record<string, Record<string, Handler>>;
  const actions = {} as Record<"add" | "rename" | "remove", Action>;
  const users = {} as Record<"admin" | "approver" | "viewer" | "contributor", SeedUser>;
  const regions = {} as Record<string, string>;

  function as(user: SeedUser | null) {
    harness.signInAs(user);
  }

  function form(values: Record<string, string>): FormData {
    const data = new FormData();
    for (const [key, value] of Object.entries(values)) data.set(key, value);
    return data;
  }

  async function body<T = Record<string, unknown>>(res: Response): Promise<{ status: number; json: T }> {
    const json = (await res.json().catch(() => ({}))) as T;
    harness.dropAfter();
    return { status: res.status, json };
  }

  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 30));
    await harness.flushAfter();
  }

  /** True when the action refused: a not-ok notice, forbidden() (403), or a redirect to sign in. */
  async function refused(run: () => Promise<Notice>): Promise<boolean> {
    try {
      return !(await run()).ok;
    } catch (error) {
      const digest = String((error as { digest?: unknown })?.digest ?? "");
      return digest.includes("403") || (digest.startsWith("NEXT_REDIRECT") && digest.includes("/login"));
    } finally {
      harness.dropAfter();
    }
  }

  function uploadPayload(id: string) {
    return {
      id,
      cloudinary_public_id: `asset-library/unassigned/${id}`,
      cloudinary_url: `https://res.cloudinary.com/demo/image/upload/v1/asset-library/unassigned/${id}.jpg`,
      filename: `${id.slice(0, 8)}.jpg`,
      mime_type: "image/jpeg",
      file_size_bytes: 1000,
      content_sha256: id.replace(/-/g, "").padEnd(64, "a"),
    };
  }

  async function linkUpload(token: string, extra: Record<string, unknown> = {}): Promise<{ status: number; id: string; json: { error?: string } }> {
    as(null);
    const id = randomUUID();
    const res = await routes.upload.POST(jsonRequest("/api/upload", "POST", { upload_link_token: token, assets: [uploadPayload(id)], ...extra }));
    return { ...(await body<{ error?: string }>(res)), id };
  }

  async function assetRegions(assetId: string): Promise<string[]> {
    const rows = await adminQuery<{ name: string }>(
      db.adminUrl,
      `select r.name from asset_library.asset_regions ar join asset_library.regions r on r.id = ar.region_id where ar.asset_id = $1 order by r.name`,
      [assetId],
    );
    return rows.map((row) => row.name);
  }

  async function newLink(input: Record<string, unknown>): Promise<{ status: number; json: { id: string; token: string; error?: string; link: { regions: { id: string; name: string }[] } } }> {
    as(users.approver);
    return body(await routes.links.POST(jsonRequest("/api/links", "POST", { name: `Link ${randomUUID().slice(0, 6)}`, ...input })));
  }

  async function regionId(name: string): Promise<string> {
    const [row] = await adminQuery<{ id: string }>(db.adminUrl, `select id::text as id from asset_library.regions where name = $1`, [name]);
    return row.id;
  }

  before(async () => {
    assert.ok(migrationFiles().includes(MIGRATION));
    db = await createTestDatabase("almdam_t_regions");
    await applyMigrations(db.adminUrl, migrationFiles().filter((file) => file !== MIGRATION));
    admin = new Pool({ connectionString: db.adminUrl });
    users.admin = await seedUser(admin, "ada.admin@autumnlakemarketing.com", "admin");
    users.approver = await seedUser(admin, "april.approver@autumnlakemarketing.com", "approver");
    users.viewer = await seedUser(admin, "vic.viewer@autumnlakemarketing.com", "viewer");
    users.contributor = await seedUser(admin, "cora.contributor@autumnlakemarketing.com", "contributor");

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
    const regionActions = load<Record<string, Action>>("app/(staff)/settings/region-actions.ts");
    actions.add = regionActions.addRegionAction;
    actions.rename = regionActions.renameRegionAction;
    actions.remove = regionActions.removeRegionAction;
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

  test("before the migration: nothing breaks, regions refuse plainly", async () => {
    const { listRegionsState } = load<typeof import("./regions")>("lib/regions.ts");
    assert.deepEqual(await listRegionsState(), { ready: false, regions: [] });

    const plain = await newLink({});
    assert.equal(plain.status, 200, JSON.stringify(plain.json));
    assert.deepEqual(plain.json.link.regions, []);
    // The edit form always sends region_ids; an empty list saves fine.
    as(users.approver);
    const edited = await body(await routes.link.PATCH(jsonRequest(`/api/links/${plain.json.id}`, "PATCH", { name: "Renamed", region_ids: [] }), params({ id: plain.json.id })));
    assert.equal(edited.status, 200, JSON.stringify(edited.json));

    const withRegions = await newLink({ name: "Has regions", region_ids: [randomUUID()] });
    assert.equal(withRegions.status, 409);
    assert.equal(withRegions.json.error, REGIONS_UNAVAILABLE_MESSAGE);
    const [count] = await adminQuery<{ n: number }>(db.adminUrl, `select count(*)::int as n from asset_library.upload_links where name = 'Has regions'`);
    assert.equal(count.n, 0, "nothing saved");

    const uploaded = await linkUpload(plain.json.token, { region_ids: [randomUUID()] });
    assert.equal(uploaded.status, 200, JSON.stringify(uploaded.json));

    as(users.admin);
    setRequestPath("/settings/library");
    const added = await actions.add(null, form({ name: "North" }));
    harness.dropAfter();
    assert.deepEqual([added.ok, added.message], [false, REGIONS_UNAVAILABLE_MESSAGE]);

    // The file page asks for regions too.
    const { regionsForAsset } = load<typeof import("./regions")>("lib/regions.ts");
    assert.deepEqual(await regionsForAsset(uploaded.id), []);

    await applyMigrations(db.adminUrl, [MIGRATION]);
    await applyMigrations(db.adminUrl, [MIGRATION]);
  });

  test("the migration: additive, RLS on, grants mirror the facility tables, nothing for the API roles", async () => {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${MIGRATION}`, "utf8").replace(/--.*$/gm, "");
    assert.doesNotMatch(sql, /\b(drop table|alter table asset_library\.(assets|upload_links|facilities)|truncate table|update asset_library|delete from)\b/i);
    const rls = await adminQuery<{ relname: string; relrowsecurity: boolean }>(
      db.adminUrl,
      `select relname, relrowsecurity from pg_class where relnamespace = 'asset_library'::regnamespace and relname = any($1) order by relname`,
      [NEW_TABLES],
    );
    assert.deepEqual(rls.map((row) => [row.relname, row.relrowsecurity]), [["asset_regions", true], ["regions", true], ["upload_link_regions", true]]);

    const grants = async (table: string, role: string) =>
      (
        await adminQuery<{ privilege_type: string }>(
          db.adminUrl,
          `select privilege_type from information_schema.role_table_grants
            where table_schema = 'asset_library' and table_name = $1 and grantee = $2 order by privilege_type`,
          [table, role],
        )
      ).map((row) => row.privilege_type);
    assert.deepEqual(await grants("asset_regions", "asset_library_app"), await grants("asset_facilities", "asset_library_app"));
    assert.deepEqual(await grants("upload_link_regions", "asset_library_app"), await grants("upload_link_facilities", "asset_library_app"));
    assert.deepEqual(await grants("asset_regions", "asset_library_app"), ["DELETE", "INSERT", "SELECT"]);
    assert.deepEqual(await grants("regions", "asset_library_app"), ["DELETE", "INSERT", "SELECT", "UPDATE"]);
    for (const table of NEW_TABLES) {
      for (const role of ["anon", "authenticated", "PUBLIC"]) assert.deepEqual(await grants(table, role), [], `${table} ${role}`);
    }
    const policies = await adminQuery<{ tablename: string; cmd: string; roles: string }>(
      db.adminUrl,
      `select tablename, cmd, array_to_string(roles, ',') as roles from pg_policies where schemaname = 'asset_library' and tablename = any($1) order by tablename, cmd`,
      [NEW_TABLES],
    );
    assert.deepEqual(
      policies.map((row) => `${row.tablename}:${row.cmd}:${row.roles}`),
      [
        "asset_regions:DELETE:asset_library_app",
        "asset_regions:INSERT:asset_library_app",
        "asset_regions:SELECT:asset_library_app",
        "regions:DELETE:asset_library_app",
        "regions:INSERT:asset_library_app",
        "regions:SELECT:asset_library_app",
        "regions:UPDATE:asset_library_app",
        "upload_link_regions:DELETE:asset_library_app",
        "upload_link_regions:INSERT:asset_library_app",
        "upload_link_regions:SELECT:asset_library_app",
      ],
    );
  });

  test("only admins add, rename, and remove regions; names are unique ignoring case", async () => {
    setRequestPath("/settings/library");
    for (const who of [users.approver, users.viewer, users.contributor, null]) {
      as(who);
      assert.equal(await refused(() => actions.add(null, form({ name: "Sneaky" }))), true, `add as ${who?.role ?? "signed out"}`);
    }
    const [none] = await adminQuery<{ n: number }>(db.adminUrl, `select count(*)::int as n from asset_library.regions`);
    assert.equal(none.n, 0);

    as(users.admin);
    for (const name of ["North Jersey", "  South   Jersey ", "Central"]) {
      const added = await actions.add(null, form({ name }));
      await settle();
      assert.equal(added.ok, true, added.message);
    }
    regions.north = await regionId("North Jersey");
    regions.south = await regionId("South Jersey");
    regions.central = await regionId("Central");
    const dupe = await actions.add(null, form({ name: "north jersey" }));
    harness.dropAfter();
    assert.deepEqual([dupe.ok, dupe.message], [false, REGION_NAME_TAKEN]);
    const empty = await actions.add(null, form({ name: "   " }));
    harness.dropAfter();
    assert.equal(empty.ok, false);

    for (const who of [users.approver, users.viewer]) {
      as(who);
      assert.equal(await refused(() => actions.rename(null, form({ id: regions.central, name: "Hijacked" }))), true);
      assert.equal(await refused(() => actions.remove(null, form({ id: regions.central }))), true);
    }
    as(users.admin);
    const taken = await actions.rename(null, form({ id: regions.central, name: "SOUTH JERSEY" }));
    harness.dropAfter();
    assert.deepEqual([taken.ok, taken.message], [false, REGION_NAME_TAKEN]);
    const renamed = await actions.rename(null, form({ id: regions.central, name: "Central Jersey" }));
    assert.equal(renamed.ok, true);
    await settle();
    const rows = await adminQuery<{ action: string; actor_email: string }>(
      db.adminUrl,
      `select action, actor_email from asset_library.audit_log where action like 'region.%' order by occurred_at, id`,
    );
    assert.deepEqual(rows.map((row) => row.action), ["region.add", "region.add", "region.add", "region.rename"]);
    assert.ok(rows.every((row) => row.actor_email === users.admin.email));
    const { listRegions } = load<typeof import("./regions")>("lib/regions.ts");
    assert.deepEqual((await listRegions()).map((r) => r.name), ["Central Jersey", "North Jersey", "South Jersey"]);
  });

  test("Settings → Library shows the Regions panel with the list", async () => {
    as(users.admin);
    setRequestPath("/settings/library");
    const page = load<{ default: () => Promise<unknown> }>("app/(staff)/settings/library/page.tsx");
    const tree = await page.default();
    harness.dropAfter();
    const [slots] = findProps(tree, (props) => props.section === "library" && typeof props.slots === "object");
    const panel = (slots.slots as Record<string, { props: { regions: { name: string }[]; ready: boolean } }>).regions;
    assert.equal(panel.props.ready, true);
    assert.deepEqual(panel.props.regions.map((r) => r.name), ["Central Jersey", "North Jersey", "South Jersey"]);
  });

  test("links save and load their regions; a pause-only edit keeps them; unknown ids are ignored", async () => {
    const created = await newLink({ region_ids: [regions.north, regions.south, randomUUID()] });
    assert.equal(created.status, 200, JSON.stringify(created.json));
    assert.deepEqual(created.json.link.regions.map((r) => r.name), ["North Jersey", "South Jersey"]);
    const { id, token } = created.json;
    as(users.approver);
    await body(await routes.link.PATCH(jsonRequest(`/api/links/${id}`, "PATCH", { active: false }), params({ id })));
    const { getUploadLink, getUploadLinkByToken } = load<typeof import("./upload-links")>("lib/upload-links.ts");
    assert.deepEqual((await getUploadLink(id))?.regions.map((r) => r.name), ["North Jersey", "South Jersey"]);
    as(users.approver);
    const changed = await body<{ link: { regions: { name: string }[] } }>(
      await routes.link.PATCH(jsonRequest(`/api/links/${id}`, "PATCH", { active: true, region_ids: [regions.central] }), params({ id })),
    );
    assert.equal(changed.status, 200);
    assert.deepEqual(changed.json.link.regions.map((r) => r.name), ["Central Jersey"]);
    assert.deepEqual((await getUploadLinkByToken(token))?.regions.map((r) => r.name), ["Central Jersey"]);
  });

  test("uploads get the link's regions plus the visitor's picks; staff uploads get theirs; the file page shows them", async () => {
    const link = await newLink({ region_ids: [regions.north] });
    const sent = await linkUpload(link.json.token, { region_ids: [regions.south, "not-a-uuid", randomUUID()] });
    assert.equal(sent.status, 200, JSON.stringify(sent.json));
    assert.deepEqual(await assetRegions(sent.id), ["North Jersey", "South Jersey"]);
    const plain = await linkUpload(link.json.token);
    assert.deepEqual(await assetRegions(plain.id), ["North Jersey"]);

    as(users.contributor);
    const staffId = randomUUID();
    const staff = await body(await routes.upload.POST(jsonRequest("/api/upload", "POST", { region_ids: [regions.central], assets: [uploadPayload(staffId)] })));
    assert.equal(staff.status, 200, JSON.stringify(staff.json));
    assert.deepEqual(await assetRegions(staffId), ["Central Jersey"]);

    const { regionsForAsset } = load<typeof import("./regions")>("lib/regions.ts");
    assert.deepEqual((await regionsForAsset(sent.id)).map((r) => r.name), ["North Jersey", "South Jersey"]);
    const source = readFileSync(`${__dirname}/../app/(staff)/assets/[id]/page.tsx`, "utf8");
    assert.match(source, /regionsForAsset\(id\)/);
    assert.match(source, /regions,\n\s*versions:/);
  });

  test("removing a region unassigns it from links and files; the files stay", async () => {
    const link = await newLink({ region_ids: [regions.south, regions.north] });
    const sent = await linkUpload(link.json.token);
    assert.deepEqual(await assetRegions(sent.id), ["North Jersey", "South Jersey"]);
    as(users.admin);
    setRequestPath("/settings/library");
    const removed = await actions.remove(null, form({ id: regions.south }));
    assert.equal(removed.ok, true);
    await settle();
    assert.deepEqual(await assetRegions(sent.id), ["North Jersey"]);
    const { getUploadLink } = load<typeof import("./upload-links")>("lib/upload-links.ts");
    assert.deepEqual((await getUploadLink(link.json.id))?.regions.map((r) => r.name), ["North Jersey"]);
    const [file] = await adminQuery<{ n: number }>(db.adminUrl, `select count(*)::int as n from asset_library.assets where id = $1`, [sent.id]);
    assert.equal(file.n, 1);
    const [row] = await adminQuery<{ action: string }>(db.adminUrl, `select action from asset_library.audit_log where action = 'region.remove'`);
    assert.equal(row.action, "region.remove");
  });
});
