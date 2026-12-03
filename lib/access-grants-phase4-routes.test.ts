/**
 * Access grants phase 4, called directly: API routes, server pages, the staff layout, the server
 * action that saves grants, and the AI app (MCP) endpoint, with no UI. Real permission checks and
 * real SQL on a database built from every migration (lib/test-support/pg-harness.ts); only sign-in
 * and Next's request helpers are faked (lib/test-support/route-harness.ts).
 *
 * What these prove:
 *   A1/A2 For every grantable capability, the server checks that control it (pages, routes, the AI
 *         app's tools, search cards and suggestions, the file page) allow it for people who have it
 *         and refuse it, even on a direct request, for people who do not, both ways: a role default
 *         taken away is refused, and a capability given to a role that lacks it is allowed.
 *   A4    Roles are not a ladder: a grant gives exactly one capability (a Viewer with the Review
 *         queue still cannot upload or see Collections; an Approver without Upload still reviews).
 *   A3/A5 Only admins can change grants (the server action refuses everyone else); Guests cannot be
 *         given more; nobody can leave the app without an active admin with full rights; every
 *         change is written to the append-only log with who, whom, what, from, to, and when.
 *   M4    The access stamp the layout renders, and GET /api/account/access, change as soon as the
 *         role or grants change, which is what makes an open tab refresh (AccessWatcher).
 *         Tabs follow capabilities; with no grants every role sees exactly its old tabs.
 *   (Before the migration: lib/access-grants-premigration.test.ts.)
 *
 * Skips unless ALMDAM_TEST_ADMIN_URL points at a disposable Postgres (see pg-harness.ts).
 */

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { Pool } from "pg";
import { adminQuery, applyMigrations, createTestDatabase, dbSkipReason, dropTestDatabase, migrationFiles, type TestDatabase } from "./test-support/pg-harness";
import { installRouteHarness, jsonRequest, load, params, setRequestPath, type RouteHarness } from "./test-support/route-harness";
import { seedAiTag, seedAnalysis, seedAsset, seedTags, seedUser, setSetting, type SeedUser } from "./test-support/seed";
import { CAPABILITIES, CAPABILITY_INFO, roleHasByDefault, type Capability } from "./access-grant-rules";
import type { AppRole } from "./auth-rules";

const skip = dbSkipReason();

type Handler = (request: Request, context?: { params: Promise<Record<string, string>> }) => Promise<Response>;
type PageFn = (props: Record<string, unknown>) => unknown;
type Effect = "add" | "remove";
type Person = SeedUser & { token: string };

const STAFF_ROLES: AppRole[] = ["viewer", "contributor", "approver", "admin"];
const DESCRIPTION = "PHASE4-MARK a quiet courtyard with a red bench";

/** Every staff tab and the capability or role behind it, as before this phase. */
/** The destinations each role reached from the nav before Nov 10, 2026 (tabs then; tabs or Work now). */
const OLD_NAV: { href: string; min: AppRole }[] = [
  { href: "/", min: "guest" },
  { href: "/branding", min: "viewer" },
  { href: "/collections", min: "approver" },
  { href: "/review", min: "approver" },
  { href: "/requests", min: "approver" },
  { href: "/releases", min: "approver" },
  { href: "/admin", min: "admin" },
];
const RANK: Record<AppRole, number> = { guest: 0, viewer: 1, contributor: 2, approver: 3, admin: 4 };

function digestOf(error: unknown): string {
  return String((error as { digest?: unknown })?.digest ?? "");
}

