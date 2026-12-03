/**
 * Outside upload links: per-link "Require who made this" (the owner's correction to PR #120), called
 * directly (no browser) on a database built from every migration (lib/test-support/pg-harness.ts).
 * Faked: sign-in plumbing and Next's request helpers (lib/test-support/route-harness.ts) and
 * Cloudinary's byte check on upload.
 *
 * What these prove:
 *   migration  20261027120000_upload_link_require_creator.sql runs twice, and links that existed
 *              before it read as off.
 *   links      POST /api/links and PATCH /api/links/[id] save the setting (off unless sent), a
 *              pause-only edit keeps it, and turning it on or off writes an upload_link.edit
 *              Activity row that says so. The AI tools create_upload_link and update_upload_link
 *              save and show it too.
 *   pages      Admin → Links list and detail show it; the edit form starts from it; /u/<token>
 *              always shows "Who made this?", marked required or optional by the link.
 *   upload     POST /api/upload with a link token refuses a blank Who made this? only when the link
 *              requires it; off, blank credits the submitter (name and email), else
 *              "Outside upload: <link name>", so a file never has no Creator; typed names are kept
 *              either way and ALMDAM accounts are refused either way.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, MIGRATIONS_DIR, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedUser, setSetting, type SeedUser } from "./test-support/seed";
import { CREATOR_USER_NOT_ALLOWED, CREATORS_REQUIRED } from "./creator-rules";

const skip = dbSkipReason();
const MIGRATION = "20261027120000_upload_link_require_creator.sql";

type Handler = (request: Request, context?: unknown) => Promise<Response>;
type PageFn = (props: Record<string, unknown>) => Promise<unknown>;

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

/** The text in a rendered element tree (strings and numbers only). */
function textOf(node: unknown, seen = new WeakSet<object>()): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (typeof node !== "object" || seen.has(node)) return "";
  seen.add(node);
  if (Array.isArray(node)) return node.map((child) => textOf(child, seen)).join(" ");
  const props = (node as { props?: Record<string, unknown> }).props;
  return props ? Object.values(props).map((value) => textOf(value, seen)).join(" ") : "";
}

