import "server-only";

import { embed, embedMany, generateText, jsonSchema, Output } from "ai";
import { ANALYSIS_PROMPT, visionNeedsStrongerModel } from "./ai-analysis-rules";
import {
  classifyGatewayError,
  gatewayErrorLogLine,
  isVisionValidationError,
  pausesGateway,
  type GatewayErrorCode,
} from "./ai-gateway-errors";
import {
  anthropicVisionOptions,
  EMBEDDING_DIMENSIONS,
  VISION_FALLBACK_MODEL,
  zeroDataRetentionFor,
} from "./ai-settings";
import { db } from "./db";
import { isMissingRelation } from "./pg-errors";

export { classifyGatewayError, pausesGateway, type GatewayErrorCode } from "./ai-gateway-errors";

const ANALYSIS_TIMEOUT_MS = 45_000;
const SEARCH_TIMEOUT_MS = 1_500;
/**
 * Room for the reading's answer. `visible_text` is verbatim, so the two page pictures of a
 * text-heavy PDF (or a busy screenshot) ran past the old 1,500 tokens: the answer was cut, failed
 * to parse, failed again on the stronger model, and the file got no AI tags (Oct 29, 2026, item 3).
 */
const OUTPUT_TOKEN_CAP = 4_000;

export type VisionAnalysis = {
  visible_text: string;
  description: string;
  keywords: string[];
  confidence: "low" | "medium" | "high";
  phi: {
    categories: string[];
    reasons: string[];
    confidence: "low" | "medium" | "high";
  };
};

const analysisSchema = jsonSchema<VisionAnalysis>({
  type: "object",
  additionalProperties: false,
  required: ["visible_text", "description", "keywords", "confidence", "phi"],
  properties: {
    visible_text: { type: "string" },
    description: { type: "string" },
    // No maxItems: one keyword too many must not throw the whole reading away; the app keeps 15.
    keywords: { type: "array", items: { type: "string" } },
    confidence: { type: "string", enum: ["low", "medium", "high"] },
    phi: {
      type: "object",
      additionalProperties: false,
      required: ["categories", "reasons", "confidence"],
      properties: {
        categories: { type: "array", items: { type: "string" } },
        reasons: { type: "array", items: { type: "string" } },
        confidence: { type: "string", enum: ["low", "medium", "high"] },
      },
    },
  },
});

export type GatewaySnapshot = {
  paused: boolean;
  pausedUntil: string | null;
  lastSuccessAt: string | null;
  lastErrorCode: string | null;
  lastErrorAt: string | null;
};

/**
 * API key override, or a Vercel OIDC token fetched at request time.
 * Deployed functions do not receive VERCEL_OIDC_TOKEN in process.env.
 * The token is never logged.
 */
export async function gatewayCredentialsPresent(): Promise<boolean> {
  if (process.env.AI_GATEWAY_API_KEY?.trim()) return true;
  if (process.env.VERCEL_OIDC_TOKEN?.trim()) return true;
  try {
    const { getVercelOidcToken } = await import("@vercel/oidc");
    const token = await getVercelOidcToken();
    if (!token) return false;
    process.env.VERCEL_OIDC_TOKEN = token;
    return true;
  } catch {
    return false;
  }
}

function warnAi(label: string, code: GatewayErrorCode, error?: unknown): void {
  const detail = error == null ? "" : ` ${gatewayErrorLogLine(error)}`;
  console.warn(`[ai] ${label}: ${code}${detail}`);
}

export async function readGatewayStatus(): Promise<GatewaySnapshot> {
  const empty: GatewaySnapshot = {
    paused: false,
    pausedUntil: null,
    lastSuccessAt: null,
    lastErrorCode: null,
    lastErrorAt: null,
  };
  try {
    const { rows } = await db().query<{
      paused_until: string | null;
      last_success_at: string | null;
      last_error_code: string | null;
      last_error_at: string | null;
      paused: boolean;
    }>(
      `select paused_until::text as paused_until,
              last_success_at::text as last_success_at,
              last_error_code,
              last_error_at::text as last_error_at,
              (paused_until is not null and paused_until > now()) as paused
         from asset_library.ai_gateway_status
        where id = 1`,
    );
    const row = rows[0];
    if (!row) return empty;
    return {
      paused: row.paused,
      pausedUntil: row.paused_until,
      lastSuccessAt: row.last_success_at,
      lastErrorCode: row.last_error_code,
      lastErrorAt: row.last_error_at,
    };
  } catch (error) {
    if (isMissingRelation(error)) return empty;
    throw error;
  }
}