describe("access grants phase 4: direct calls", { skip }, () => {
  let db: TestDatabase;
  let admin: Pool;
  let harness: RouteHarness;
  const ids = {} as Record<string, string>;
  const base = {} as Record<AppRole, Person>;
  let fullAdmin: Person;

  const routes = {} as Record<string, Record<string, Handler>>;
  const pages = {} as Record<string, { default: PageFn }>;
  let layout: { default: (props: { children: unknown }) => Promise<unknown> };
  let saveAction: (prev: unknown, form: FormData) => Promise<{ ok: boolean; message: string }>;
  let updateUserAction: (prev: unknown, form: FormData) => Promise<{ ok: boolean; message: string }>;
  let createPersonalKey: (input: { userId: string; name: string; levels: string[]; expiresAt: Date | null }) => Promise<{ token: string }>;
  let listAssignableUsers: () => Promise<{ email: string }[]>;
  let clearCaches: () => void;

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
      token = (await createPersonalKey({ userId: user.id, name: `t ${label}`, levels: ["read", "contribute", "review", "admin"], expiresAt: null })).token;
    }
    return { ...user, token };
  }

  function as(user: SeedUser | null) {
    harness.signInAs(user ? { id: user.id, email: user.email } : null);
  }

  /** Allowed = anything but 401/403 (the call got past the permission check). */
  async function status(res: Response): Promise<number> {
    harness.dropAfter();
    return res.status;
  }

  /** "allowed" when the page rendered, "forbidden" for 403, "signin" for the sign-in redirect. */
  async function page(name: string, path: string, props: Record<string, unknown> = {}): Promise<"allowed" | "forbidden" | "signin"> {
    setRequestPath(path);
    try {
      await pages[name].default({ params: Promise.resolve({}), searchParams: Promise.resolve({}), ...props });
      harness.dropAfter();
      return "allowed";
    } catch (error) {
      harness.dropAfter();
      const digest = digestOf(error);
      if (digest.includes("403")) return "forbidden";
      if (digest.includes("/login")) return "signin";
      throw error;
    }
  }

  async function toolNames(user: Person): Promise<string[]> {
    const res = await routes.mcp.POST(
      jsonRequest("/api/mcp", "POST", { jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }, {
        authorization: `Bearer ${user.token}`,
        accept: "application/json, text/event-stream",
      }),
    );
    const text = await res.text();
    harness.dropAfter();
    if (res.status !== 200) return [];
    const parsed = JSON.parse(text) as { result?: { tools?: { name: string }[] } };
    return (parsed.result?.tools ?? []).map((tool) => tool.name);
  }

  async function toolCall(user: Person, name: string, args: Record<string, unknown>): Promise<{ refused: boolean; text: string }> {
    const res = await routes.mcp.POST(
      jsonRequest("/api/mcp", "POST", { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, {
        authorization: `Bearer ${user.token}`,
        accept: "application/json, text/event-stream",
      }),
    );
    const text = await res.text();
    harness.dropAfter();
    const parsed = JSON.parse(text) as { result?: { isError?: boolean }; error?: unknown };
    return { refused: Boolean(parsed.error) || parsed.result?.isError === true, text };
  }

  // -------------------------------------------------------------------------------------------
  // One probe list per capability: each returns true when the server let the call through.
  // Every probe is chosen so that "allowed" changes nothing (a 400, 404, or 409 after the check).
  // -------------------------------------------------------------------------------------------

  type Probe = { label: string; allowed: (user: Person) => Promise<boolean> };
  const not403 = (code: number) => code !== 403 && code !== 401;

  const PROBES: Record<Capability, Probe[]> = {
    upload: [
      { label: "Upload page", allowed: async (u) => (as(u), (await page("upload", "/upload")) === "allowed") },
      {
        label: "POST /api/upload/duplicates",
        allowed: async (u) => (as(u), not403(await status(await routes.duplicates.POST(jsonRequest("/api/upload/duplicates", "POST", { hashes: ["0".repeat(64)] }))))),
      },
      { label: "GET /api/dropbox/session", allowed: async (u) => (as(u), not403(await status(await routes.dropboxSession.GET(jsonRequest("/api/dropbox/session", "GET"))))) },
      { label: "AI tool start_upload", allowed: async (u) => (await toolNames(u)).includes("start_upload") },
    ],
    collections: [
      { label: "Collections page", allowed: async (u) => (as(u), (await page("collections", "/collections")) === "allowed") },
      { label: "GET /api/collections", allowed: async (u) => (as(u), not403(await status(await routes.collections.GET(jsonRequest("/api/collections", "GET"))))) },
      {
        label: "GET /api/collections/[id]",
        allowed: async (u) => (as(u), not403(await status(await routes.collection.GET(jsonRequest(`/api/collections/${ids.collection}`, "GET"), params({ id: ids.collection }))))),
      },
      {
        label: "collection card in search",
        allowed: async (u) => {
          as(u);
          const res = await routes.library.GET(jsonRequest("/api/library?q=phasefour", "GET"));
          harness.dropAfter();
          const body = (await res.json()) as { collections: { id: string }[] };
          return body.collections.some((card) => card.id === ids.collection);
        },
      },
      {
        label: "collection name in suggestions",
        allowed: async (u) => {
          clearCaches();
          as(u);
          const res = await routes.suggest.GET(jsonRequest("/api/search/suggest?q=phasefou", "GET"));
          const body = (await res.json()) as { suggestions: string[] };
          return body.suggestions.some((text) => /phasefour campaign/i.test(text));
        },
      },
      { label: "AI tool list_collections", allowed: async (u) => (await toolNames(u)).includes("list_collections") },
    ],
    review_queue: [
      { label: "Review page", allowed: async (u) => (as(u), (await page("review", "/review")) === "allowed") },
      {
        label: "file page of a pending file",
        allowed: async (u) => (as(u), (await page("asset", `/assets/${ids.pending}`, { params: Promise.resolve({ id: ids.pending }) })) === "allowed"),
      },
      {
        label: "PATCH /api/review/[id]",
        allowed: async (u) => (as(u), not403(await status(await routes.review.PATCH(jsonRequest(`/api/review/${ids.pending}`, "PATCH", { action: "bogus" }), params({ id: ids.pending }))))),
      },
      { label: "GET /api/assets?status=any", allowed: async (u) => (as(u), not403(await status(await routes.assets.GET(jsonRequest("/api/assets?status=any", "GET"))))) },
      {
        label: "POST /api/assets/[id]/privacy-checks",
        allowed: async (u) => (as(u), not403(await status(await routes.privacy.POST(jsonRequest(`/api/assets/${ids.pending}/privacy-checks`, "POST", {}), params({ id: ids.pending }))))),
      },
      { label: "AI tool list_review_queue", allowed: async (u) => (await toolNames(u)).includes("list_review_queue") },
    ],
    approve_uploads: [
      {
        label: "approve from PATCH /api/review/[id] (checklist then blocks with 409)",
        allowed: async (u) => {
          as(u);
          const code = await status(await routes.review.PATCH(jsonRequest(`/api/review/${ids.pending}`, "PATCH", { action: "approve" }), params({ id: ids.pending })));
          assert.notEqual(code, 200, "the probe must not approve the file");
          return not403(code);
        },
      },
      {
        label: "bulk approve (POST /api/assets/bulk)",
        allowed: async (u) => {
          as(u);
          const res = await routes.bulk.POST(jsonRequest("/api/assets/bulk", "POST", { action: "approve", ids: [ids.pending] }));
          const code = await status(res);
          if (code === 200) assert.deepEqual(((await res.json()) as { ok: string[] }).ok, [], "the probe must not approve the file");
          return not403(code);
        },
      },
      { label: "AI tool approve_assets", allowed: async (u) => (await toolNames(u)).includes("approve_assets") },
    ],
    requests: [
      { label: "Requests page", allowed: async (u) => (as(u), (await page("requests", "/requests")) === "allowed") },
      {
        label: "PATCH /api/requests/[id]",
        allowed: async (u) => (as(u), not403(await status(await routes.request.PATCH(jsonRequest(`/api/requests/${ids.request}`, "PATCH", { status: "bogus" }), params({ id: ids.request }))))),
      },
      { label: "POST /api/request-links", allowed: async (u) => (as(u), not403(await status(await routes.requestLinks.POST(jsonRequest("/api/request-links", "POST", {}))))) },
      { label: "AI tool fulfill_request", allowed: async (u) => (await toolNames(u)).includes("fulfill_request") },
    ],
    edit_tags: [
      {
        label: "PATCH /api/assets/[id] (Edit labels)",
        allowed: async (u) => (as(u), not403(await status(await routes.asset.PATCH(jsonRequest(`/api/assets/${ids.approved}`, "PATCH", {}), params({ id: ids.approved }))))),
      },
      {
        label: "DELETE /api/assets/[id]/ai-tags",
        allowed: async (u) => (as(u), not403(await status(await routes.aiTags.DELETE(jsonRequest(`/api/assets/${ids.approved}/ai-tags`, "DELETE", { name: "" }), params({ id: ids.approved }))))),
      },
      {
        label: "bulk add_tags",
        allowed: async (u) => (as(u), not403(await status(await routes.bulk.POST(jsonRequest("/api/assets/bulk", "POST", { action: "add_tags", ids: [ids.approved], tags: [] }))))),
      },
      { label: "AI tool add_tags", allowed: async (u) => (await toolNames(u)).includes("add_tags") },
    ],
    ai_description: [
      {
        label: "file page sends the AI description",
        allowed: async (u) => {
          as(u);
          setRequestPath(`/assets/${ids.approved}`);
          const element = (await pages.asset.default({ params: Promise.resolve({ id: ids.approved }), searchParams: Promise.resolve({}) })) as {
            props: { showAiDescription: boolean; aiNote: Promise<{ description: string | null }> };
          };
          const note = await element.props.aiNote;
          harness.dropAfter();
          assert.equal(element.props.showAiDescription, note.description !== null, "the flag and the text agree");
          return note.description === DESCRIPTION;
        },
      },
    ],
  };

  /**
   * Expected result for this person and capability, from the rules the phase sets out. Since the
   * decisions of Oct 25, 2026 (item 9) the Review queue and Approve uploads are never added below
   * Approver: a stored addition is ignored.
   */
  function expected(role: AppRole, grants: Partial<Record<Capability, Effect>>, capability: Capability): boolean {
    const has = (c: Capability) => {
      if (grants[c] === "remove" && roleHasByDefault(role, c)) return false;
      if (grants[c] === "add" && role !== "guest" && !CAPABILITY_INFO[c].defaultRolesOnly) return true;
      return roleHasByDefault(role, c);
    };
    if (capability === "approve_uploads") return has("approve_uploads") && has("review_queue");
    return has(capability);
  }

  async function checkAll(user: Person, role: AppRole, grants: Partial<Record<Capability, Effect>>, capability: Capability) {
    const want = expected(role, grants, capability);
    for (const probe of PROBES[capability]) {
      const got = await probe.allowed(user);
      assert.equal(got, want, `${role} ${JSON.stringify(grants)} — ${probe.label}: expected ${want ? "allowed" : "refused"}`);
    }
  }

  before(async () => {
    db = await createTestDatabase("almdam_t_phase4_access");
    await applyMigrations(db.adminUrl, migrationFiles());
    admin = new Pool({ connectionString: db.adminUrl });

    harness = installRouteHarness(db.appUrl);
    ({ createPersonalKey } = load<{ createPersonalKey: typeof createPersonalKey }>("lib/ai-connections.ts"));
    ({ listAssignableUsers } = load<{ listAssignableUsers: typeof listAssignableUsers }>("lib/asset-requests.ts"));
    await setSetting(admin, "ai_connector_enabled", true);

    for (const role of ["guest", ...STAFF_ROLES] as AppRole[]) base[role] = await person(`base ${role}`, role);
    fullAdmin = base.admin;

    ids.approved = await seedAsset(admin, { filename: "phasefour-bench.jpg", uploadedBy: base.contributor.email });
    await seedTags(admin, ids.approved, ["bench"]);
    await seedAiTag(admin, ids.approved, "chair");
    await seedAnalysis(admin, { assetId: ids.approved, description: DESCRIPTION });
    ids.pending = await seedAsset(admin, { filename: "phasefour-pending.jpg", status: "pending", uploadedBy: base.contributor.email });
    ids.collection = (
      await admin.query<{ id: string }>(`insert into asset_library.collections (name) values ('Phasefour Campaign') returning id::text as id`)
    ).rows[0].id;
    await admin.query(`insert into asset_library.collection_assets (collection_id, asset_id, position) values ($1, $2, 0)`, [ids.collection, ids.approved]);
    ids.request = (
      await admin.query<{ id: string }>(
        `insert into asset_library.asset_requests (title, source, status_token) values ('Phasefour photos', 'staff', $1) returning id::text as id`,
        [randomUUID()],
      )
    ).rows[0].id;

    routes.duplicates = load("app/api/upload/duplicates/route.ts");
    routes.dropboxSession = load("app/api/dropbox/session/route.ts");
    routes.collections = load("app/api/collections/route.ts");
    routes.collection = load("app/api/collections/[id]/route.ts");
    routes.library = load("app/api/library/route.ts");
    routes.suggest = load("app/api/search/suggest/route.ts");
    routes.review = load("app/api/review/[id]/route.ts");
    routes.reviewBulk = load("app/api/review/bulk/route.ts");
    routes.assets = load("app/api/assets/route.ts");
    routes.asset = load("app/api/assets/[id]/route.ts");
    routes.privacy = load("app/api/assets/[id]/privacy-checks/route.ts");
    routes.aiTags = load("app/api/assets/[id]/ai-tags/route.ts");
    routes.bulk = load("app/api/assets/bulk/route.ts");
    routes.request = load("app/api/requests/[id]/route.ts");
    routes.requestLinks = load("app/api/request-links/route.ts");
    routes.creators = load("app/api/creators/route.ts");
    routes.access = load("app/api/account/access/route.ts");
    routes.mcp = load("app/api/mcp/route.ts");
    pages.upload = load("app/(staff)/upload/page.tsx");
    pages.collections = load("app/(staff)/collections/page.tsx");
    pages.review = load("app/(staff)/review/page.tsx");
    pages.requests = load("app/(staff)/requests/page.tsx");
    pages.asset = load("app/(staff)/assets/[id]/page.tsx");
    pages.access = load("app/(staff)/admin/access/page.tsx");
    pages.personAccess = load("app/(staff)/admin/access/[id]/page.tsx");
    layout = load("app/(staff)/layout.tsx");
    ({ saveAccessGrantsAction: saveAction } = load<{ saveAccessGrantsAction: typeof saveAction }>("app/(staff)/admin/access/actions.ts"));
    ({ updateUser: updateUserAction } = load<{ updateUser: typeof updateUserAction }>("app/(staff)/settings/actions.ts"));
    const suggest = load<{ clearSuggestCache: () => void }>("lib/search-suggest.ts");
    clearCaches = () => suggest.clearSuggestCache();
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

  // -------------------------------------------------------------------------------------------
  // A1/A2/A4: every capability, both ways, across roles
  // -------------------------------------------------------------------------------------------

  describe("A2: each capability is enforced on the server, both ways", () => {
    test("with no grants every role keeps exactly its old access (role defaults)", async () => {
      for (const capability of CAPABILITIES) {
        for (const role of ["guest", ...STAFF_ROLES] as AppRole[]) {
          await checkAll(base[role], role, {}, capability);
        }
      }
    });

    for (const capability of CAPABILITIES) {
      test(`${capability}: ${
        CAPABILITY_INFO[capability].defaultRolesOnly ? "a stored addition below Approver is ignored" : "given to each role without it is allowed"
      }; taken from each role with it is refused`, async () => {
        for (const role of STAFF_ROLES) {
          if (roleHasByDefault(role, capability)) {
            const grants = { [capability]: "remove" } as Partial<Record<Capability, Effect>>;
            await checkAll(await person(`${role} minus ${capability}`, role, grants), role, grants, capability);
          } else {
            const grants = (capability === "approve_uploads" ? { approve_uploads: "add", review_queue: "add" } : { [capability]: "add" }) as Partial<
              Record<Capability, Effect>
            >;
            await checkAll(await person(`${role} plus ${capability}`, role, grants), role, grants, capability);
          }
        }
      });
    }

    test("guests cannot be given anything (they stay view-only even with a stored grant)", async () => {
      const grants = Object.fromEntries(CAPABILITIES.map((capability) => [capability, "add"])) as Partial<Record<Capability, Effect>>;
      const guest = await person("guest plus everything", "guest", grants);
      for (const capability of CAPABILITIES) await checkAll(guest, "guest", grants, capability);
    });

    test("Approve uploads without the Review queue approves nothing", async () => {
      const grants: Partial<Record<Capability, Effect>> = { approve_uploads: "add" };
      await checkAll(await person("contributor plus approve only", "contributor", grants), "contributor", grants, "approve_uploads");
      const approver: Partial<Record<Capability, Effect>> = { review_queue: "remove" };
      await checkAll(await person("approver minus queue", "approver", approver), "approver", approver, "approve_uploads");
    });
  });

  describe("A4: roles are not a ladder; a grant gives exactly one thing", () => {
    test("a Viewer given View Collections sees Collections, but still cannot upload, review, approve, or edit tags", async () => {
      const grants: Partial<Record<Capability, Effect>> = { collections: "add" };
      const viewer = await person("viewer collections", "viewer", grants);
      for (const capability of CAPABILITIES) await checkAll(viewer, "viewer", grants, capability);
    });

    test("decisions Oct 25 (item 9): a Viewer or Contributor with an old Review queue grant gets no tab, no queue, and no approving", async () => {
      for (const role of ["viewer", "contributor"] as const) {
        const grants: Partial<Record<Capability, Effect>> = { review_queue: "add", approve_uploads: "add" };
        const old = await person(`${role} old reviewer`, role, grants);
        for (const capability of CAPABILITIES) await checkAll(old, role, grants, capability);
      }
    });

    test("an Approver without Upload still reviews, approves, and sees Collections and Requests", async () => {
      const grants: Partial<Record<Capability, Effect>> = { upload: "remove" };
      const approver = await person("approver no upload", "approver", grants);
      for (const capability of CAPABILITIES) await checkAll(approver, "approver", grants, capability);
    });

    test("a Contributor given Edit tags and See Requests, and an Admin without the AI description", async () => {
      const mixed: Partial<Record<Capability, Effect>> = { edit_tags: "add", requests: "add" };
      const contributor = await person("contributor mixed", "contributor", mixed);
      for (const capability of CAPABILITIES) await checkAll(contributor, "contributor", mixed, capability);
      const quiet: Partial<Record<Capability, Effect>> = { ai_description: "remove", collections: "remove" };
      const adminQuiet = await person("admin quiet", "admin", quiet);
      for (const capability of CAPABILITIES) await checkAll(adminQuiet, "admin", quiet, capability);
    });

    test("a reviewer without Edit tags cannot change labels while reviewing (single and bulk)", async () => {
      const reviewer = await person("approver reviewer no tags", "approver", { edit_tags: "remove" });
      as(reviewer);
      const single = await routes.review.PATCH(
        jsonRequest(`/api/review/${ids.pending}`, "PATCH", { action: "restrict", tags: ["hacked"] }),
        params({ id: ids.pending }),
      );
      assert.equal(await status(single), 403);
      const bulk = await routes.reviewBulk.POST(jsonRequest("/api/review/bulk", "POST", { ids: [ids.pending], tags: ["hacked"] }));
      assert.equal(await status(bulk), 403);
      const { rows } = await admin.query(`select status::text as status from asset_library.assets where id = $1`, [ids.pending]);
      assert.equal(rows[0].status, "pending", "nothing changed");
    });

    test("Creator suggestions follow Upload (or Admin)", async () => {
      const call = async (u: Person) => (as(u), status(await routes.creators.GET(jsonRequest("/api/creators?q=a", "GET"))));
      assert.equal(await call(await person("viewer uploader", "viewer", { upload: "add" })), 200);
      assert.equal(await call(await person("contributor no upload", "contributor", { upload: "remove" })), 403);
      assert.equal(await call(await person("admin no upload", "admin", { upload: "remove" })), 200);
      assert.equal(await call(base.viewer), 403);
    });
  });

  // -------------------------------------------------------------------------------------------
  // Navigation follows the effective capabilities
  // -------------------------------------------------------------------------------------------

  /** The tab row (`items`), the Work menu (`groups`), Upload, and the access stamp the layout renders. */
  async function navOf(user: Person): Promise<{ tabs: string[]; work: string[]; reach: string[]; upload: boolean; stamp: string }> {
    as(user);
    setRequestPath("/");
    const tree = await layout.default({ children: null });
    harness.dropAfter();
    const found = { tabs: [] as string[], work: [] as string[], upload: false, stamp: "" };
    const walk = (node: unknown, depth: number) => {
      if (!node || typeof node !== "object" || depth > 30) return;
      if (Array.isArray(node)) {
        for (const child of node) walk(child, depth + 1);
        return;
      }
      const props = (node as { props?: Record<string, unknown> }).props;
      if (!props) return;
      if (Array.isArray(props.items)) found.tabs = (props.items as { href: string }[]).map((item) => item.href);
      if (Array.isArray(props.groups)) found.work = (props.groups as { links: { href: string }[] }[]).flatMap((group) => group.links.map((link) => link.href));
      if (props.href === "/upload" && String(props.className ?? "").includes("header-upload")) found.upload = true;
      if (typeof props.stamp === "string") found.stamp = props.stamp;
      walk(props.children, depth + 1);
    };
    walk(tree, 0);
    return { ...found, reach: [...found.tabs, ...found.work] };
  }

  describe("navigation", () => {
    test("with no grants each role reaches exactly its old pages (tabs or Work) and Upload button", async () => {
      const TAB_ROW = ["/", "/branding", "/collections"];
      for (const role of ["guest", ...STAFF_ROLES] as AppRole[]) {
        const nav = await navOf(base[role]);
        const old = OLD_NAV.filter((item) => RANK[role] >= RANK[item.min]).map((item) => item.href);
        // Since Nov 10, 2026 the row starts Library, Branding, Collections. Admins reach the rest
        // through Work; everyone else gets the work pages they can open as tabs, and no Work button.
        const row = old.filter((href) => TAB_ROW.includes(href));
        for (const href of old) assert.ok(nav.reach.includes(href), `${role} reaches ${href}`);
        if (role === "admin") {
          assert.deepEqual(nav.tabs, row, role);
          for (const href of ["/review", "/requests", "/releases", "/admin"]) assert.ok(nav.work.includes(href), `admin Work ${href}`);
        } else {
          assert.deepEqual(nav.tabs.slice(0, row.length), row, role);
          assert.deepEqual(nav.work, [], `${role} has no Work button`);
          for (const href of ["/review", "/requests", "/releases"]) {
            assert.equal(nav.tabs.includes(href), old.includes(href), `${role} tab ${href}`);
          }
          assert.equal(nav.tabs.includes("/admin"), false, role);
        }
        assert.equal(nav.upload, RANK[role] >= RANK.contributor, `${role} Upload`);
      }
    });

    test("a granted person sees the tab; one with the default taken away does not", async () => {
      // The Review queue cannot be given below Approver (decisions Oct 25, item 9): no Review tab.
      const viewer = await navOf(await person("nav viewer", "viewer", { collections: "add", review_queue: "add", requests: "add", upload: "add" }));
      assert.deepEqual(viewer.tabs, ["/", "/branding", "/collections", "/requests"]);
      assert.deepEqual(viewer.work, []);
      assert.equal(viewer.upload, true);
      const approver = await navOf(await person("nav approver", "approver", { collections: "remove", review_queue: "remove", requests: "remove", upload: "remove" }));
      assert.deepEqual(approver.tabs, ["/", "/branding", "/releases", "/admin/links"]);
      assert.deepEqual(approver.work, []);
      assert.equal(approver.upload, false);
    });
  });

  // -------------------------------------------------------------------------------------------
  // A3/A5: who may change grants, the admin lock, and the log
  // -------------------------------------------------------------------------------------------

  function grantForm(userId: string, shown: Capability[], on: Capability[]): FormData {
    const form = new FormData();
    form.set("user_id", userId);
    for (const capability of shown) form.append("cap", capability);
    for (const capability of on) form.append("on", capability);
    return form;
  }

  async function rowsFor(userId: string) {
    return adminQuery<{ capability: string; effect: string }>(
      db.adminUrl,
      `select capability, effect from asset_library.user_access_grants where user_id = $1 order by capability`,
      [userId],
    );
  }

  describe("A3: only admins change grants", () => {
    test("the save action refuses every role below Admin, and signed-out callers, without writing anything", async () => {
      const target = await person("target", "viewer");
      for (const role of ["guest", "viewer", "contributor", "approver"] as AppRole[]) {
        as(base[role]);
        setRequestPath(`/admin/access/${target.id}`);
        await assert.rejects(saveAction(null, grantForm(target.id, ["collections"], ["collections"])), (error) => digestOf(error).includes("403"), role);
        // The same call on an API-style path answers with a refusal instead of the 403 page.
        setRequestPath("/api/admin/access");
        const out = await saveAction(null, grantForm(target.id, ["collections"], ["collections"]));
        assert.equal(out.ok, false, role);
      }
      as(null);
      setRequestPath(`/admin/access/${target.id}`);
      await assert.rejects(saveAction(null, grantForm(target.id, ["collections"], ["collections"])), (error) => digestOf(error).includes("/login"));
      assert.deepEqual(await rowsFor(target.id), []);
      const events = await adminQuery(db.adminUrl, `select 1 from asset_library.access_grant_events where target_user_id = $1`, [target.id]);
      assert.equal(events.length, 0);
    });

    test("the Access pages are admin-only", async () => {
      const target = await person("page target", "viewer");
      for (const role of ["guest", "viewer", "contributor", "approver"] as AppRole[]) {
        as(base[role]);
        assert.equal(await page("access", "/admin/access"), "forbidden", role);
        assert.equal(await page("personAccess", `/admin/access/${target.id}`, { params: Promise.resolve({ id: target.id }) }), "forbidden", role);
      }
      as(fullAdmin);
      assert.equal(await page("access", "/admin/access"), "allowed");
      assert.equal(await page("personAccess", `/admin/access/${target.id}`, { params: Promise.resolve({ id: target.id }) }), "allowed");
    });

    test("an admin's save takes effect on the person's next request and is logged (A5)", async () => {
      const target = await person("logged target", "contributor");
      await checkAll(target, "contributor", {}, "collections");
      as(fullAdmin);
      setRequestPath(`/admin/access/${target.id}`);
      const out = await saveAction(null, grantForm(target.id, ["collections", "upload"], ["collections"]));
      assert.equal(out.ok, true, out.message);
      harness.dropAfter();
      assert.deepEqual(await rowsFor(target.id), [
        { capability: "collections", effect: "add" },
        { capability: "upload", effect: "remove" },
      ]);
      await checkAll(target, "contributor", { collections: "add", upload: "remove" }, "collections");
      await checkAll(target, "contributor", { collections: "add", upload: "remove" }, "upload");

      // Back to the role default for upload: the row says "default", nothing is deleted.
      as(fullAdmin);
      setRequestPath(`/admin/access/${target.id}`);
      assert.equal((await saveAction(null, grantForm(target.id, ["upload"], ["upload"]))).ok, true);
      harness.dropAfter();
      assert.deepEqual(await rowsFor(target.id), [
        { capability: "collections", effect: "add" },
        { capability: "upload", effect: "default" },
      ]);
      const events = await adminQuery<Record<string, string>>(
        db.adminUrl,
        `select actor_user_id::text as actor, actor_email, target_user_id::text as target, target_email, target_role,
                capability, previous_effect, effect, (occurred_at is not null)::text as dated
           from asset_library.access_grant_events where target_user_id = $1 order by id`,
        [target.id],
      );
      assert.deepEqual(
        events.map((row) => [row.capability, row.previous_effect, row.effect]),
        [
          ["upload", "default", "remove"],
          ["collections", "default", "add"],
          ["upload", "remove", "default"],
        ],
      );
      for (const row of events) {
        assert.equal(row.actor, fullAdmin.id);
        assert.equal(row.actor_email, fullAdmin.email);
        assert.equal(row.target, target.id);
        assert.equal(row.target_email, target.email);
        assert.equal(row.target_role, "contributor");
        assert.equal(row.dated, "true");
      }
    });

    test("the log is append-only: the app role cannot change or delete it, and neither can anyone else", async () => {
      const appPool = new Pool({ connectionString: db.appUrl });
      try {
        await assert.rejects(appPool.query(`update asset_library.access_grant_events set effect = 'add'`), /permission denied/);
        await assert.rejects(appPool.query(`delete from asset_library.access_grant_events`), /permission denied/);
        await assert.rejects(appPool.query(`delete from asset_library.user_access_grants`), /permission denied/);
      } finally {
        await appPool.end();
      }
      await assert.rejects(admin.query(`update asset_library.access_grant_events set effect = 'add'`), /append-only/);
      await assert.rejects(admin.query(`delete from asset_library.access_grant_events`), /append-only/);
    });

    test("guests cannot be given anything, and nothing a role lacks can be taken away", async () => {
      const guest = await person("guest target", "guest");
      as(fullAdmin);
      setRequestPath(`/admin/access/${guest.id}`);
      const out = await saveAction(null, grantForm(guest.id, ["collections"], ["collections"]));
      assert.equal(out.ok, false);
      assert.match(out.message, /Guests can only browse/);
      assert.deepEqual(await rowsFor(guest.id), []);
    });

    test("nobody can leave the app without an active admin with full rights", async () => {
      // Make the base admin the only full admin: every other active admin loses something.
      const others = await adminQuery<{ id: string }>(
        db.adminUrl,
        `select id::text as id from asset_library.app_users where role = 'admin' and active and id <> $1`,
        [fullAdmin.id],
      );
      for (const row of others) {
        await admin.query(
          `insert into asset_library.user_access_grants (user_id, capability, effect, updated_by_email) values ($1, 'ai_description', 'remove', 'seed@test')
           on conflict (user_id, capability) do update set effect = 'remove'`,
          [row.id],
        );
      }
      const second = await person("second admin", "admin", { ai_description: "remove" });
      as(second);
      setRequestPath(`/admin/access/${fullAdmin.id}`);
      const out = await saveAction(null, grantForm(fullAdmin.id, ["review_queue"], []));
      assert.equal(out.ok, false);
      assert.match(out.message, /At least one active admin must keep every admin right/);
      assert.deepEqual(await rowsFor(fullAdmin.id), []);

      // Demoting or deactivating the last full admin is refused too (Settings → Users).
      for (const [role, active] of [["approver", "true"], ["admin", "false"]] as const) {
        const form = new FormData();
        form.set("id", fullAdmin.id);
        form.set("role", role);
        form.set("active", active);
        setRequestPath("/settings/users");
        const result = await updateUserAction(null, form);
        assert.equal(result.ok, false, `${role} ${active}`);
        assert.match(result.message, /At least one active admin must keep every admin right/);
      }
      const { rows } = await admin.query(`select role::text as role, active from asset_library.app_users where id = $1`, [fullAdmin.id]);
      assert.deepEqual(rows[0], { role: "admin", active: true });

      // Once the second admin has every right again, the first can take something away from themselves.
      as(fullAdmin);
      setRequestPath(`/admin/access/${second.id}`);
      assert.equal((await saveAction(null, grantForm(second.id, ["ai_description"], ["ai_description"]))).ok, true);
      setRequestPath(`/admin/access/${fullAdmin.id}`);
      const self = await saveAction(null, grantForm(fullAdmin.id, ["requests"], []));
      assert.equal(self.ok, true, self.message);
      harness.dropAfter();
      // And the second admin is now the last full admin.
      as(fullAdmin);
      setRequestPath(`/admin/access/${second.id}`);
      assert.equal((await saveAction(null, grantForm(second.id, ["ai_description"], []))).ok, false);
      // Clean up so later tests have a full admin.
      setRequestPath(`/admin/access/${fullAdmin.id}`);
      assert.equal((await saveAction(null, grantForm(fullAdmin.id, ["requests"], ["requests"]))).ok, true);
      harness.dropAfter();
    });

    test("request assignees and notices follow See Requests", async () => {
      const granted = await person("assignee contributor", "contributor", { requests: "add" });
      const revoked = await person("not assignee approver", "approver", { requests: "remove" });
      const emails = (await listAssignableUsers()).map((row) => row.email);
      assert.ok(emails.includes(granted.email));
      assert.ok(!emails.includes(revoked.email));
      assert.ok(emails.includes(base.approver.email));
      assert.ok(!emails.includes(base.contributor.email));
      as(revoked);
      const res = await routes.request.PATCH(jsonRequest(`/api/requests/${ids.request}`, "PATCH", { assignee_email: revoked.email }), params({ id: ids.request }));
      assert.equal(await status(res), 403);
      as(base.approver);
      const assign = await routes.request.PATCH(jsonRequest(`/api/requests/${ids.request}`, "PATCH", { assignee_email: revoked.email }), params({ id: ids.request }));
      assert.equal(await status(assign), 400, "someone without See Requests cannot be assigned");
      const ok = await routes.request.PATCH(jsonRequest(`/api/requests/${ids.request}`, "PATCH", { assignee_email: granted.email }), params({ id: ids.request }));
      assert.equal(await status(ok), 200);
    });

    test("an AI app refuses a taken-away tool with the reason, even when called by name", async () => {
      const approver = await person("ai approver no tags", "approver", { edit_tags: "remove" });
      const out = await toolCall(approver, "add_tags", { asset_ids: [ids.approved], tags: ["nope"] });
      assert.equal(out.refused, true);
      assert.match(out.text, /Edit tags/);
      const { rows } = await admin.query(
        `select count(*)::int as n from asset_library.asset_descriptive_tags adt join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
          where adt.asset_id = $1 and t.name = 'nope'`,
        [ids.approved],
      );
      assert.equal(rows[0].n, 0);
    });
  });

  // -------------------------------------------------------------------------------------------
  // M4: changes reach the person without a reload or sign-out
  // -------------------------------------------------------------------------------------------

  describe("M4: role and grant changes apply on the next navigation", () => {
    async function stampNow(user: Person): Promise<{ status: number; stamp?: string; capabilities?: string[] }> {
      as(user);
      const res = await routes.access.GET(jsonRequest("/api/account/access", "GET"));
      harness.dropAfter();
      if (res.status === 200) assert.equal(res.headers.get("cache-control"), "no-store, private");
      return res.status === 200 ? { status: 200, ...((await res.json()) as { stamp: string; capabilities: string[] }) } : { status: res.status };
    }

    test("the layout's stamp matches GET /api/account/access, and both change when an admin changes grants or the role", async () => {
      const target = await person("m4 target", "viewer");
      const first = await stampNow(target);
      assert.equal(first.status, 200);
      assert.equal((await navOf(target)).stamp, first.stamp, "the layout rendered the same stamp");

      as(fullAdmin);
      setRequestPath(`/admin/access/${target.id}`);
      assert.equal((await saveAction(null, grantForm(target.id, ["collections"], ["collections"]))).ok, true);
      harness.dropAfter();
      const granted = await stampNow(target);
      assert.notEqual(granted.stamp, first.stamp, "a grant changes the stamp");
      assert.ok(granted.capabilities?.includes("collections"));
      assert.equal((await navOf(target)).stamp, granted.stamp);

      const form = new FormData();
      form.set("id", target.id);
      form.set("role", "contributor");
      form.set("active", "true");
      as(fullAdmin);
      setRequestPath("/settings/users");
      assert.equal((await updateUserAction(null, form)).ok, true);
      harness.dropAfter();
      const promoted = await stampNow(target);
      assert.notEqual(promoted.stamp, granted.stamp, "a role change changes the stamp");
      assert.ok(promoted.capabilities?.includes("upload"));

      form.set("active", "false");
      as(fullAdmin);
      setRequestPath("/settings/users");
      assert.equal((await updateUserAction(null, form)).ok, true);
      harness.dropAfter();
      assert.equal((await stampNow(target)).status, 403, "deactivated: the tab refreshes into the sign-in page");
      as(null);
      const signedOut = await routes.access.GET(jsonRequest("/api/account/access", "GET"));
      assert.equal(signedOut.status, 401);
    });
  });
});
