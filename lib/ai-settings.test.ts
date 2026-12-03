import assert from "node:assert/strict";
import test from "node:test";
import {
  DEFAULT_AI_SETTINGS,
  DEFAULT_EMBEDDING_MODEL,
  DEFAULT_VISION_MODEL,
  EMBEDDING_DIMENSIONS,
  VISION_FALLBACK_MODEL,
  aiSettingsFromRows,
  anthropicVisionOptions,
  describeGatewayStatus,
  visionTaggedBy,
  isModelId,
  parseModelSetting,
  zeroDataRetentionFor,
} from "./ai-settings";

test("model ids accept provider/model and reject anything else", () => {
  assert.equal(isModelId("openai/gpt-5.4-mini"), true);
  assert.equal(isModelId("anthropic/claude-haiku-5.5"), true);
  assert.equal(isModelId("openai/text-embedding-3-small"), true);
  assert.equal(isModelId("gpt-5.4-mini"), false);
  assert.equal(isModelId("OpenAI/gpt"), false);
  assert.equal(isModelId(""), false);
  assert.equal(parseModelSetting("not a model", DEFAULT_VISION_MODEL), DEFAULT_VISION_MODEL);
  assert.equal(parseModelSetting('"openai/gpt-5.4-mini"', DEFAULT_VISION_MODEL), "openai/gpt-5.4-mini");
});

test("missing settings use the checked defaults", () => {
  assert.equal(DEFAULT_VISION_MODEL, "anthropic/claude-haiku-5.5");
  assert.equal(VISION_FALLBACK_MODEL, "anthropic/claude-sonnet-5.5");
  assert.equal(DEFAULT_EMBEDDING_MODEL, "openai/text-embedding-3-small");
  assert.equal(EMBEDDING_DIMENSIONS, 1536);
  assert.equal(DEFAULT_AI_SETTINGS.visionModel, DEFAULT_VISION_MODEL);
  assert.equal(DEFAULT_AI_SETTINGS.embeddingModel, DEFAULT_EMBEDDING_MODEL);
  assert.equal(DEFAULT_AI_SETTINGS.requireZdr, true);
  assert.equal(DEFAULT_AI_SETTINGS.skipCoreVariants, true);
  const parsed = aiSettingsFromRows([
    { key: "ai_require_zdr", value: false },
    { key: "ai_vision_model", value: "other/model" },
  ]);
  assert.equal(parsed.requireZdr, false);
  assert.equal(parsed.visionModel, "other/model");
  assert.equal(parsed.embeddingModel, DEFAULT_EMBEDDING_MODEL);
});

test("gateway status prefers not configured, then billing copy", () => {
  const now = new Date("2026-10-06T12:00:00.000Z");
  assert.equal(
    describeGatewayStatus({
      credentials: false,
      now,
      lastSuccessAt: null,
      lastErrorCode: "auth",
      lastErrorAt: now.toISOString(),
      pausedUntil: null,
    }).headline,
    "Not configured",
  );
  const billing = describeGatewayStatus({
    credentials: true,
    now,
    lastSuccessAt: null,
    lastErrorCode: "billing_required",
    lastErrorAt: now.toISOString(),
    pausedUntil: "2026-10-06T12:15:00.000Z",
  });
  assert.equal(billing.headline, "AI Gateway needs billing turned on in Vercel");
  assert.match(billing.detail ?? "", /keyword search/);
  assert.equal(billing.showDashboardLink, true);
  const credits = describeGatewayStatus({
    credentials: true,
    now,
    lastSuccessAt: null,
    lastErrorCode: "insufficient_credits",
    lastErrorAt: now.toISOString(),
    pausedUntil: null,
  });
  assert.equal(credits.headline, "AI Gateway needs billing turned on in Vercel");
  const budget = describeGatewayStatus({
    credentials: true,
    now,
    lastSuccessAt: null,
    lastErrorCode: "budget_exceeded",
    lastErrorAt: now.toISOString(),
    pausedUntil: null,
  });
  assert.equal(budget.headline, "AI Gateway budget reached");
  const privacy = describeGatewayStatus({
    credentials: true,
    now,
    lastSuccessAt: null,
    lastErrorCode: "zdr_unavailable",
    lastErrorAt: now.toISOString(),
    pausedUntil: null,
  });
  assert.equal(
    privacy.headline,
    "The AI service refused the request: no provider meets the privacy setting",
  );
});

test("Haiku vision options stay low effort with thinking off", () => {
  const options = anthropicVisionOptions();
  assert.deepEqual(options, { effort: "low", thinking: { type: "disabled" } });
  assert.equal("temperature" in options, false);
  assert.equal("topP" in options, false);
  assert.equal("topK" in options, false);
  assert.equal("budgetTokens" in options, false);
  const sonnet = anthropicVisionOptions(VISION_FALLBACK_MODEL);
  assert.deepEqual(sonnet, { effort: "low" });
  assert.equal("thinking" in sonnet, false);
  assert.equal("temperature" in sonnet, false);
});

test("the AI tab names the model that read the image", () => {
  assert.equal(visionTaggedBy(DEFAULT_VISION_MODEL), "Tagged by Claude Haiku");
  assert.equal(visionTaggedBy(VISION_FALLBACK_MODEL), "Tagged by Claude Sonnet");
  assert.equal(visionTaggedBy("other/model"), "Tagged by the image model");
  assert.equal(visionTaggedBy(null), null);
});

test("image analysis always uses zero data retention; text follows the setting", () => {
  const cases: Array<[Parameters<typeof zeroDataRetentionFor>[0], boolean, boolean]> = [
    ["vision", true, true],
    ["vision", false, true],
    ["embed", true, true],
    ["embed", false, false],
    ["search", true, true],
    ["search", false, false],
  ];
  for (const [kind, setting, expected] of cases) {
    assert.equal(zeroDataRetentionFor(kind, setting), expected, `${kind} with setting ${setting}`);
  }
});