export async function recordGatewayResult(code: GatewayErrorCode | null): Promise<void> {
  try {
    if (!code) {
      await db().query(
        `update asset_library.ai_gateway_status
            set last_success_at = now(),
                last_error_code = null,
                paused_until = null,
                updated_at = now()
          where id = 1`,
      );
      return;
    }
    await db().query(
      `update asset_library.ai_gateway_status
          set last_error_code = $1,
              last_error_at = now(),
              paused_until = case
                when $2::boolean then now() + interval '15 minutes'
                else paused_until
              end,
              updated_at = now()
        where id = 1`,
      [code, pausesGateway(code)],
    );
  } catch (error) {
    if (isMissingRelation(error)) return;
    throw error;
  }
}

/** Image analysis ("ocr-phi") always sends zero data retention; text calls follow the setting. */
function gatewayOptions(requireZdr: boolean, feature: "ocr-phi" | "embed" | "search") {
  return {
    gateway: {
      zeroDataRetention: zeroDataRetentionFor(feature === "ocr-phi" ? "vision" : feature, requireZdr),
      tags: ["app:almdam", `feature:${feature}`],
    },
  };
}

async function blockedCode(): Promise<GatewayErrorCode | null> {
  if (!(await gatewayCredentialsPresent())) return "auth";
  const status = await readGatewayStatus();
  if (!status.paused) return null;
  const code = status.lastErrorCode;
  if (
    code === "billing_required" ||
    code === "insufficient_credits" ||
    code === "budget_exceeded" ||
    code === "auth" ||
    code === "zdr_unavailable"
  ) {
    return code;
  }
  return "unavailable";
}

async function finish(label: string, error: unknown): Promise<GatewayErrorCode> {
  const code = classifyGatewayError(error);
  warnAi(label, code, error);
  await recordGatewayResult(code);
  return code;
}

type VisionCall =
  | { ok: true; value: VisionAnalysis }
  | { ok: false; invalid: true }
  | { ok: false; invalid: false; code: GatewayErrorCode };

async function callVision(input: {
  label: string;
  model: string;
  /** Ignored: image analysis always uses zero data retention. */
  requireZdr?: boolean;
  images: Uint8Array[];
  /** A PDF's text and what to do with it (Oct 27, 2026, item 10); sent after the pictures. */
  documentText?: { instruction: string; text: string } | null;
}): Promise<VisionCall> {
  const blocked = await blockedCode();
  if (blocked) {
    warnAi(input.label, blocked);
    return { ok: false, invalid: false, code: blocked };
  }
  try {
    const { output } = await generateText({
      model: input.model,
      maxOutputTokens: OUTPUT_TOKEN_CAP,
      maxRetries: 1,
      abortSignal: AbortSignal.timeout(ANALYSIS_TIMEOUT_MS),
      providerOptions: {
        ...gatewayOptions(true, "ocr-phi"),
        anthropic: anthropicVisionOptions(input.model),
      },
      output: Output.object({ schema: analysisSchema }),
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: ANALYSIS_PROMPT },
            ...input.images.map((image) => ({ type: "image" as const, image, mediaType: "image/jpeg" })),
            ...(input.documentText
              ? [{ type: "text" as const, text: `${input.documentText.instruction}\n\n${input.documentText.text}` }]
              : []),
          ],
        },
      ],
    });
    if (!output) {
      warnAi(input.label, "other", new Error("no output"));
      return { ok: false, invalid: true };
    }
    return { ok: true, value: output };
  } catch (error) {
    if (isVisionValidationError(error)) {
      warnAi(input.label, "other", error);
      return { ok: false, invalid: true };
    }
    return { ok: false, invalid: false, code: await finish(input.label, error) };
  }
}

