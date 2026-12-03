import assert from "node:assert/strict";
import test from "node:test";
import Module from "node:module";
import path from "node:path";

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

test("keyword search SQL is unchanged until match ids replace it", async () => {
  const { buildAssetListFilter } = await import("./assets");
  const keyword = buildAssetListFilter({ q: "picnic", status: ["approved"] });
  assert.match(keyword.where, /lower\(a\.filename\) like \('%' \|\| replace\(replace\(replace\(lower\(\$2\)/);
  assert.equal(keyword.matchParam, null);
  assert.deepEqual(keyword.params[1], "picnic");

  const hybrid = buildAssetListFilter({
    q: "picnic",
    status: ["approved"],
    matchIds: ["11111111-1111-4111-8111-111111111111"],
  });
  assert.equal(hybrid.where.includes("lower($2)"), false);
  assert.match(hybrid.where, /a\.id = any\(\$2::uuid\[\]\)/);
  assert.equal(hybrid.matchParam, 2);

  const empty = buildAssetListFilter({ q: "picnic", matchIds: [] });
  assert.match(empty.where, /false/);
  assert.equal(empty.matchParam, null);
});
