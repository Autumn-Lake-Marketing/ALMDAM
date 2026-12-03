import assert from "node:assert/strict";
import test from "node:test";
import { buildPathRootHeader } from "./dropbox-path-root";

test("buildPathRootHeader team root differs from home", () => {
  const header = buildPathRootHeader({ root_namespace_id: "7", home_namespace_id: "2" });
  assert.equal(header, JSON.stringify({ ".tag": "root", root: "7" }));
});

test("buildPathRootHeader personal account sends no header", () => {
  assert.equal(
    buildPathRootHeader({ root_namespace_id: "123", home_namespace_id: "123" }),
    null,
  );
});

test("buildPathRootHeader missing root_info sends no header", () => {
  assert.equal(buildPathRootHeader(null), null);
  assert.equal(buildPathRootHeader(undefined), null);
  assert.equal(buildPathRootHeader({}), null);
  assert.equal(buildPathRootHeader({ root_namespace_id: "7" }), null);
});
