/**
 * Linking typed Creator names to accounts (Admin → Creator names), called directly (no browser):
 * the server action, the admin page, the Creator filter and its counts, keyword search, the
 * "Who made this?" suggestions, and Activity, with real permission checks and real SQL on a
 * database built from every migration (lib/test-support/pg-harness.ts).
 *
 * What these prove:
 *   - Typed names with no account are listed with file counts and the accounts they look like;
 *     names ALMDAM writes itself are not.
 *   - Only admins link. A deactivated account, a system name, or a name that is gone is refused and
 *     nothing changes.
 *   - Linking moves every file credited to the typed name (any case or spacing) to the account in
 *     one go; a file that already listed the account keeps one entry; Creators on other files stay.
 *   - Afterwards the Creator filter lists the person once, by display name, with every file; the
 *     typed key finds nothing; search by the typed name still finds the files through the account.
 *   - A Creator linked by account groups under the account's current email even when the row
 *     stored an older one.
 *   - "Who made this?" suggestions put the look-alike account first and mark it.
 *   - The link is in Activity (user.creator_match_confirm, via creator_names).
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedUser, type SeedUser } from "./test-support/seed";

const skip = dbSkipReason();

type Handler = (request: Request, context?: unknown) => Promise<Response>;
type Notice = { ok: boolean; message: string };
type CreatorCount = { key: string; name: string; n: number };

describe("creator names: link a typed name to an account", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const routes = {} as Record<string, Record<string, Handler>>;
  let page: { default: (props: Record<string, unknown>) => Promise<unknown> };
  let linkAction: (prev: unknown, form: FormData) => Promise<Notice>;
  let listTyped: (input?: { q?: string }) => Promise<{ nameKey: string; name: string; files: number; suggested: { id: string; match: string }[] }[]>;
  const users = {} as Record<"admin" | "approver" | "ari" | "gone", SeedUser>;
  const files = {} as Record<"typedA" | "typedB" | "spaced" | "both" | "linked" | "staleEmail" | "other" | "system", string>;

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

  async function refused(run: () => Promise<Notice>): Promise<boolean> {
    try {
      return !(await run()).ok;
    } catch (error) {
      return String((error as { digest?: unknown })?.digest ?? "").includes("403");
    } finally {
      harness.dropAfter();
    }
  }

  /** The page's element tree, without rendering client components: their props and the text. */
  function walk(node: unknown, out: { forms: Record<string, unknown>[]; text: string[] }) {
    if (node == null || typeof node === "boolean") return out;
    if (typeof node === "string" || typeof node === "number") {
      out.text.push(String(node));
      return out;
    }
    if (Array.isArray(node)) {
      for (const child of node) walk(child, out);
      return out;
    }
    const element = node as { type?: { name?: string }; props?: Record<string, unknown> };
    if (element.type?.name === "LinkCreatorForm" && element.props) out.forms.push(element.props);
    for (const value of Object.values(element.props ?? {})) {
      if (value && typeof value === "object") walk(value, out);
      else if (typeof value === "string") out.text.push(value);
    }
    return out;
  }

  async function creatorsOf(assetId: string) {
    return adminQuery<{ name: string; email: string | null; user_id: string | null; position: number }>(
      db.adminUrl,
      `select name, email, user_id::text as user_id, position from asset_library.asset_creators where asset_id = $1 order by position, created_at`,
      [assetId],
    );
  }

  async function setCreatorsRaw(assetId: string, rows: { name: string; userId?: string | null; email?: string | null }[]): Promise<void> {
    const client = await admin.connect();
    try {
      await client.query("begin");
      await client.query(`delete from asset_library.asset_creators where asset_id = $1`, [assetId]);
      for (const [position, row] of rows.entries()) {
        await client.query(
          `insert into asset_library.asset_creators (asset_id, position, user_id, name, email, origin) values ($1, $2, $3, $4, $5, 'upload')`,
          [assetId, position, row.userId ?? null, row.name, row.email ?? null],
        );
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    } finally {
      client.release();
    }
  }

  async function fileWith(creators: { name: string; userId?: string | null; email?: string | null }[]): Promise<string> {
    const id = await seedAsset(admin, { filename: `creator-${randomUUID().slice(0, 6)}.jpg` });
    await setCreatorsRaw(id, creators);
    return id;
  }

  async function creatorFacet(user: SeedUser): Promise<CreatorCount[]> {
    as(user);
    setRequestPath("/api/library/facets");
    const res = await body<{ creator: CreatorCount[] }>(await routes.facets.GET(jsonRequest("/api/library/facets", "GET")));
    assert.equal(res.status, 200);
    return res.json.creator;
  }

  async function libraryIds(user: SeedUser, search: string): Promise<string[]> {
    as(user);
    setRequestPath("/api/library");
    const res = await body<{ assets: { id: string }[] }>(await routes.library.GET(jsonRequest(`/api/library?${search}`, "GET")));
    assert.equal(res.status, 200);
    return res.json.assets.map((asset) => asset.id).sort();
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_creator_merge");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    users.admin = await seedUser(admin, "ada.admin@autumnlakemarketing.com", "admin");
    users.approver = await seedUser(admin, "april.approver@autumnlakemarketing.com", "approver");
    users.ari = await seedUser(admin, "arwinters@autumnlakemarketing.com", "contributor");
    users.gone = await seedUser(admin, "gone.person@autumnhc.net", "viewer");
    await admin.query(`update asset_library.app_users set display_name = 'Ari Winters' where id = $1`, [users.ari.id]);
    await admin.query(`update asset_library.app_users set display_name = 'Ari Gone', active = false where id = $1`, [users.gone.id]);

    files.typedA = await fileWith([{ name: "ari" }]);
    files.typedB = await fileWith([{ name: "Studio North" }, { name: "ari" }]);
    files.spaced = await fileWith([{ name: "ARI" }]);
    files.both = await fileWith([{ name: "ari" }, { name: "Ari Winters", userId: users.ari.id, email: users.ari.email }]);
    files.linked = await fileWith([{ name: "Ari Winters", userId: users.ari.id, email: users.ari.email }]);
    // Linked by account, but the row kept an email the person no longer has.
    files.staleEmail = await fileWith([{ name: "Ari Winters", userId: users.ari.id, email: "ari.old@autumnlakemarketing.com" }]);
    files.other = await fileWith([{ name: "Studio North" }]);
    files.system = await fileWith([{ name: "Outside upload: Spring open house" }]);

    harness = installRouteHarness(db.appUrl);
    routes.facets = load("app/api/library/facets/route.ts");
    routes.library = load("app/api/library/route.ts");
    routes.suggest = load("app/api/creators/route.ts");
    page = load("app/(staff)/admin/creators/page.tsx");
    ({ linkCreatorNameAction: linkAction } = load<{ linkCreatorNameAction: typeof linkAction }>("app/(staff)/admin/creators/actions.ts"));
    ({ listTypedCreatorNames: listTyped } = load<{ listTypedCreatorNames: typeof listTyped }>("lib/creator-merge.ts"));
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

  test("before linking, the filter lists the typed name and the account separately", async () => {
    const facet = await creatorFacet(users.approver);
    const typed = facet.find((row) => row.key === "ari");
    const account = facet.find((row) => row.key === users.ari.email);
    assert.deepEqual([typed?.name, typed?.n], ["ari", 4]);
    // The stale email groups under the account's current email.
    assert.deepEqual([account?.name, account?.n], ["Ari Winters", 3]);
    assert.equal(facet.some((row) => row.key === "ari.old@autumnlakemarketing.com"), false);
    assert.deepEqual(await libraryIds(users.approver, `creator=${encodeURIComponent(users.ari.email)}`), [files.both, files.linked, files.staleEmail].sort());
  });

  test("the admin list shows typed names with counts and look-alike accounts, never system names", async () => {
    const names = await listTyped();
    const ari = names.find((row) => row.nameKey === "ari");
    assert.equal(ari?.files, 4);
    assert.deepEqual(ari?.suggested.map((s) => [s.id, s.match]), [[users.ari.id, "close"]], "inactive accounts are not suggested");
    assert.equal(names.find((row) => row.nameKey === "studio north")?.files, 2);
    assert.equal(names.find((row) => row.nameKey === "studio north")?.suggested.length, 0);
    assert.equal(names.some((row) => row.nameKey.startsWith("outside upload")), false);
    assert.deepEqual((await listTyped({ q: "stud" })).map((row) => row.nameKey), ["studio north"]);

    as(users.approver);
    setRequestPath("/admin/creators");
    await assert.rejects(() => page.default({ searchParams: Promise.resolve({}) }), (error: unknown) =>
      String((error as { digest?: unknown })?.digest ?? "").includes("403"),
    );
    harness.dropAfter();
    as(users.admin);
    const tree = walk(await page.default({ searchParams: Promise.resolve({}) }), { forms: [], text: [] });
    harness.dropAfter();
    assert.ok(tree.text.includes("Creator names"));
    const forms = Object.fromEntries(tree.forms.map((props) => [props.nameKey as string, props]));
    assert.deepEqual(Object.keys(forms).sort(), ["ari", "studio north"]);
    assert.equal(forms.ari.files, 4);
    assert.deepEqual(forms.ari.suggested, [{ id: users.ari.id, name: "Ari Winters", email: users.ari.email }], "the look-alike account is offered");
    assert.ok(!tree.text.some((text) => text.includes("Spring open house")));
  });

  test("only admins link; inactive accounts, system names, and unknown names are refused", async () => {
    const before = await creatorsOf(files.typedA);
    as(users.approver);
    setRequestPath("/admin/creators");
    assert.equal(await refused(() => linkAction(null, form({ name_key: "ari", user_id: users.ari.id }))), true);
    as(users.admin);
    const inactive = await linkAction(null, form({ name_key: "ari", user_id: users.gone.id }));
    assert.equal(inactive.ok, false);
    assert.match(inactive.message, /turned off/);
    const system = await linkAction(null, form({ name_key: "outside upload: spring open house", user_id: users.ari.id }));
    assert.equal(system.ok, false);
    const unknown = await linkAction(null, form({ name_key: "nobody here", user_id: users.ari.id }));
    assert.equal(unknown.ok, false);
    const noPerson = await linkAction(null, form({ name_key: "ari", user_id: "" }));
    assert.equal(noPerson.ok, false);
    harness.dropAfter();
    assert.deepEqual(await creatorsOf(files.typedA), before, "nothing changed");
  });

  test("linking moves every file to the account, once per file, and logs it", async () => {
    as(users.admin);
    setRequestPath("/admin/creators");
    const result = await linkAction(null, form({ name_key: "ARI", user_id: users.ari.id }));
    assert.equal(result.ok, true, result.message);
    assert.equal(result.message, "Linked. 4 files credited to “ari” now show Ari Winters.");
    await settle();

    for (const id of [files.typedA, files.spaced]) {
      assert.deepEqual((await creatorsOf(id)).map((c) => [c.name, c.user_id, c.email]), [["Ari Winters", users.ari.id, users.ari.email]]);
    }
    // Place in the list kept; the other Creator untouched.
    assert.deepEqual(
      (await creatorsOf(files.typedB)).map((c) => [c.name, c.user_id, c.position]),
      [
        ["Studio North", null, 0],
        ["Ari Winters", users.ari.id, 1],
      ],
    );
    assert.deepEqual((await creatorsOf(files.both)).map((c) => c.user_id), [users.ari.id], "one entry when the file already listed the account");
    assert.deepEqual((await creatorsOf(files.other)).map((c) => [c.name, c.user_id]), [["Studio North", null]]);

    const audit = await adminQuery<{ action: string; actor_email: string; after: { credited_name: string; files: number; via: string } }>(
      db.adminUrl,
      `select action, actor_email, after from asset_library.audit_log where entity_id = $1 and action = 'user.creator_match_confirm'`,
      [users.ari.id],
    );
    assert.equal(audit.length, 1);
    assert.equal(audit[0].actor_email, users.admin.email);
    assert.deepEqual(audit[0].after, { credited_name: "ari", files: 4, via: "creator_names" });

    assert.equal((await listTyped()).some((row) => row.nameKey === "ari"), false, "the typed name leaves the list");
    const again = await linkAction(null, form({ name_key: "ari", user_id: users.ari.id }));
    harness.dropAfter();
    assert.equal(again.ok, false, "a second link finds nothing to move");
  });

  test("afterwards the filter lists the person once, by display name, and search still finds the files", async () => {
    const facet = await creatorFacet(users.approver);
    assert.equal(facet.some((row) => row.key === "ari"), false);
    const people = facet.filter((row) => row.name.toLowerCase().startsWith("ari"));
    assert.deepEqual(people.map((row) => [row.key, row.name, row.n]), [[users.ari.email, "Ari Winters", 6]]);
    assert.deepEqual(await libraryIds(users.approver, "creator=ari"), []);
    const all = [files.typedA, files.typedB, files.spaced, files.both, files.linked, files.staleEmail].sort();
    assert.deepEqual(await libraryIds(users.approver, `creator=${encodeURIComponent(users.ari.email)}`), all);
    assert.deepEqual(await libraryIds(users.approver, "q=ari"), all);
  });

  test("Who made this? puts a look-alike account first and marks it", async () => {
    await fileWith([{ name: "ari" }]);
    as(users.approver);
    setRequestPath("/api/creators");
    const res = await body<{ suggestions: { user_id: string | null; name: string; match?: string }[] }>(
      await routes.suggest.GET(jsonRequest("/api/creators?q=ari", "GET")),
    );
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.suggestions[0], { user_id: users.ari.id, name: "Ari Winters", email: users.ari.email, match: "close" });
    assert.equal(res.json.suggestions.some((s) => s.user_id === users.gone.id), false, "deactivated accounts are not offered");
    const handle = await body<{ suggestions: { user_id: string | null; match?: string }[] }>(
      await routes.suggest.GET(jsonRequest("/api/creators?q=arwinters", "GET")),
    );
    assert.deepEqual([handle.json.suggestions[0]?.user_id, handle.json.suggestions[0]?.match], [users.ari.id, "close"]);
  });
});
