import assert from "node:assert/strict";
import test from "node:test";
import { batchMessage, connectionMessage, plainGatewayReason, plainModelName } from "./settings-feedback";

test("connection and batch lines stay in plain English", () => {
  assert.equal(plainModelName("anthropic/claude-haiku-5.5"), "Claude Haiku");
  assert.equal(plainModelName("openai/text-embedding-3-small"), "the search model");
  assert.equal(
    connectionMessage({ ok: true, modelId: "anthropic/claude-haiku-5.5", elapsedMs: 1200 }),
    "Connection works (Claude Haiku answered in 1.2 s)",
  );
  assert.equal(
    connectionMessage({ ok: false, modelId: "openai/text-embedding-3-small", elapsedMs: 40, code: "auth" }),
    "Couldn't connect: the AI connection is not set up",
  );
  assert.equal(plainGatewayReason("rate_limited"), "too many requests just now. Wait a minute and try again");
  assert.equal(batchMessage({ analyzed: 10, remaining: 38, failed: 0 }), "Tagged 10 files, 38 left");
  assert.equal(
    batchMessage({ analyzed: 10, remaining: 38, failed: 2 }),
    "Tagged 10 files, 38 left. 2 could not be tagged.",
  );
});
