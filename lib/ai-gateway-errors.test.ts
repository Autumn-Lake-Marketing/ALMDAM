import assert from "node:assert/strict";
import test from "node:test";
import { APICallError, NoObjectGeneratedError } from "ai";
import { classifyGatewayError, gatewayErrorLogLine, isVisionValidationError } from "./ai-gateway-errors";

test("classifyGatewayError maps billing, quota, funds, and ZDR", () => {
  assert.equal(
    classifyGatewayError({ statusCode: 403, responseBody: JSON.stringify({ error: { code: "customer_verification_required" } }) }),
    "billing_required",
  );
  assert.equal(
    classifyGatewayError({ statusCode: 402, responseBody: JSON.stringify({ error: { code: "quota_for_entity_exceeded" } }) }),
    "budget_exceeded",
  );
  assert.equal(
    classifyGatewayError({ statusCode: 402, responseBody: JSON.stringify({ error: { code: "insufficient_funds" } }) }),
    "insufficient_credits",
  );
  assert.equal(classifyGatewayError({ statusCode: 402, message: "payment" }), "insufficient_credits");
  assert.equal(
    classifyGatewayError({
      statusCode: 400,
      type: "no_providers_available",
      responseBody: "zero data retention is not available",
    }),
    "zdr_unavailable",
  );
  assert.equal(classifyGatewayError({ type: "zdr_unavailable", message: "no" }), "zdr_unavailable");
  assert.equal(
    classifyGatewayError({ statusCode: 400, message: "no provider meets the privacy setting" }),
    "zdr_unavailable",
  );
});

test("classifyGatewayError maps auth, model, rate limit, and timeouts", () => {
  const auth = new APICallError({
    message: "bad key",
    url: "https://ai-gateway.vercel.sh/v1/embeddings",
    requestBodyValues: {},
    statusCode: 401,
    responseBody: JSON.stringify({ error: { type: "authentication_error" } }),
  });
  assert.equal(classifyGatewayError(auth), "auth");
  assert.equal(classifyGatewayError({ type: "model_not_found", message: "missing" }), "model_not_found");
  assert.equal(classifyGatewayError({ statusCode: 429, type: "rate_limit_exceeded" }), "rate_limited");
  const timeout = new Error("aborted");
  timeout.name = "TimeoutError";
  assert.equal(classifyGatewayError(timeout), "unavailable");
  assert.equal(classifyGatewayError({ statusCode: 503, message: "down" }), "unavailable");
  assert.equal(classifyGatewayError({ message: "nope" }), "other");
  assert.equal(classifyGatewayError(null), "other");
});

test("gateway logs keep the code and message and drop secrets and images", () => {
  const error = new APICallError({
    message: "fallback",
    url: "https://ai-gateway.vercel.sh/v1/chat/completions",
    requestBodyValues: { image: "data:image/jpeg;base64,AAAA" },
    statusCode: 400,
    responseBody: JSON.stringify({
      error: {
        code: "invalid_request",
        message: "no provider meets the privacy setting bearer sk-secret12345678",
      },
    }),
  });
  const line = gatewayErrorLogLine(error);
  assert.match(line, /^400 invalid_request /);
  assert.match(line, /no provider meets the privacy setting/);
  assert.equal(line.includes("sk-secret"), false);
  assert.equal(line.includes("AAAA"), false);
  assert.equal(line.includes("base64"), false);
});

test("a schema miss is a validation failure and the log skips the reply", () => {
  const error = new NoObjectGeneratedError({
    message: "did not match schema",
    text: "patient name Jane",
    response: { id: "x", timestamp: new Date(), modelId: "anthropic/claude-haiku-5.5" },
    usage: {
      inputTokens: 1,
      inputTokenDetails: { noCacheTokens: 1, cacheReadTokens: undefined, cacheWriteTokens: undefined },
      outputTokens: 1,
      outputTokenDetails: { textTokens: 1, reasoningTokens: undefined },
      totalTokens: 2,
    },
    finishReason: "stop",
  });
  assert.equal(isVisionValidationError(error), true);
  assert.equal(isVisionValidationError(new Error("no output")), true);
  assert.equal(isVisionValidationError(new Error("down")), false);
  assert.equal(gatewayErrorLogLine(error).includes("Jane"), false);
  assert.equal(gatewayErrorLogLine(error), "output failed validation");
});
