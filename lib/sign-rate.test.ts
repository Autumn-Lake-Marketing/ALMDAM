import assert from "node:assert/strict";
import { test } from "node:test";
import { SIGN_MAX_PER_WINDOW, SIGN_WINDOW_MS, signRateLimited } from "./sign-rate";

test("signRateLimited allows the cap, refuses the next, and resets after the window", () => {
  const store = new Map();
  const t0 = 1_000_000;
  for (let i = 0; i < SIGN_MAX_PER_WINDOW; i++) assert.equal(signRateLimited("k", t0 + i, store), false);
  assert.equal(signRateLimited("k", t0 + SIGN_MAX_PER_WINDOW, store), true);
  assert.equal(signRateLimited("other", t0, store), false);
  assert.equal(signRateLimited("k", t0 + SIGN_WINDOW_MS, store), false);
});
