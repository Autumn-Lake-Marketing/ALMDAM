/**
 * Call route handlers, server pages, and AI app (MCP) tools directly in tests, with no browser and
 * no Next server. Test-only.
 *
 * What is real: the handler code, `requireRole` and every permission check, the SQL against the
 * test database (lib/test-support/pg-harness.ts) as `asset_library_app`. What is faked, and only
 * this: the Supabase session lookup (whoever `signInAs` names is signed in, and their role and
 * active flag still come from app_users), Next's request-scoped helpers (`headers`, `cookies`,
 * `after`, `connection`), which need a running Next server, and any module a test passes to
 * `fakeModule` (for example the Cloudinary byte check on upload).
 *
 * Call `installRouteHarness` before loading any app module, then load routes with `require`.
 */

import Module from "node:module";
import path from "node:path";
import { PATHNAME_HEADER } from "../auth-rules";

const ROOT = path.join(__dirname, "..", "..");

/** Replaces one app module (path from the repo root) before anything loads it. */
export function fakeModule(relPath: string, exports: Record<string, unknown>): void {
  const filename = require.resolve(path.join(ROOT, relPath));
  const fake = new Module(filename);
  fake.filename = filename;
  fake.loaded = true;
  fake.exports = exports;
  require.cache[filename] = fake;
}

/** Loads a module from the repo root (after the fakes are in place). */
export function load<T = Record<string, unknown>>(relPath: string): T {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(path.join(ROOT, relPath)) as T;
}

type SignedIn = { id: string; email: string } | null;

export type RouteHarness = {
  /**
   * Who the next calls run as (null: signed out). Their role is read from app_users. `method` is
   * how the session was signed in (Supabase `amr`): "password" unless a test passes an emailed-link
   * method such as "recovery", which may only use the set-password page.
   */
  signInAs(user: SignedIn, options?: { method?: string }): void;
  /** Runs work queued with `after()` (audit rows, notifications) and waits for it. */
  flushAfter(): Promise<void>;
  /** Drops queued `after()` work without running it. */
  dropAfter(): void;
};

let installed: RouteHarness | null = null;

export function installRouteHarness(databaseUrl: string): RouteHarness {
  if (installed) return installed;
  process.env.DATABASE_URL = databaseUrl;
  process.env.DATABASE_SSL = "false";
  process.env.NEXT_PUBLIC_SUPABASE_URL ||= "http://supabase.test";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||= "test-anon-key";
  // next.config.ts turns on experimental.authInterrupts, which Next passes to forbidden() this way.
  process.env.__NEXT_EXPERIMENTAL_AUTH_INTERRUPTS ||= "true";

  let current: SignedIn = null;
  let method = "password";
  const fakeToken = (user: NonNullable<SignedIn>) =>
    ["e30", Buffer.from(JSON.stringify({ sub: user.id, email: user.email, amr: [{ method, timestamp: 0 }] })).toString("base64url"), "sig"].join(".");
  let pathname = "/api/test";
  let queued: (() => unknown)[] = [];

  fakeModule("lib/supabase/server.ts", {
    createSupabaseServerClient: async () => ({
      auth: {
        getSession: async () =>
          current ? { data: { session: { access_token: fakeToken(current) } }, error: null } : { data: { session: null }, error: null },
        getUser: async () =>
          current ? { data: { user: { id: current.id, email: current.email } }, error: null } : { data: { user: null }, error: null },
      },
    }),
  });

  /* eslint-disable @typescript-eslint/no-require-imports */
  const nextHeaders = require("next/headers") as Record<string, unknown>;
  const nextServer = require("next/server") as Record<string, unknown>;
  /* eslint-enable @typescript-eslint/no-require-imports */
  const cookieJar = new Map<string, string>();
  nextHeaders.headers = async () => new Headers({ [PATHNAME_HEADER]: pathname });
  nextHeaders.cookies = async () => ({
    get: (name: string) => (cookieJar.has(name) ? { name, value: cookieJar.get(name) } : undefined),
    getAll: () => [...cookieJar.entries()].map(([name, value]) => ({ name, value })),
    has: (name: string) => cookieJar.has(name),
    set: () => undefined,
    delete: () => undefined,
  });
  nextServer.after = (task: unknown) => {
    queued.push(() => (typeof task === "function" ? (task as () => unknown)() : task));
  };
  nextServer.connection = async () => undefined;

  installed = {
    signInAs(user, options) {
      current = user;
      method = options?.method ?? "password";
    },
    async flushAfter() {
      while (queued.length > 0) {
        const tasks = queued;
        queued = [];
        for (const task of tasks) await task();
        // logAudit schedules through a dynamic import; give it a turn to queue.
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
    },
    dropAfter() {
      queued = [];
    },
  };
  const setPath = (url: string) => {
    pathname = new URL(url, "http://localhost").pathname;
  };
  (installed as RouteHarness & { setPath: typeof setPath }).setPath = setPath;
  return installed;
}

/** Sets the request path `requireRole` sees (API paths answer 401/403 as JSON). */
export function setRequestPath(url: string): void {
  const harness = installed as (RouteHarness & { setPath?: (url: string) => void }) | null;
  harness?.setPath?.(url);
}

export function jsonRequest(url: string, method: string, body?: unknown, headers: Record<string, string> = {}): Request {
  setRequestPath(url);
  return new Request(new URL(url, "http://localhost:3000"), {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

export function params<T extends Record<string, string>>(value: T): { params: Promise<T> } {
  return { params: Promise.resolve(value) };
}
