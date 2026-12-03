/**
 * AI model ids and non-toggle settings. Feature toggles live in feature-flags.ts.
 * Model id strings are the defaults checked against the AI Gateway catalog.
 */

import { readBooleanSetting, readStringSetting } from "./feature-flags";

/** Image reading. Confirmed on the AI Gateway catalog as anthropic/claude-haiku-5.5. */
export const DEFAULT_VISION_MODEL = "anthropic/claude-haiku-5.5";
/** One retry when Haiku is unsure. Confirmed on the AI Gateway catalog as anthropic/claude-sonnet-5.5. */
export const VISION_FALLBACK_MODEL = "anthropic/claude-sonnet-5.5";
/** Smart search. 1536 dimensions; do not change without a new embedding column. */
export const DEFAULT_EMBEDDING_MODEL = "openai/text-embedding-3-small";
export const EMBEDDING_DIMENSIONS = 1536;

/**
 * Haiku 5.5 rejects temperature, top_p, top_k, a thinking token budget, and an assistant prefill.
 * Effort stays low and thinking stays off.
 * Sonnet 5.5 has no thinking off switch (effort only). Sending one makes the request fail, so that model gets effort low and nothing else.
 */
export function anthropicVisionOptions(model: string = DEFAULT_VISION_MODEL): { effort: "low"; thinking?: { type: "disabled" } } {
  if (model === VISION_FALLBACK_MODEL) return { effort: "low" };
  return { effort: "low", thinking: { type: "disabled" } };
}

/** Plain label for the model that wrote the image reading. Null when nothing is stored. */
export function visionTaggedBy(model: string | null | undefined): string | null {
  if (!model) return null;
  if (model === DEFAULT_VISION_MODEL) return "Tagged by Claude Haiku";
  if (model === VISION_FALLBACK_MODEL) return "Tagged by Claude Sonnet";
  return "Tagged by the image model";
}

/** provider/model. Dots are allowed in the model segment (claude-haiku-5.5). */
export const MODEL_ID_RE = /^[a-z0-9-]+\/[a-z0-9][a-z0-9.\-]*$/;

export const AI_SETTING_KEYS = [
  "ai_require_zdr",
  "ai_skip_core_variants",
  "ai_vision_model",
  "ai_embedding_model",
] as const;

export type AiSettingKey = (typeof AI_SETTING_KEYS)[number];

export type AiSettings = {
  requireZdr: boolean;
  skipCoreVariants: boolean;
  visionModel: string;
  embeddingModel: string;
};

export function isAiSettingKey(value: string): value is AiSettingKey {
  return (AI_SETTING_KEYS as readonly string[]).includes(value);
}

export function isModelId(value: string): boolean {
  return MODEL_ID_RE.test(value);
}

/** Invalid or missing model ids fall back to the default. They are never stored as empty. */
export function parseModelSetting(value: unknown, fallback: string): string {
  const text = readStringSetting(value)?.trim() ?? "";
  return text && isModelId(text) ? text : fallback;
}

export type AiCallKind = "vision" | "embed" | "search";

/**
 * Zero data retention for one AI Gateway call. Image analysis (resident photos)
 * always requires it, whatever `ai_require_zdr` says. Embeddings and search
 * text follow the setting.
 */
export function zeroDataRetentionFor(kind: AiCallKind, requireZdrSetting: boolean): boolean {
  if (kind === "vision") return true;
  return requireZdrSetting;
}

export function aiSettingsFromRows(rows: readonly { key: string; value: unknown }[]): AiSettings {
  const byKey = new Map(rows.map((row) => [row.key, row.value]));
  return {
    requireZdr: readBooleanSetting(byKey.get("ai_require_zdr"), true),
    skipCoreVariants: readBooleanSetting(byKey.get("ai_skip_core_variants"), true),
    visionModel: parseModelSetting(byKey.get("ai_vision_model"), DEFAULT_VISION_MODEL),
    embeddingModel: parseModelSetting(byKey.get("ai_embedding_model"), DEFAULT_EMBEDDING_MODEL),
  };
}

