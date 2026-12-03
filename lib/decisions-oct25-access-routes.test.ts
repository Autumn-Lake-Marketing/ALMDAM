/**
 * Decisions batch of Oct 25, 2026, items 6, 7, and 9, called directly (no browser): Admin → Access
 * actions, the file page, every file-page and bulk-bar route, the review-request routes, the bell,
 * More like this, and the AI app's get_asset, view_asset, and find_similar, with real permission
 * checks and real SQL on a database built from every migration (lib/test-support/pg-harness.ts).
 * Faked: sign-in plumbing, Next's request helpers (lib/test-support/route-harness.ts), and the
 * picture bytes for view_asset (lib/media-fetch.ts).
 *
 * What these prove:
 *   item 6  The role-change confirmation: only admins save; the server works the result out from the
 *           database (lists from the browser that are not on its plan are ignored, a stale page is
 *           refused); the person's effective access afterwards is exactly what was confirmed; one
 *           access_grant_events row per changed capability; the last-admin, last-full-admin, Guest,
 *           and Approver-only safeguards hold.
 *   item 7  For people with and without grants, each file-page button the page sends (props.actions)
 *           and each bulk-bar button is shown exactly when its route lets that person through.
 *   item 9  Per-file review requests: only Approvers and Admins with the Review queue ask; the person
 *           asked gets a bell notice with a Review button; they can open, approve, send back, and
 *           comment on that file only, and see it clean; every other pending file stays refused;
 *           closing (done, withdrawn, or a decision elsewhere) ends access; non-approvers with an old
 *           Review queue grant get no tab or queue; More like this, view_asset, and find_similar
 *           follow the same rule.
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Pool } from "pg";
import sharp from "sharp";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { fakeModule, installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAsset, seedUser, setSetting, type SeedUser } from "./test-support/seed";
import type { AppRole } from "./auth-rules";
import { effectiveCapabilities, type Access, type Capability } from "./access-grant-rules";
import { BULK_ACTIONS, bulkActionAllowed, type BulkAction } from "./bulk-action-rules";
import type { FileActions } from "./file-action-rules";

const skip = dbSkipReason();

type Handler = (request: Request, context?: unknown) => Promise<Response>;
type PageFn = (props: Record<string, unknown>) => Promise<unknown>;
type Effect = "add" | "remove";
type Person = SeedUser & { label: string; grants: Partial<Record<Capability, Effect>>; token: string };
type Notice = { ok: boolean; message: string };

function digestOf(error: unknown): string {
  return String((error as { digest?: unknown })?.digest ?? "");
}

describe("decisions Oct 25: role-change confirmation, buttons follow access, per-file review requests", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const routes = {} as Record<string, Record<string, Handler>>;
  const pages = {} as Record<string, { default: PageFn }>;
  let layout: { default: (props: { children: unknown }) => Promise<unknown> };
  let saveRoleAction: (prev: unknown, form: FormData) => Promise<Notice>;
  let createPersonalKey: (input: { userId: string; name: string; levels: string[]; expiresAt: Date | null }) => Promise<{ token: string }>;
  let BulkActionBar: (props: Record<string, unknown>) => unknown;
  let AccessProvider: (props: { access: Access; children: unknown }) => unknown;
  let fullAdmin: Person;
  const base = {} as Record<"viewer" | "contributor" | "approver" | "admin" | "guest", Person>;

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
      token = (await createPersonalKey({ userId: user.id, name: `oct25 ${label}`, levels: ["read", "contribute", "review", "admin"], expiresAt: null })).token;
    }
    return { ...user, label, grants, token };
  }

  function as(user: SeedUser | null) {
    harness.signInAs(user);
  }

  async function status(res: Response): Promise<number> {
    harness.dropAfter();
    return res.status;
  }

  async function body<T = Record<string, unknown>>(res: Response): Promise<{ status: number; json: T }> {
    const json = (await res.json().catch(() => ({}))) as T;
    harness.dropAfter();
    return { status: res.status, json };
  }

  /** The file page as this person: "forbidden", or the props it sends to the client. */
  async function filePage(user: SeedUser, assetId: string): Promise<"forbidden" | Record<string, unknown>> {
    as(user);
    setRequestPath(`/assets/${assetId}`);
    try {
      const element = (await pages.asset.default({ params: Promise.resolve({ id: assetId }), searchParams: Promise.resolve({}) })) as {
        props: Record<string, unknown>;
      };
      harness.dropAfter();
      return element.props;
    } catch (error) {
      harness.dropAfter();
      if (digestOf(error).includes("403")) return "forbidden";
      throw error;
    }
  }

  async function reviewPage(user: SeedUser): Promise<"allowed" | "forbidden"> {
    as(user);
    setRequestPath("/review");
    try {
      await pages.review.default({ searchParams: Promise.resolve({}) });
      harness.dropAfter();
      return "allowed";
    } catch (error) {
      harness.dropAfter();
      if (digestOf(error).includes("403")) return "forbidden";
      throw error;
    }
  }

  async function navTabs(user: SeedUser): Promise<string[]> {
    as(user);
    setRequestPath("/");
    const tree = await layout.default({ children: null });
    harness.dropAfter();
    let tabs: string[] = [];
    const walk = (node: unknown, depth: number) => {
      if (!node || typeof node !== "object" || depth > 30) return;
      if (Array.isArray(node)) {
        for (const child of node) walk(child, depth + 1);
        return;
      }
      const props = (node as { props?: Record<string, unknown> }).props;
      if (!props) return;
      if (Array.isArray(props.items)) tabs = [...tabs, ...(props.items as { href: string }[]).map((item) => item.href)];
      // The Work menu (Nov 10, 2026: Review, Requests, Releases, and Admin moved there from the tabs).
      if (Array.isArray(props.groups)) tabs = [...tabs, ...(props.groups as { links: { href: string }[] }[]).flatMap((group) => group.links.map((link) => link.href))];
      walk(props.children, depth + 1);
    };
    walk(tree, 0);
    return tabs;
  }

  async function tool(user: Person, name: string, args: Record<string, unknown>): Promise<{ refused: boolean; text: string }> {
    const res = await routes.mcp.POST(
      jsonRequest(
        "/api/mcp",
        "POST",
        { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } },
        { authorization: `Bearer ${user.token}`, accept: "application/json, text/event-stream" },
      ),
    );
    const raw = await res.text();
    harness.dropAfter();
    const parsed = (res.status === 200 ? JSON.parse(raw) : {}) as { result?: { isError?: boolean; content?: { type: string; text?: string }[] }; error?: unknown };
    return {
      refused: res.status !== 200 || Boolean(parsed.error) || parsed.result?.isError === true,
      text: (parsed.result?.content ?? []).map((item) => item.text ?? "").join("\n"),
    };
  }

  const pending = (filename = `pending-${randomUUID().slice(0, 6)}.jpg`) => seedAsset(admin, { filename, status: "pending", uploadedBy: "up@autumnhc.net" });
  const approved = (filename = `approved-${randomUUID().slice(0, 6)}.jpg`) => seedAsset(admin, { filename, uploadedBy: "up@autumnhc.net" });

  before(async () => {
    db = await createTestDatabase("almdam_t_oct25_access");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });
    harness = installRouteHarness(db.appUrl);
    const picture = await sharp({ create: { width: 800, height: 600, channels: 3, background: "#7a9a5c" } }).jpeg().toBuffer();
    fakeModule("lib/media-fetch.ts", {
      fetchMedia: async () => new Response(new Uint8Array(picture), { status: 200, headers: { "content-type": "image/jpeg" } }),
    });
    ({ createPersonalKey } = load<{ createPersonalKey: typeof createPersonalKey }>("lib/ai-connections.ts"));
    await setSetting(admin, "ai_connector_enabled", true);

    routes.review = load("app/api/review/[id]/route.ts");
    routes.requests = load("app/api/review-requests/route.ts");
    routes.request = load("app/api/review-requests/[id]/route.ts");
    routes.privacy = load("app/api/assets/[id]/privacy-checks/route.ts");
    routes.asset = load("app/api/assets/[id]/route.ts");
    routes.aiTags = load("app/api/assets/[id]/ai-tags/route.ts");
    routes.expiry = load("app/api/assets/[id]/expiry/route.ts");
    routes.creators = load("app/api/assets/[id]/creators/route.ts");
    routes.embeds = load("app/api/assets/[id]/embeds/route.ts");
    routes.releaseAssets = load("app/api/releases/[id]/assets/route.ts");
    routes.bulk = load("app/api/assets/bulk/route.ts");
    routes.similar = load("app/api/assets/[id]/similar/route.ts");
    routes.download = load("app/api/assets/[id]/download/route.ts");
    routes.notifications = load("app/api/notifications/route.ts");
    routes.mcp = load("app/api/mcp/route.ts");
    pages.asset = load("app/(staff)/assets/[id]/page.tsx");
    pages.review = load("app/(staff)/review/page.tsx");
    layout = load("app/(staff)/layout.tsx");
    ({ saveRoleAndAccessAction: saveRoleAction } = load<{ saveRoleAndAccessAction: typeof saveRoleAction }>("app/(staff)/admin/access/actions.ts"));
    ({ BulkActionBar } = load<{ BulkActionBar: typeof BulkActionBar }>("app/components/library/BulkActionBar.tsx"));
    ({ AccessProvider } = load<{ AccessProvider: typeof AccessProvider }>("app/components/ui/AccessContext.tsx"));

    fullAdmin = await person("full admin", "admin");
    for (const role of ["viewer", "contributor", "approver", "admin", "guest"] as const) base[role] = await person(`base ${role}`, role);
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

  // ===========================================================================================
  // Item 6
  // ===========================================================================================

  function roleForm(userId: string, input: { role: AppRole; ticked?: Capability[]; keep?: string[]; decline?: string[]; before?: string[] }): FormData {
    const form = new FormData();
    form.set("user_id", userId);
    form.set("role", input.role);
    if (input.ticked) {
      form.set("ticked_shown", "1");
      for (const capability of input.ticked) form.append("cap_on", capability);
    }
    for (const capability of input.keep ?? []) form.append("keep", capability);
    for (const capability of input.decline ?? []) form.append("decline", capability);
    if (input.before) {
      form.set("before_shown", "1");
      for (const capability of input.before) form.append("before", capability);
    }
    return form;
  }

  async function stateOf(userId: string): Promise<{ role: AppRole; capabilities: Capability[]; events: [string, string, string, string][] }> {
    const [user] = await adminQuery<{ role: AppRole }>(db.adminUrl, `select role::text as role from asset_library.app_users where id = $1`, [userId]);
    const rows = await adminQuery<{ capability: string; effect: string }>(
      db.adminUrl,
      `select capability, effect from asset_library.user_access_grants where user_id = $1`,
      [userId],
    );
    const events = await adminQuery<{ capability: string; previous_effect: string; effect: string; target_role: string }>(
      db.adminUrl,
      `select capability, previous_effect, effect, target_role from asset_library.access_grant_events where target_user_id = $1 order by id`,
      [userId],
    );
    return {
      role: user.role,
      capabilities: effectiveCapabilities(user.role, rows),
      events: events.map((row) => [row.capability, row.previous_effect, row.effect, row.target_role]),
    };
  }

  async function saveAs(actor: SeedUser, target: SeedUser, input: Parameters<typeof roleForm>[1]): Promise<Notice> {
    as(actor);
    setRequestPath("/api/admin/access");
    const out = await saveRoleAction(null, roleForm(target.id, input));
    harness.dropAfter();
    return out;
  }

  describe("item 6: role change with confirmation", () => {
    test("only admins can save; nothing is written for anyone else", async () => {
      const target = await person("item6 target", "approver");
      for (const actor of [base.viewer, base.contributor, base.approver, base.guest]) {
        const out = await saveAs(actor, target, { role: "viewer" });
        assert.equal(out.ok, false, actor.label);
        as(actor);
        setRequestPath(`/admin/access/${target.id}`);
        await assert.rejects(saveRoleAction(null, roleForm(target.id, { role: "viewer" })), (error) => digestOf(error).includes("403"));
        harness.dropAfter();
      }
      as(null);
      setRequestPath(`/admin/access/${target.id}`);
      await assert.rejects(saveRoleAction(null, roleForm(target.id, { role: "viewer" })), (error) => digestOf(error).includes("/login"));
      const state = await stateOf(target.id);
      assert.equal(state.role, "approver");
      assert.deepEqual(state.events, []);
    });

    test("Approver → Contributor keeping View Collections: access afterwards matches the ticks, one event per change", async () => {
      const target = await person("item6 demote", "approver");
      const out = await saveAs(fullAdmin, target, {
        role: "contributor",
        ticked: ["upload"],
        // Collections kept; the Review queue cannot be kept below Approver (ignored).
        keep: ["collections", "review_queue"],
        // An Approver's defaults (See AI descriptions is one since Oct 27, 2026, item 3).
        before: ["upload", "collections", "review_queue", "approve_uploads", "requests", "edit_tags", "ai_description"],
      });
      assert.equal(out.ok, true, out.message);
      const state = await stateOf(target.id);
      assert.equal(state.role, "contributor");
      assert.deepEqual(state.capabilities, ["upload", "collections"]);
      assert.deepEqual(state.events, [["collections", "default", "add", "contributor"]]);
    });

    test("Viewer → Approver without See Requests: unticked gains are not given", async () => {
      const target = await person("item6 promote", "viewer");
      const out = await saveAs(fullAdmin, target, { role: "approver", decline: ["requests"], before: [] });
      assert.equal(out.ok, true, out.message);
      const state = await stateOf(target.id);
      assert.equal(state.role, "approver");
      assert.deepEqual(state.capabilities, ["upload", "collections", "review_queue", "approve_uploads", "edit_tags", "ai_description"]);
      assert.deepEqual(state.events, [["requests", "default", "remove", "approver"]]);
    });

    test("lists from the browser are not trusted: off-plan keeps and ticks are ignored, and old grants are cleared", async () => {
      const target = await person("item6 untrusted", "contributor", { review_queue: "add" });
      const out = await saveAs(fullAdmin, target, {
        role: "viewer",
        ticked: ["review_queue", "approve_uploads", "ai_description"],
        keep: ["ai_description", "requests"],
      });
      assert.equal(out.ok, true, out.message);
      const state = await stateOf(target.id);
      assert.equal(state.role, "viewer");
      // ai_description was ticked (an addition a Viewer may get); the Review queue cannot be.
      assert.deepEqual(state.capabilities, ["ai_description"]);
      assert.deepEqual(
        state.events.map(([capability, from, to]) => `${capability}:${from}->${to}`).sort(),
        ["ai_description:default->add", "review_queue:add->default"],
        "the old Review queue row goes back to default, logged",
      );
    });

    test("a page that is out of date is refused, not applied", async () => {
      const target = await person("item6 stale", "contributor");
      const out = await saveAs(fullAdmin, target, { role: "viewer", before: ["upload", "collections"] });
      assert.equal(out.ok, false);
      assert.match(out.message, /changed since you opened the page/);
      assert.equal((await stateOf(target.id)).role, "contributor");
    });

    test("safeguards: Guests get nothing, the Guest role switch, the last active admin, and the last full admin", async () => {
      const toGuest = await person("item6 to guest", "contributor");
      assert.equal((await saveAs(fullAdmin, toGuest, { role: "guest", keep: ["upload"] })).ok, true);
      assert.deepEqual((await stateOf(toGuest.id)).capabilities, []);
      await setSetting(admin, "guest_role_enabled", false);
      const noGuest = await person("item6 no guest", "viewer");
      const refused = await saveAs(fullAdmin, noGuest, { role: "guest" });
      assert.equal(refused.ok, false);
      assert.match(refused.message, /Guest role is turned off/);
      await setSetting(admin, "guest_role_enabled", true);

      // Make fullAdmin the only full admin: every other active admin loses a right.
      const others = await adminQuery<{ id: string }>(db.adminUrl, `select id::text as id from asset_library.app_users where role = 'admin' and active and id <> $1`, [fullAdmin.id]);
      for (const row of others) {
        await admin.query(
          `insert into asset_library.user_access_grants (user_id, capability, effect, updated_by_email) values ($1, 'ai_description', 'remove', 'seed@test')
           on conflict (user_id, capability) do update set effect = 'remove'`,
          [row.id],
        );
      }
      // base.admin is one of those others: an active admin without every right.
      const second = base.admin;
      for (const input of [{ role: "approver" as const }, { role: "admin" as const, ticked: ["upload", "collections"] as Capability[] }]) {
        const out = await saveAs(second, fullAdmin, input);
        assert.equal(out.ok, false, JSON.stringify(input));
        assert.match(out.message, /At least one active admin must keep every admin right/);
      }
      assert.equal((await stateOf(fullAdmin.id)).role, "admin");
      assert.deepEqual((await stateOf(fullAdmin.id)).events, []);
      for (const row of others) {
        await admin.query(`update asset_library.user_access_grants set effect = 'default' where user_id = $1 and capability = 'ai_description'`, [row.id]);
      }

      // The last active admin cannot demote themselves.
      await admin.query(`update asset_library.app_users set active = false where role = 'admin' and id <> $1`, [fullAdmin.id]);
      try {
        const out = await saveAs(fullAdmin, fullAdmin, { role: "approver" });
        assert.equal(out.ok, false);
        assert.match(out.message, /last active admin/);
        assert.equal((await stateOf(fullAdmin.id)).role, "admin");
      } finally {
        await admin.query(`update asset_library.app_users set active = true where role = 'admin'`);
      }
    });
  });

  // ===========================================================================================
  // Item 7
  // ===========================================================================================

  describe("item 7: buttons follow real access", () => {
    let people: Person[] = [];
    let release = "";

    before(async () => {
      people = [
        base.viewer,
        base.contributor,
        await person("contributor + Edit tags", "contributor", { edit_tags: "add" }),
        await person("contributor + old queue grant", "contributor", { review_queue: "add", approve_uploads: "add" }),
        base.approver,
        await person("approver - Approve uploads", "approver", { approve_uploads: "remove" }),
        await person("approver - Review queue", "approver", { review_queue: "remove" }),
        await person("approver - Edit tags", "approver", { edit_tags: "remove" }),
        base.admin,
      ];
      release = (
        await admin.query<{ id: string }>(
          `insert into asset_library.photo_releases (facility_id, signed_on, scopes, created_by)
           values (null, current_date, '{internal}', 'seed@test') returning id::text as id`,
        )
      ).rows[0].id;
    });

    /** Whether the route let this person through (anything but 401/403). */
    const through = (code: number) => code !== 401 && code !== 403;

    async function probe(user: Person, action: keyof FileActions): Promise<boolean | null> {
      as(user);
      switch (action) {
        case "approve": {
          // Pending file: allowed people reach the privacy checklist gate (409); others get 403.
          const id = await pending();
          setRequestPath(`/api/review/${id}`);
          return through(await status(await routes.review.PATCH(jsonRequest(`/api/review/${id}`, "PATCH", { action: "approve" }), params({ id }))));
        }
        case "reject": {
          const id = await pending();
          setRequestPath(`/api/review/${id}`);
          // No reason: allowed people get 400, others 403.
          return through(await status(await routes.review.PATCH(jsonRequest(`/api/review/${id}`, "PATCH", { action: "reject" }), params({ id }))));
        }
        case "restrict": {
          const id = await approved();
          setRequestPath(`/api/review/${id}`);
          return through(await status(await routes.review.PATCH(jsonRequest(`/api/review/${id}`, "PATCH", { action: "restrict" }), params({ id }))));
        }
        case "lift": {
          const id = await seedAsset(admin, { status: "restricted" });
          setRequestPath(`/api/review/${id}`);
          return through(await status(await routes.review.PATCH(jsonRequest(`/api/review/${id}`, "PATCH", { action: "unrestrict" }), params({ id }))));
        }
        case "editLabels": {
          const id = await approved();
          setRequestPath(`/api/assets/${id}`);
          return through(await status(await routes.asset.PATCH(jsonRequest(`/api/assets/${id}`, "PATCH", { tags: ["x"] }), params({ id }))));
        }
        case "removeAiTag": {
          const id = await approved();
          setRequestPath(`/api/assets/${id}/ai-tags`);
          return through(await status(await routes.aiTags.DELETE(jsonRequest(`/api/assets/${id}/ai-tags`, "DELETE", { name: "none" }), params({ id }))));
        }
        case "rerunAiTags": {
          // A file type that is not tagged answers 400 after the permission check (no AI call).
          const id = await seedAsset(admin, { filename: "notes.docx", mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" });
          setRequestPath(`/api/assets/${id}/ai-tags`);
          return through(await status(await routes.aiTags.POST(jsonRequest(`/api/assets/${id}/ai-tags`, "POST"), params({ id }))));
        }
        case "setExpiry": {
          const id = await approved();
          setRequestPath(`/api/assets/${id}/expiry`);
          return through(await status(await routes.expiry.POST(jsonRequest(`/api/assets/${id}/expiry`, "POST", { expires_on: "not a date" }), params({ id }))));
        }
        case "archive": {
          const id = await approved();
          setRequestPath("/api/assets/bulk");
          return through(await status(await routes.bulk.POST(jsonRequest("/api/assets/bulk", "POST", { action: "archive", ids: [id] }))));
        }
        case "editCreators": {
          const id = await approved();
          setRequestPath(`/api/assets/${id}/creators`);
          return through(await status(await routes.creators.PATCH(jsonRequest(`/api/assets/${id}/creators`, "PATCH", { creators: [] }), params({ id }))));
        }
        case "linkRelease": {
          const id = await approved();
          setRequestPath(`/api/releases/${release}/assets`);
          return through(
            await status(await routes.releaseAssets.POST(jsonRequest(`/api/releases/${release}/assets`, "POST", { asset_id: id }), params({ id: release }))),
          );
        }
        case "embed": {
          const id = await approved();
          setRequestPath(`/api/assets/${id}/embeds`);
          return through(await status(await routes.embeds.POST(jsonRequest(`/api/assets/${id}/embeds`, "POST", { preset: "web-large" }), params({ id }))));
        }
        case "askForReview": {
          const id = await pending();
          setRequestPath("/api/review-requests");
          return through(await status(await routes.requests.POST(jsonRequest("/api/review-requests", "POST", { asset_id: id }))));
        }
        case "download": {
          // A file waiting for review: downloads need the Review queue (the person asked does not download).
          const id = await pending();
          setRequestPath(`/api/assets/${id}/download`);
          // This route answers "Not found" (404) for a file the person may not download, so it does not say it exists.
          const code = await status(await routes.download.GET(jsonRequest(`/api/assets/${id}/download?preset=original`, "GET"), params({ id })));
          return through(code) && code !== 404;
        }
        case "privacyChecklist": {
          const id = await pending();
          setRequestPath(`/api/assets/${id}/privacy-checks`);
          return through(await status(await routes.privacy.POST(jsonRequest(`/api/assets/${id}/privacy-checks`, "POST", { item: "nope" }), params({ id }))));
        }
        default:
          return null;
      }
    }

    test("each file-page button the page sends is shown exactly when its route lets the person through", async () => {
      const checked: (keyof FileActions)[] = [
        "approve",
        "reject",
        "restrict",
        "lift",
        "editLabels",
        "removeAiTag",
        "rerunAiTags",
        "setExpiry",
        "archive",
        "editCreators",
        "linkRelease",
        "embed",
        "askForReview",
        "privacyChecklist",
        "download",
      ];
      for (const user of people) {
        // The page's own decision, on a pending, an approved, and a restricted file.
        const files: Record<string, string> = {
          pending: await pending(),
          approved: await approved(),
          restricted: await seedAsset(admin, { status: "restricted" }),
        };
        const shown = {} as Record<string, FileActions>;
        for (const [kind, id] of Object.entries(files)) {
          const props = await filePage(user, id);
          if (props === "forbidden") {
            assert.equal(kind, "pending", `${user.label}: only a pending file may be refused`);
            continue;
          }
          shown[kind] = props.actions as FileActions;
        }
        const pageSays = (action: keyof FileActions): boolean => {
          if (action === "approve" || action === "reject" || action === "askForReview" || action === "privacyChecklist" || action === "download") {
            return Boolean(shown.pending?.[action]);
          }
          if (action === "lift") return Boolean(shown.restricted?.lift);
          return Boolean(shown.approved?.[action]);
        };
        for (const action of checked) {
          const server = await probe(user, action);
          assert.equal(pageSays(action), server, `${user.label} — ${action}: page ${pageSays(action)}, route ${server}`);
        }
      }
      // The examples from the brief.
      const approverNoApprove = people.find((p) => p.label === "approver - Approve uploads")!;
      const p = await filePage(approverNoApprove, await pending());
      assert.notEqual(p, "forbidden");
      assert.equal((p as { actions: FileActions }).actions.approve, false);
      const contributorTags = people.find((p2) => p2.label === "contributor + Edit tags")!;
      const q = await filePage(contributorTags, await approved());
      assert.equal((q as { actions: FileActions }).actions.editLabels, true);
    });

    test("the bulk bar shows each action exactly when POST /api/assets/bulk lets the person through", async () => {
      const LABEL: Record<BulkAction, string> = {
        add_tags: "Add tags",
        remove_tags: "Remove tags",
        add_to_collection: "Add to collection",
        approve: ">Approve<",
        archive: ">Archive<",
        ai_tags: "Re-run AI tags",
        download: "Download ZIP",
        set_expiry: "Set expiry",
      };
      for (const user of [...people, base.guest]) {
        const access: Access = { role: user.role, capabilities: effectiveCapabilities(user.role, Object.entries(user.grants).map(([capability, effect]) => ({ capability, effect: effect as string }))) };
        const html = renderToStaticMarkup(
          createElement(
            AccessProvider as never,
            { access } as never,
            createElement(BulkActionBar as never, {
              count: 2,
              role: user.role,
              presets: [{ slug: "original", name: "Original", format: "original" }],
              collections: [{ id: "c", name: "C" }],
              busy: false,
              error: null,
              result: null,
              names: new Map(),
              onClear() {},
              onAddTags() {},
              onRemoveTags() {},
              onCollection() {},
              onApprove() {},
              onArchive() {},
              onAiTags() {},
              onDownload() {},
              onSetExpiry() {},
            } as never),
          ),
        );
        for (const action of BULK_ACTIONS) {
          as(user);
          setRequestPath("/api/assets/bulk");
          // No ids: a person let through gets 400 (ids are required), anyone else 401/403.
          const code = await status(await routes.bulk.POST(jsonRequest("/api/assets/bulk", "POST", { action, ids: [] })));
          const server = through(code);
          assert.equal(bulkActionAllowed(access, action), server, `${user.label} — ${action}: rule vs route (${code})`);
          assert.equal(html.includes(LABEL[action]), server, `${user.label} — ${action}: bar vs route`);
        }
      }
    });
  });

  // ===========================================================================================
  // Item 9
  // ===========================================================================================

  describe("item 9: per-file review requests", () => {
    let reviewer: Person;
    let viewerReviewer: Person;
    let oldGrant: Person;
    const files = {} as Record<string, string>;

    async function ask(actor: SeedUser, assetId: string, reviewerId: string, message?: string) {
      as(actor);
      setRequestPath("/api/review-requests");
      return body<{ request?: { id: string }; error?: string }>(
        await routes.requests.POST(jsonRequest("/api/review-requests", "POST", { asset_id: assetId, reviewer_user_id: reviewerId, message })),
      );
    }

    async function act(actor: SeedUser, requestId: string, payload: Record<string, unknown>) {
      as(actor);
      setRequestPath(`/api/review-requests/${requestId}`);
      return body<{ error?: string; request?: { status: string; outcome: string | null } }>(
        await routes.request.POST(jsonRequest(`/api/review-requests/${requestId}`, "POST", payload), params({ id: requestId })),
      );
    }

    async function similar(user: SeedUser, id: string): Promise<number> {
      as(user);
      setRequestPath(`/api/assets/${id}/similar`);
      return status(await routes.similar.GET(jsonRequest(`/api/assets/${id}/similar`, "GET"), params({ id })));
    }

    before(async () => {
      reviewer = await person("item9 contributor", "contributor");
      viewerReviewer = await person("item9 viewer", "viewer");
      oldGrant = await person("item9 old grant", "contributor", { review_queue: "add", approve_uploads: "add" });
      for (const name of ["asked", "other", "reject", "withdraw", "done", "elsewhere", "viewerFile"]) files[name] = await pending(`${name}-file.jpg`);
    });

    test("only Approvers and Admins with the Review queue can ask, and only for files waiting for review", async () => {
      for (const actor of [base.viewer, base.contributor, oldGrant, await person("approver - queue", "approver", { review_queue: "remove" })]) {
        assert.equal((await ask(actor, files.asked, reviewer.id)).status, 403, actor.label);
      }
      assert.equal((await ask(base.approver, files.asked, base.guest.id)).status, 400, "guests cannot be asked");
      assert.equal((await ask(base.approver, files.asked, base.approver.id)).status, 400, "not yourself");
      assert.equal((await ask(base.approver, await approved(), reviewer.id)).status, 409, "approved files are not reviewed");
      const created = await ask(base.approver, files.asked, reviewer.id, "Is the logo right?");
      assert.equal(created.status, 201, created.json.error);
      assert.equal((await ask(base.admin, files.asked, reviewer.id)).status, 409, "one open request per file and person");
    });

    test("the person asked gets a bell notice with a Review link to that file", async () => {
      as(reviewer);
      setRequestPath("/api/notifications");
      const res = await routes.notifications.GET(jsonRequest("/api/notifications", "GET"));
      const json = (await res.json()) as { items?: { kind: string; link_path: string; title: string }[] };
      harness.dropAfter();
      const item = (json.items ?? []).find((row) => row.kind === "review_request");
      assert.ok(item, "a review_request notice");
      assert.match(item.link_path, new RegExp(`^/assets/${files.asked}\\?review=`));
      assert.match(item.title, /asked to review/);
    });

    test("they open only that file, see it clean, and get no Review tab or queue", async () => {
      const page = await filePage(reviewer, files.asked);
      assert.notEqual(page, "forbidden");
      const props = page as { actions: FileActions; asset: { media: { original: string } } };
      assert.equal(props.actions.approve && props.actions.reject && props.actions.viaReviewRequest, true);
      assert.equal(props.actions.download, false, "they see the file but do not download it");
      as(reviewer);
      setRequestPath(`/api/assets/${files.asked}/download`);
      assert.equal(await status(await routes.download.GET(jsonRequest(`/api/assets/${files.asked}/download?preset=original`, "GET"), params({ id: files.asked }))), 404);
      assert.notEqual(props.asset.media.original, "", "the clean picture (not the reviewing watermark)");
      assert.equal(await filePage(reviewer, files.other), "forbidden", "another pending file stays refused");
      assert.equal(await reviewPage(reviewer), "forbidden");
      assert.ok(!(await navTabs(reviewer)).includes("/review"));
      as(reviewer);
      setRequestPath(`/api/review/${files.asked}`);
      assert.equal(await status(await routes.review.PATCH(jsonRequest(`/api/review/${files.asked}`, "PATCH", { action: "approve" }), params({ id: files.asked }))), 403, "not through the Review queue");
    });

    test("More like this, get_asset, view_asset, and find_similar follow the same rule", async () => {
      assert.equal(await similar(reviewer, files.asked), 200);
      assert.equal(await similar(reviewer, files.other), 404);
      for (const name of ["get_asset", "view_asset", "find_similar"]) {
        assert.equal((await tool(reviewer, name, { asset_id: files.asked })).refused, false, `${name} on the asked file`);
        assert.equal((await tool(reviewer, name, { asset_id: files.other })).refused, true, `${name} on another pending file`);
      }
    });

    test("non-approvers with an old Review queue grant get no tab, no queue, and no pending files", async () => {
      assert.ok(!(await navTabs(oldGrant)).includes("/review"));
      assert.equal(await reviewPage(oldGrant), "forbidden");
      assert.equal(await filePage(oldGrant, files.other), "forbidden");
      as(oldGrant);
      setRequestPath(`/api/review/${files.other}`);
      assert.equal(await status(await routes.review.PATCH(jsonRequest(`/api/review/${files.other}`, "PATCH", { action: "reject", rejection_reason: "x" }), params({ id: files.other }))), 403);
      assert.equal((await tool(oldGrant, "view_asset", { asset_id: files.other })).refused, true);
      assert.equal(await similar(oldGrant, files.other), 404);
    });

    test("they comment, answer the checklist for that file, and approve it; the request closes", async () => {
      const [{ id: requestId }] = await adminQuery<{ id: string }>(
        db.adminUrl,
        `select id::text as id from asset_library.review_requests where asset_id = $1 and reviewer_user_id = $2`,
        [files.asked, reviewer.id],
      );
      const stranger = await person("item9 stranger", "contributor");
      assert.equal((await act(stranger, requestId, { action: "comment", text: "hi" })).status, 404, "no part in it");
      assert.equal((await act(reviewer, requestId, { action: "withdraw" })).status, 403, "the reviewer cannot withdraw");
      const commented = await act(reviewer, requestId, { action: "comment", text: "The logo looks stretched." });
      assert.equal(commented.status, 200, commented.json.error);
      const blocked = await act(reviewer, requestId, { action: "approve" });
      assert.equal(blocked.status, 409, "the privacy checklist gate applies");
      // The checklist for this one file is open to them; not for another file.
      as(reviewer);
      setRequestPath(`/api/assets/${files.other}/privacy-checks`);
      assert.equal(
        await status(await routes.privacy.POST(jsonRequest(`/api/assets/${files.other}/privacy-checks`, "POST", { item: "contains_people", checked: false }), params({ id: files.other }))),
        403,
      );
      setRequestPath(`/api/assets/${files.asked}/privacy-checks`);
      assert.equal(
        await status(await routes.privacy.POST(jsonRequest(`/api/assets/${files.asked}/privacy-checks`, "POST", { item: "contains_people", checked: false }), params({ id: files.asked }))),
        200,
      );
      const done = await act(reviewer, requestId, { action: "approve" });
      assert.equal(done.status, 200, done.json.error);
      assert.equal(done.json.request?.status, "done");
      assert.equal(done.json.request?.outcome, "approved");
      const [file] = await adminQuery<{ status: string; approved_by: string }>(db.adminUrl, `select status::text as status, approved_by from asset_library.assets where id = $1`, [files.asked]);
      assert.deepEqual(file, { status: "approved", approved_by: reviewer.email });
      const comments = await adminQuery<{ author_email: string }>(db.adminUrl, `select author_email from asset_library.review_request_comments where request_id = $1`, [requestId]);
      assert.deepEqual(comments.map((row) => row.author_email), [reviewer.email]);
      assert.equal((await act(reviewer, requestId, { action: "comment", text: "again" })).status, 409, "closed");
    });

    test("a Viewer asked can send the file back with a reason", async () => {
      const created = await ask(base.admin, files.reject, viewerReviewer.id);
      assert.equal(created.status, 201);
      const id = created.json.request!.id;
      assert.equal((await act(viewerReviewer, id, { action: "reject" })).status, 400, "a reason is required");
      const sent = await act(viewerReviewer, id, { action: "reject", reason: "Wrong facility" });
      assert.equal(sent.status, 200, sent.json.error);
      assert.equal(sent.json.request?.outcome, "rejected");
      const [file] = await adminQuery<{ status: string; rejection_reason: string }>(db.adminUrl, `select status::text as status, rejection_reason from asset_library.assets where id = $1`, [files.reject]);
      assert.deepEqual(file, { status: "rejected", rejection_reason: "Wrong facility" });
      assert.equal(await filePage(viewerReviewer, files.reject), "forbidden", "the request closed, so the sent-back file is refused again");
    });

    test("withdrawing, marking done, and a decision in Review all end the person's access", async () => {
      const cases: [string, (requestId: string) => Promise<void>, string][] = [
        ["withdraw", async (id) => void assert.equal((await act(base.approver, id, { action: "withdraw" })).status, 200), "withdrawn"],
        ["done", async (id) => void assert.equal((await act(base.admin, id, { action: "done" })).status, 200), "marked_done"],
        [
          "elsewhere",
          async () => {
            as(base.approver);
            setRequestPath(`/api/review/${files.elsewhere}`);
            const code = await status(
              await routes.review.PATCH(jsonRequest(`/api/review/${files.elsewhere}`, "PATCH", { action: "reject", rejection_reason: "Not ours" }), params({ id: files.elsewhere })),
            );
            assert.equal(code, 200);
          },
          "decided_elsewhere",
        ],
      ];
      for (const [name, close, outcome] of cases) {
        const created = await ask(base.approver, files[name], reviewer.id);
        assert.equal(created.status, 201, name);
        assert.notEqual(await filePage(reviewer, files[name]), "forbidden", `${name}: open while asked`);
        assert.equal((await tool(reviewer, "view_asset", { asset_id: files[name] })).refused, false, `${name}: view_asset while asked`);
        await close(created.json.request!.id);
        const [row] = await adminQuery<{ status: string; outcome: string }>(db.adminUrl, `select status, outcome from asset_library.review_requests where id = $1`, [created.json.request!.id]);
        assert.equal(row.outcome, outcome, name);
        assert.notEqual(row.status, "open");
        assert.equal(await filePage(reviewer, files[name]), "forbidden", `${name}: closed, so refused`);
        assert.equal((await tool(reviewer, "view_asset", { asset_id: files[name] })).refused, true, `${name}: view_asset refused`);
        assert.equal(await similar(reviewer, files[name]), 404, `${name}: More like this refused`);
      }
    });

    test("approvers' Review tab and queue are unchanged", async () => {
      assert.equal(await reviewPage(base.approver), "allowed");
      assert.ok((await navTabs(base.approver)).includes("/review"));
      assert.notEqual(await filePage(base.approver, files.other), "forbidden");
    });
  });
});
