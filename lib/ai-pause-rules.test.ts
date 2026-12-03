import assert from "node:assert/strict";
import test from "node:test";
import {
  AI_PAUSE_RETRY_AFTER_S,
  TOKEN_NOT_ALLOWED,
  TOKEN_PAUSED,
  aiFailureHeaders,
  aiFailureShape,
  revokeReasonLabel,
} from "./ai-pause-rules";

test("paused is 503 with Retry-After and never asks the app to sign in again", () => {
  const shape = aiFailureShape("paused");
  assert.deepEqual(shape, { status: 503, code: "temporarily_unavailable", reauth: false, retryAfter: AI_PAUSE_RETRY_AFTER_S });
  const headers = aiFailureHeaders(shape, () => "Bearer x");
  assert.equal(headers["Retry-After"], String(AI_PAUSE_RETRY_AFTER_S));
  assert.equal(headers["WWW-Authenticate"], undefined);
  assert.equal(headers["Cache-Control"], "no-store");
});

test("not allowed right now is 403 with no WWW-Authenticate and no Retry-After", () => {
  const shape = aiFailureShape("not_allowed");
  assert.equal(shape.status, 403);
  const headers = aiFailureHeaders(shape, () => "Bearer x");
  assert.equal(headers["WWW-Authenticate"], undefined);
  assert.equal(headers["Retry-After"], undefined);
});

test("only a dead connection is 401 with WWW-Authenticate", () => {
  const shape = aiFailureShape("invalid");
  assert.deepEqual(shape, { status: 401, code: "invalid_token", reauth: true, retryAfter: null });
  assert.equal(aiFailureHeaders(shape, () => "Bearer resource_metadata=\"x\"")["WWW-Authenticate"], 'Bearer resource_metadata="x"');
});

test("token endpoint answers keep the refresh token: never invalid_grant", () => {
  assert.equal(TOKEN_PAUSED.status, 503);
  assert.equal(TOKEN_PAUSED.error, "temporarily_unavailable");
  assert.equal(TOKEN_PAUSED.headers["Retry-After"], String(AI_PAUSE_RETRY_AFTER_S));
  assert.equal(TOKEN_NOT_ALLOWED.status, 403);
  assert.notEqual(TOKEN_NOT_ALLOWED.error, "invalid_grant");
});

test("revoke reasons read as plain words", () => {
  assert.equal(revokeReasonLabel(null), null);
  assert.equal(revokeReasonLabel(""), null);
  assert.equal(revokeReasonLabel("replaced by reconnect"), "replaced when the app connected again");
  assert.equal(revokeReasonLabel("disconnect everyone"), "an admin disconnected everyone");
  assert.equal(revokeReasonLabel(" something else "), "something else");
});

test("reconnect matches the same app by client_id or by name, case and spaces ignored (Oct 27, item 14)", async () => {
  const { normalizeAiAppName, replacedByReconnect } = await import("./ai-pause-rules");
  assert.equal(normalizeAiAppName("  Cursor  "), "cursor");
  assert.equal(normalizeAiAppName("Claude\t \nDesktop"), "claude desktop");
  assert.equal(normalizeAiAppName(null), "");
  // Cursor registers a new client_id on every reconnect: the name still matches.
  assert.equal(replacedByReconnect({ clientId: "c1", name: "Cursor" }, { clientId: "c2", name: " cursor " }), true);
  assert.equal(replacedByReconnect({ clientId: "c1", name: "Old name" }, { clientId: "c1", name: "New name" }), true, "same client_id");
  assert.equal(replacedByReconnect({ clientId: "c1", name: "Claude" }, { clientId: "c2", name: "Cursor" }), false, "another app");
  assert.equal(replacedByReconnect({ clientId: "c1", name: "Claude Desktop" }, { clientId: "c2", name: "Claude" }), false, "names must match exactly");
  assert.equal(replacedByReconnect({ clientId: "c1", name: "   " }, { clientId: "c2", name: " " }), false, "an empty name never matches");
});
