import assert from "node:assert/strict";
import { test } from "node:test";
import { resolveSiteOrigin } from "./site-origin";

test("site origin uses the configured address or the assets domain", () => {
  assert.equal(resolveSiteOrigin(undefined), "https://assets.autumnlakemarketing.com");
  assert.equal(resolveSiteOrigin(""), "https://assets.autumnlakemarketing.com");
  assert.equal(resolveSiteOrigin(" https://assets.example.com/ "), "https://assets.example.com");
  assert.equal(resolveSiteOrigin("http://localhost:3000"), "http://localhost:3000");
});

test("site origin rejects values that are not an http origin", () => {
  for (const value of ["not a url", "javascript:alert(1)", "https://assets.example.com/path", "https://user:pass@assets.example.com", "https://assets.example.com/?a=1"]) {
    assert.equal(resolveSiteOrigin(value), "https://assets.autumnlakemarketing.com");
  }
});
