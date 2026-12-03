import assert from "node:assert/strict";
import test from "node:test";
import { friendlyDbMessage } from "./pg-errors";

test("settings database errors stay friendly", () => {
  assert.match(friendlyDbMessage({ code: "42501" }), /permission/i);
  assert.match(friendlyDbMessage({ code: "42703" }), /migration/i);
  assert.match(friendlyDbMessage({ code: "23505" }), /already in use/i);
  assert.equal(friendlyDbMessage(new Error("password=secret")), "Could not save that change. Try again.");
  assert.equal(friendlyDbMessage(new Error("password=secret")).includes("secret"), false);
});