describe("upload links: Require who made this", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const routes = {} as Record<string, Record<string, Handler>>;
  const pages = {} as Record<string, { default: PageFn }>;
  const users = {} as Record<"admin" | "approver", SeedUser>;
  let oldLinkId = "";
  let oldLinkToken = "";

  function as(user: SeedUser | null) {
    harness.signInAs(user);
  }

  async function body<T = Record<string, unknown>>(res: Response): Promise<{ status: number; json: T }> {
    const json = (await res.json().catch(() => ({}))) as T;
    harness.dropAfter();
    return { status: res.status, json };
  }

  /** Audit rows are queued a moment after an action returns; let them queue, then run them. */
  async function settle(): Promise<void> {
    await new Promise((resolve) => setTimeout(resolve, 30));
    await harness.flushAfter();
  }

  async function requireCreatorOf(linkId: string): Promise<boolean> {
    const [row] = await adminQuery<{ require_creator: boolean }>(db.adminUrl, `select require_creator from asset_library.upload_links where id = $1`, [linkId]);
    return row.require_creator;
  }

  async function creatorsOf(assetId: string) {
    return adminQuery<{ name: string; email: string | null; user_id: string | null; origin: string }>(
      db.adminUrl,
      `select name, email, user_id::text as user_id, origin from asset_library.asset_creators where asset_id = $1 order by position, created_at`,
      [assetId],
    );
  }

  function uploadPayload(id: string, filename: string) {
    return {
      id,
      cloudinary_public_id: `asset-library/unassigned/${id}`,
      cloudinary_url: `https://res.cloudinary.com/demo/image/upload/v1/asset-library/unassigned/${id}.jpg`,
      filename,
      mime_type: "image/jpeg",
      file_size_bytes: 1000,
      content_sha256: id.replace(/-/g, "").padEnd(64, "c"),
    };
  }

  async function linkUpload(token: string, extra: Record<string, unknown>): Promise<{ status: number; json: { error?: string }; id: string }> {
    as(null);
    const id = randomUUID();
    const res = await routes.upload.POST(jsonRequest("/api/upload", "POST", { upload_link_token: token, assets: [uploadPayload(id, `${id.slice(0, 6)}.jpg`)], ...extra }));
    return { ...(await body<{ error?: string }>(res)), id };
  }

  async function newLink(input: Record<string, unknown>): Promise<{ id: string; token: string }> {
    as(users.approver);
    const created = await body<{ id: string; token: string }>(await routes.links.POST(jsonRequest("/api/links", "POST", { name: `Link ${randomUUID().slice(0, 6)}`, ...input })));
    assert.equal(created.status, 200, JSON.stringify(created.json));
    return created.json;
  }

  before(async () => {
    assert.ok(migrationFiles().includes(MIGRATION));
    db = await createTestDatabase("almdam_t_link_creator");
    // A link made before the migration, then the migration (twice): it must read as off.
    await applyMigrations(db.adminUrl, migrationFiles().filter((file) => file !== MIGRATION));
    admin = new Pool({ connectionString: db.adminUrl });
    oldLinkToken = randomUUID();
    const [old] = (await admin.query<{ id: string }>(`insert into asset_library.upload_links (token, name) values ($1, 'Fall festival') returning id`, [oldLinkToken])).rows;
    oldLinkId = old.id;
    await applyMigrations(db.adminUrl, [MIGRATION]);
    await applyMigrations(db.adminUrl, [MIGRATION]);

    users.admin = await seedUser(admin, "ada.admin@autumnlakemarketing.com", "admin");
    users.approver = await seedUser(admin, "april.approver@autumnlakemarketing.com", "approver");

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
    pages.list = load("app/(staff)/admin/links/page.tsx");
    pages.detail = load("app/(staff)/admin/links/[id]/page.tsx");
    pages.drop = load("app/u/[token]/page.tsx");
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

  test("the migration is additive, safe to run twice, and existing links read as off", async () => {
    const [column] = await adminQuery<{ data_type: string; is_nullable: string; column_default: string }>(
      db.adminUrl,
      `select data_type, is_nullable, column_default from information_schema.columns
        where table_schema = 'asset_library' and table_name = 'upload_links' and column_name = 'require_creator'`,
    );
    assert.deepEqual(column, { data_type: "boolean", is_nullable: "NO", column_default: "false" });
    assert.equal(await requireCreatorOf(oldLinkId), false);
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync(`${MIGRATIONS_DIR}/${MIGRATION}`, "utf8").replace(/--.*$/gm, "");
    assert.doesNotMatch(sql, /\b(drop|delete|truncate|rename)\b/i, "nothing destructive");
    assert.match(sql, /add column if not exists require_creator/i);
  });

  test("create saves the setting, off unless sent; the Activity row says when it starts on", async () => {
    const plain = await newLink({});
    assert.equal(await requireCreatorOf(plain.id), false);
    const strict = await newLink({ require_creator: true });
    assert.equal(await requireCreatorOf(strict.id), true);
    as(users.approver);
    await body(await routes.links.POST(jsonRequest("/api/links", "POST", { name: "Audited", require_creator: true })));
    await settle();
    const [row] = await adminQuery<{ summary: string; after: { require_creator: boolean } | null }>(
      db.adminUrl,
      `select summary, after from asset_library.audit_log where action = 'upload_link.create' and actor_email = $1 order by occurred_at desc, id desc limit 1`,
      [users.approver.email],
    );
    assert.match(row.summary, /Require who made this: on/);
    assert.deepEqual(row.after, { require_creator: true });
  });

  test("edit turns it on and off, a pause-only edit keeps it, and each change is in Activity", async () => {
    const { id } = await newLink({});
    as(users.approver);
    const on = await body<{ link: { require_creator: boolean } }>(await routes.link.PATCH(jsonRequest(`/api/links/${id}`, "PATCH", { require_creator: true }), params({ id })));
    assert.equal(on.status, 200);
    assert.equal(on.json.link.require_creator, true);
    assert.equal(await requireCreatorOf(id), true);
    as(users.approver);
    await body(await routes.link.PATCH(jsonRequest(`/api/links/${id}`, "PATCH", { active: false }), params({ id })));
    assert.equal(await requireCreatorOf(id), true, "pausing leaves it alone");
    as(users.approver);
    await routes.link.PATCH(jsonRequest(`/api/links/${id}`, "PATCH", { require_creator: false, active: true }), params({ id }));
    await settle();
    assert.equal(await requireCreatorOf(id), false);
    const rows = await adminQuery<{ action: string; summary: string; before: unknown; after: unknown }>(
      db.adminUrl,
      `select action, summary, before, after from asset_library.audit_log where entity_type = 'upload_link' and entity_id = $1 order by occurred_at, id`,
      [id],
    );
    // The last PATCH writes the edit and the reopen in one go, with the same occurred_at, so the
    // order between those two rows is not fixed; edits from separate requests are.
    const last = rows.filter((row) => row.action === "upload_link.edit").at(-1);
    assert.equal(last?.action, "upload_link.edit");
    assert.match(last?.summary ?? "", /Require who made this: off/);
    assert.deepEqual(last?.before, { require_creator: true });
    assert.deepEqual(last?.after, { require_creator: false });
  });

  test("Admin → Links list and detail show it, and the edit form starts from it", async () => {
    const strict = await newLink({ name: "Strict link", require_creator: true });
    as(users.approver);
    setRequestPath("/admin/links");
    const list = await pages.list.default({});
    harness.dropAfter();
    const [listProps] = findProps(list, (props) => Array.isArray(props.links));
    const rows = listProps.links as { id: string; require_creator?: boolean }[];
    assert.equal(rows.find((row) => row.id === strict.id)?.require_creator, true);
    assert.equal(rows.find((row) => row.id === oldLinkId)?.require_creator, false);

    const { LinksList } = load<{ LinksList: (props: { links: unknown[] }) => ReactElement }>("app/components/LinksList.tsx");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppRouterContext } = require("next/dist/shared/lib/app-router-context.shared-runtime") as { AppRouterContext: React.Context<unknown> };
    const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
    const listHtml = renderToStaticMarkup(
      createElement(AppRouterContext.Provider, { value: router }, createElement(LinksList, { links: rows.filter((row) => row.id === strict.id || row.id === oldLinkId) })),
    );
    assert.equal(listHtml.split("Requires who made this").length - 1, 1, "badge on the strict link only");

    for (const [id, expected] of [[strict.id, true], [oldLinkId, false]] as const) {
      as(users.approver);
      setRequestPath(`/admin/links/${id}`);
      const detail = await pages.detail.default({ params: Promise.resolve({ id }) });
      harness.dropAfter();
      const [formProps] = findProps(detail, (props) => Boolean(props.initial) && typeof props.linkId === "string");
      assert.equal((formProps.initial as { require_creator: boolean }).require_creator, expected);
      assert.equal(textOf(detail).includes("Requires who made this"), expected);
      const { LinkForm } = load<{ LinkForm: (props: Record<string, unknown>) => ReactElement }>("app/components/LinkForm.tsx");
      const formHtml = renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router }, createElement(LinkForm, formProps)));
      assert.match(formHtml, /Require who made this/);
      assert.equal(/name="require_creator" checked=""/.test(formHtml), expected);
    }
  });

  test("/u/<token> always shows Who made this?, required or optional by the link", async () => {
    const strict = await newLink({ require_creator: true });
    const { PublicDropForm } = load<{ PublicDropForm: (props: Record<string, unknown>) => ReactElement }>("app/components/PublicDropForm.tsx");
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { AppRouterContext } = require("next/dist/shared/lib/app-router-context.shared-runtime") as { AppRouterContext: React.Context<unknown> };
    const router = { back() {}, forward() {}, refresh() {}, push() {}, replace() {}, prefetch() {} };
    for (const [token, required] of [[strict.token, true], [oldLinkToken, false]] as const) {
      as(null);
      setRequestPath(`/u/${token}`);
      const page = await pages.drop.default({ params: Promise.resolve({ token }) });
      harness.dropAfter();
      const [formProps] = findProps(page, (props) => Boolean(props.link) && Array.isArray(props.linkAssets));
      assert.equal((formProps.link as { require_creator: boolean }).require_creator, required);
      const html = renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: router }, createElement(PublicDropForm, formProps)));
      const input = /<input[^>]*name="creators"[^>]*>/.exec(html)?.[0] ?? "";
      assert.ok(input, "the field is always there");
      assert.equal(/\srequired=""/.test(input), required);
      assert.match(html, required ? /Who made this\? \(required\)/ : /Who made this\? \(optional\)/);
    }
  });

  test("upload: required only when the link says so; off, blank credits the submitter", async () => {
    const strict = await newLink({ name: "Strict", require_creator: true });
    const relaxed = await newLink({ name: "Relaxed drop" });

    // On: blank is refused, however it is sent.
    for (const blank of [{}, { creators: [] }, { creators: [""] }]) {
      const out = await linkUpload(strict.token, { submitter_name: "Jo", ...blank });
      assert.equal(out.status, 400, JSON.stringify(blank));
      assert.match(out.json.error ?? "", /Who made this\?/);
    }
    const missing = await linkUpload(strict.token, { submitter_name: "Jo" });
    assert.equal(missing.json.error, CREATORS_REQUIRED);
    const typed = await linkUpload(strict.token, { submitter_name: "Jo", creators: ["Studio North"] });
    assert.equal(typed.status, 200);
    assert.deepEqual((await creatorsOf(typed.id)).map((c) => [c.name, c.email, c.user_id]), [["Studio North", null, null]]);

    // Off: blank credits the submitter's name and email (the database default, as before PR #120).
    const named = await linkUpload(relaxed.token, { submitter_name: "Jo Visitor", submitter_email: "jo@example.com" });
    assert.equal(named.status, 200, JSON.stringify(named.json));
    assert.deepEqual((await creatorsOf(named.id)).map((c) => [c.name, c.email, c.user_id]), [["Jo Visitor", "jo@example.com", null]]);
    const emptyList = await linkUpload(relaxed.token, { submitter_name: "Sam Sender", creators: [] });
    assert.equal(emptyList.status, 200);
    assert.deepEqual((await creatorsOf(emptyList.id)).map((c) => c.name), ["Sam Sender"]);
    // No name either: the link is credited, never nothing.
    const anonymous = await linkUpload(relaxed.token, {});
    assert.equal(anonymous.status, 200);
    assert.deepEqual((await creatorsOf(anonymous.id)).map((c) => c.name), ["Outside upload: Relaxed drop"]);
    // Off but filled in: kept as typed.
    const filled = await linkUpload(relaxed.token, { submitter_name: "Jo", creators: ["Agency X", "Pat <pat@agency.example>"] });
    assert.equal(filled.status, 200);
    assert.deepEqual((await creatorsOf(filled.id)).map((c) => [c.name, c.email]), [["Agency X", null], ["Pat", "pat@agency.example"]]);
    // Accounts are refused either way.
    for (const token of [strict.token, relaxed.token]) {
      const account = await linkUpload(token, { creators: [{ user_id: users.approver.id }] });
      assert.equal(account.status, 400);
      assert.equal(account.json.error, CREATOR_USER_NOT_ALLOWED);
    }
    // A link made before the migration behaves as off.
    const old = await linkUpload(oldLinkToken, { submitter_name: "Old Friend" });
    assert.equal(old.status, 200);
    assert.deepEqual((await creatorsOf(old.id)).map((c) => c.name), ["Old Friend"]);
    // Every file has at least one Creator.
    const [{ none }] = await adminQuery<{ none: number }>(
      db.adminUrl,
      `select count(*)::int as none from asset_library.assets a where not exists (select 1 from asset_library.asset_creators c where c.asset_id = a.id)`,
    );
    assert.equal(none, 0);
  });

  test("AI tools create_upload_link and update_upload_link save and show it", async () => {
    await setSetting(admin, "ai_connector_enabled", true);
    await admin.query(`insert into asset_library.ai_user_overrides (user_id, max_level) values ($1, 'admin') on conflict (user_id) do nothing`, [users.approver.id]);
    const { createPersonalKey } = load<{ createPersonalKey: (input: { userId: string; name: string; levels: string[]; expiresAt: Date | null }) => Promise<{ token: string }> }>(
      "lib/ai-connections.ts",
    );
    const { token } = await createPersonalKey({ userId: users.approver.id, name: "link creator test", levels: ["read", "contribute", "review"], expiresAt: null });
    const mcp = load<{ POST: Handler }>("app/api/mcp/route.ts");
    const call = async (name: string, args: Record<string, unknown>) => {
      as(null);
      const res = await mcp.POST(
        jsonRequest(
          "/api/mcp",
          "POST",
          { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
          { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" },
        ),
      );
      const text = await res.text();
      await settle();
      const parsed = JSON.parse(text) as { result?: { content?: { text: string }[]; isError?: boolean } };
      assert.ok(!parsed.result?.isError, text);
      return JSON.parse(parsed.result?.content?.[0]?.text ?? "{}") as Record<string, unknown>;
    };
    const confirmed = async (name: string, args: Record<string, unknown>) => {
      const preview = await call(name, args);
      if (preview.status !== "needs_confirmation") return preview;
      return call(name, { ...args, confirm_token: preview.confirm_token });
    };
    const created = (await confirmed("create_upload_link", { name: "AI strict", require_creator: true })) as { link: { id: string; require_creator: boolean } };
    assert.equal(created.link.require_creator, true);
    assert.equal(await requireCreatorOf(created.link.id), true);
    const saved = (await confirmed("update_upload_link", { link_id: created.link.id, require_creator: false })) as { link: { require_creator: boolean } };
    assert.equal(saved.link.require_creator, false);
    assert.equal(await requireCreatorOf(created.link.id), false);
    const [row] = await adminQuery<{ summary: string }>(
      db.adminUrl,
      `select summary from asset_library.audit_log where entity_type = 'upload_link' and entity_id = $1 and action = 'upload_link.edit' order by occurred_at desc, id desc limit 1`,
      [created.link.id],
    );
    assert.match(row.summary, /Require who made this: off/);
  });
});