export async function analyzeImages(input: {
  label: string;
  model: string;
  /** Ignored: image analysis always uses zero data retention, whatever `ai_require_zdr` says. */
  requireZdr?: boolean;
  images: Uint8Array[];
  /** A PDF's text, so the description covers every page (item 10). */
  documentText?: { instruction: string; text: string } | null;
}): Promise<{ ok: true; value: VisionAnalysis; model: string } | { ok: false; code: GatewayErrorCode }> {
  const primary = await callVision(input);
  const retry =
    input.model !== VISION_FALLBACK_MODEL &&
    (primary.ok ? visionNeedsStrongerModel({ valid: true, confidence: primary.value.confidence }) : primary.invalid);
  if (retry) {
    console.warn(`[ai] ${input.label}: reading again`);
    const second = await callVision({ ...input, model: VISION_FALLBACK_MODEL, label: `${input.label}:fallback` });
    if (second.ok) {
      await recordGatewayResult(null);
      return { ok: true, value: second.value, model: VISION_FALLBACK_MODEL };
    }
    if (primary.ok) {
      await recordGatewayResult(null);
      return { ok: true, value: primary.value, model: input.model };
    }
    if (!second.invalid) return { ok: false, code: second.code };
    return { ok: false, code: await finish(`${input.label}:fallback`, new Error("no output")) };
  }
  if (primary.ok) {
    await recordGatewayResult(null);
    return { ok: true, value: primary.value, model: input.model };
  }
  if (primary.invalid) return { ok: false, code: await finish(input.label, new Error("no output")) };
  return { ok: false, code: primary.code };
}

export async function embedTexts(input: {
  label: string;
  model: string;
  requireZdr: boolean;
  values: string[];
  feature: "embed" | "search";
  timeoutMs: number;
}): Promise<{ ok: true; vectors: number[][] } | { ok: false; code: GatewayErrorCode | "embedding_dimension_mismatch" }> {
  if (input.values.length === 0) return { ok: true, vectors: [] };
  const blocked = await blockedCode();
  if (blocked) {
    warnAi(input.label, blocked);
    return { ok: false, code: blocked };
  }
  try {
    const { embeddings } = await embedMany({
      model: input.model,
      values: input.values,
      maxRetries: 1,
      abortSignal: AbortSignal.timeout(input.timeoutMs),
      providerOptions: gatewayOptions(input.requireZdr, input.feature),
    });
    for (const vector of embeddings) {
      if (vector.length !== EMBEDDING_DIMENSIONS) {
        console.warn(`[ai] ${input.label}: embedding_dimension_mismatch`);
        return { ok: false, code: "embedding_dimension_mismatch" };
      }
    }
    await recordGatewayResult(null);
    return { ok: true, vectors: embeddings };
  } catch (error) {
    return { ok: false, code: await finish(input.label, error) };
  }
}

/** One short embed. Bypasses the pause so an admin can recheck after fixing billing. */
export async function testGatewayEmbed(input: {
  model: string;
  requireZdr: boolean;
}): Promise<{ ok: true } | { ok: false; code: GatewayErrorCode | "embedding_dimension_mismatch" }> {
  if (!(await gatewayCredentialsPresent())) {
    warnAi("test", "auth");
    await recordGatewayResult("auth");
    return { ok: false, code: "auth" };
  }
  try {
    const { embedding } = await embed({
      model: input.model,
      value: "almdam",
      maxRetries: 1,
      abortSignal: AbortSignal.timeout(ANALYSIS_TIMEOUT_MS),
      providerOptions: gatewayOptions(input.requireZdr, "embed"),
    });
    if (embedding.length !== EMBEDDING_DIMENSIONS) {
      console.warn("[ai] test: embedding_dimension_mismatch");
      return { ok: false, code: "embedding_dimension_mismatch" };
    }
    await recordGatewayResult(null);
    return { ok: true };
  } catch (error) {
    return { ok: false, code: await finish("test", error) };
  }
}

export async function embedSearchQuery(input: {
  model: string;
  requireZdr: boolean;
  value: string;
}): Promise<{ ok: true; vector: number[] } | { ok: false; code: GatewayErrorCode | "embedding_dimension_mismatch" }> {
  const blocked = await blockedCode();
  if (blocked) {
    warnAi("search", blocked);
    return { ok: false, code: blocked };
  }
  try {
    const { embedding } = await embed({
      model: input.model,
      value: input.value,
      maxRetries: 1,
      abortSignal: AbortSignal.timeout(SEARCH_TIMEOUT_MS),
      providerOptions: gatewayOptions(input.requireZdr, "search"),
    });
    if (embedding.length !== EMBEDDING_DIMENSIONS) {
      console.warn("[ai] search: embedding_dimension_mismatch");
      return { ok: false, code: "embedding_dimension_mismatch" };
    }
    await recordGatewayResult(null);
    return { ok: true, vector: embedding };
  } catch (error) {
    return { ok: false, code: await finish("search", error) };
  }
}