export const DEFAULT_AI_SETTINGS: AiSettings = aiSettingsFromRows([]);

export type GatewayStatusInput = {
  credentials: boolean;
  now: Date;
  lastSuccessAt: string | null;
  lastErrorCode: string | null;
  lastErrorAt: string | null;
  pausedUntil: string | null;
};

export type GatewayStatusView = {
  headline: string;
  detail: string | null;
  showDashboardLink: boolean;
  /** ISO time to render in the viewer's local time. */
  at?: string | null;
  atLabel?: string | null;
};

const BILLING_CODES = new Set(["billing_required", "insufficient_credits"]);

function errorCopy(code: string): { headline: string; detail: string | null; showDashboardLink: boolean } {
  if (BILLING_CODES.has(code)) {
    return {
      headline: "AI Gateway needs billing turned on in Vercel",
      detail: "Smart search is using keyword search until this is fixed.",
      showDashboardLink: true,
    };
  }
  if (code === "budget_exceeded") {
    return { headline: "AI Gateway budget reached", detail: null, showDashboardLink: true };
  }
  if (code === "zdr_unavailable") {
    return {
      headline: "The AI service refused the request: no provider meets the privacy setting",
      detail:
        "Image analysis always uses zero data retention, so it waits for a provider that meets it. Leave “Don't let AI providers keep our images” on unless a lead asks you to turn it off.",
      showDashboardLink: true,
    };
  }
  if (code === "auth") {
    return { headline: "AI sign-in failed", detail: null, showDashboardLink: false };
  }
  if (code === "model_not_found") {
    return { headline: "That image model was not found", detail: "Leave the model as it is, or pick one from the list.", showDashboardLink: false };
  }
  if (code === "rate_limited") {
    return { headline: "AI is busy", detail: "Search is using exact words until this clears.", showDashboardLink: false };
  }
  if (code === "unavailable") {
    return { headline: "AI is unavailable", detail: "Search is using exact words until this clears.", showDashboardLink: false };
  }
  return {
    headline: "The AI service refused the request",
    detail: "Try again later. If it keeps happening, leave the image model as it is.",
    showDashboardLink: false,
  };
}

function latestError(input: GatewayStatusInput): boolean {
  if (!input.lastErrorCode || !input.lastErrorAt) return false;
  if (!input.lastSuccessAt) return true;
  return new Date(input.lastErrorAt).getTime() >= new Date(input.lastSuccessAt).getTime();
}

/** Settings status line. No credentials wins over a stored auth error. */
export function describeGatewayStatus(input: GatewayStatusInput): GatewayStatusView {
  const paused =
    input.pausedUntil != null && new Date(input.pausedUntil).getTime() > input.now.getTime();
  if (!input.credentials) {
    return {
      headline: "Not configured",
      detail: "Connect AI in Vercel, then try again.",
      showDashboardLink: false,
    };
  }
  if (latestError(input) && input.lastErrorCode) {
    const copy = errorCopy(input.lastErrorCode);
    return {
      headline: copy.headline,
      detail: copy.detail,
      showDashboardLink: copy.showDashboardLink,
      at: paused ? input.pausedUntil : null,
      atLabel: paused ? "Paused until" : null,
    };
  }
  if (paused && input.pausedUntil) {
    return {
      headline: "Paused",
      detail: "Search is using exact words until this clears.",
      showDashboardLink: false,
      at: input.pausedUntil,
      atLabel: "Until",
    };
  }
  if (input.lastSuccessAt) {
    return {
      headline: "Connected",
      detail: null,
      showDashboardLink: false,
      at: input.lastSuccessAt,
      atLabel: "Last success",
    };
  }
  return {
    headline: "No successful connection yet",
    detail: "Use Test connection. It sends one short check.",
    showDashboardLink: false,
  };
}

export const GATEWAY_DASHBOARD_URL = "https://vercel.com/d?to=%2F%5Bteam%5D%2F~%2Fai";
