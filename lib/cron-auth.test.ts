import assert from "node:assert/strict";
import test from "node:test";
import Module from "node:module";
import path from "node:path";
import { checkCronAuthorization } from "./cron-auth";

// `tsx --test` does not load scripts/register-server-only.mjs. Stub the marker
// before the route (and photo-releases) is imported.
const moduleWithResolve = Module as unknown as {
  _resolveFilename: (
    request: string,
    parent: NodeJS.Module | null | undefined,
    isMain: boolean,
    options?: object,
  ) => string;
};
const previousResolve = moduleWithResolve._resolveFilename;
moduleWithResolve._resolveFilename = function (request, parent, isMain, options) {
  if (request === "server-only") return path.join(process.cwd(), "scripts/server-only-stub.cjs");
  return previousResolve.call(this, request, parent, isMain, options);
};

type CronGet = (request: Request) => Promise<Response>;

test("checkCronAuthorization fails closed", () => {
  assert.deepEqual(checkCronAuthorization("Bearer abc", undefined), {
    ok: false,
    status: 503,
    error: "CRON_SECRET is not configured.",
  });
  assert.deepEqual(checkCronAuthorization("Bearer abc", "  "), {
    ok: false,
    status: 503,
    error: "CRON_SECRET is not configured.",
  });
  assert.equal(checkCronAuthorization(null, "s3cret").ok, false);
  assert.equal(checkCronAuthorization("s3cret", "s3cret").ok, false);
  assert.equal(checkCronAuthorization("Bearer wrong", "s3cret").ok, false);
  assert.equal(checkCronAuthorization("Bearer s3cret-but-longer", "s3cret").ok, false);
  assert.deepEqual(checkCronAuthorization("Bearer s3cret", "s3cret"), { ok: true });
  assert.deepEqual(checkCronAuthorization("bearer s3cret", "s3cret"), { ok: true });
});

test("cron route returns 401 without the secret and never touches the database", async () => {
  const { GET } = (await import("../app/api/cron/photo-releases/route")) as { GET: CronGet };
  const previous = process.env.CRON_SECRET;
  process.env.CRON_SECRET = "test-secret";
  try {
    const missing = await GET(new Request("http://localhost/api/cron/photo-releases"));
    assert.equal(missing.status, 401);
    const wrong = await GET(
      new Request("http://localhost/api/cron/photo-releases", { headers: { authorization: "Bearer nope" } }),
    );
    assert.equal(wrong.status, 401);
    delete process.env.CRON_SECRET;
    const unset = await GET(
      new Request("http://localhost/api/cron/photo-releases", { headers: { authorization: "Bearer test-secret" } }),
    );
    assert.equal(unset.status, 503);
  } finally {
    if (previous === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = previous;
  }
});
