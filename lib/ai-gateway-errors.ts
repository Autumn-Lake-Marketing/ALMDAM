/** Map Gateway and SDK failures to a short code. Logging happens in ai-gateway.ts. */

import { APICallError, NoObjectGeneratedError } from "ai";

export const GATEWAY_ERROR_CODES = [
  "billing_required",
  "insufficient_credits",
  "budget_exceeded",
  "auth",
  "zdr_unavailable",
  "model_not_found",
  "rate_limited",
  "unavailable",
  "other",
] as const;

export type GatewayErrorCode = (typeof GATEWAY_ERROR_CODES)[number];

export const PAUSE_ERROR_CODES = [
  "billing_required",
  "insufficient_credits",
  "budget_exceeded",
  "auth",
  "zdr_unavailable",
] as const;

export function pausesGateway(code: GatewayErrorCode): boolean {
  return (PAUSE_ERROR_CODES as readonly string[]).includes(code);
}

function push(parts: string[], value: unknown) {
  if (typeof value === "string" && value.trim()) parts.push(value);
  else if (typeof value === "number") parts.push(String(value));
}

function blobOf(error: unknown): { text: string; status: number | null; type: string } {
  const parts: string[] = [];
  let status: number | null = null;
  let type = "";
  const stack: unknown[] = [error];
  const seen = new Set<unknown>();
  while (stack.length > 0) {
    const current = stack.pop();
    if (!current || typeof current !== "object" || seen.has(current)) continue;
    seen.add(current);
    const record = current as Record<string, unknown>;
    push(parts, record.message);
    push(parts, record.name);
    push(parts, record.type);
    push(parts, record.code);
    if (typeof record.type === "string" && !type) type = record.type;
    if (typeof record.statusCode === "number" && status == null) status = record.statusCode;
    if (typeof record.status === "number" && status == null) status = record.status;
    if (typeof record.responseBody === "string") {
      parts.push(record.responseBody);
      try {
        const parsed = JSON.parse(record.responseBody) as unknown;
        stack.push(parsed);
      } catch {
        // body is not JSON
      }
    }
    if (record.data && typeof record.data === "object") stack.push(record.data);
    if (record.error && typeof record.error === "object") stack.push(record.error);
    if (record.cause && typeof record.cause === "object") stack.push(record.cause);
    if (APICallError.isInstance(current)) {
      if (current.statusCode != null) status = current.statusCode;
      if (current.responseBody) parts.push(current.responseBody);
    }
  }
  if (error instanceof Error) parts.push(error.name, error.message);
  return { text: parts.join("\n").toLowerCase(), status, type: type.toLowerCase() };
}

function has(text: string, needle: string): boolean {
  return text.includes(needle.toLowerCase());
}

export function classifyGatewayError(error: unknown): GatewayErrorCode {
  if (!error) return "other";
  const name = error instanceof Error ? error.name : "";
  if (name === "AbortError" || name === "TimeoutError") return "unavailable";
  const { text, status, type } = blobOf(error);
  if (has(text, "customer_verification_required") || (status === 403 && has(text, "customer_verification"))) {
    return "billing_required";
  }
  if (has(text, "quota_for_entity_exceeded")) return "budget_exceeded";
  if (has(text, "insufficient_funds") || status === 402) return "insufficient_credits";
  const mentionsZdr = has(text, "zero data retention") || has(text, "zerodataretention") || has(text, "zdr");
  const privacyRefusal =
    (has(text, "no provider") || has(text, "no_providers_available")) &&
    (mentionsZdr || has(text, "privacy"));
  if (type === "zdr_unavailable" || privacyRefusal || has(text, "zero data retention")) {
    return "zdr_unavailable";
  }
  if (type === "model_not_found" || has(text, "model_not_found") || has(text, "model not found")) {
    return "model_not_found";
  }
  if (
    status === 401 ||
    type === "authentication_error" ||
    has(text, "authentication") ||
    has(text, "oidc") ||
    has(text, "ai_gateway_api_key") ||
    name === "AI_LoadAPIKeyError"
  ) {
    return "auth";
  }
  if (status === 429 || type === "rate_limit_exceeded" || has(text, "rate_limit") || has(text, "rate limit")) {
    return "rate_limited";
  }
  if (has(text, "timeout") || has(text, "aborted") || (status != null && status >= 500)) return "unavailable";
  return "other";
}

function redact(value: string): string {
  return value
    .replace(/bearer\s+\S+/gi, "bearer [redacted]")
    .replace(/\bsk-[a-zA-Z0-9_-]{8,}\b/g, "[redacted]")
    .replace(/\beyJ[a-zA-Z0-9_-]{8,}\.[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+\b/g, "[redacted]")
    .replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi, "[image]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
}

function messageFromBody(body: string | undefined): { code: string; message: string } | null {
  if (!body || body.length > 4_000) return null;
  try {
    const parsed = JSON.parse(body) as unknown;
    const record = parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
    const inner =
      record?.error && typeof record.error === "object" ? (record.error as Record<string, unknown>) : record;
    if (!inner) return null;
    const code = typeof inner.code === "string" ? inner.code : typeof inner.type === "string" ? inner.type : "";
    const message = typeof inner.message === "string" ? inner.message : "";
    if (!code && !message) return null;
    return { code, message };
  } catch {
    return null;
  }
}

/** The model replied, but the structured result could not be used. */
export function isVisionValidationError(error: unknown): boolean {
  return NoObjectGeneratedError.isInstance(error) || (error instanceof Error && error.message === "no output");
}

/** Short server log line: status, provider code, and message. No image bytes and no secrets. */
export function gatewayErrorLogLine(error: unknown): string {
  if (NoObjectGeneratedError.isInstance(error)) return "output failed validation";
  let status: number | null = null;
  let message = "";
  let providerCode = "";
  if (APICallError.isInstance(error)) {
    status = error.statusCode ?? null;
    const fromBody = messageFromBody(error.responseBody);
    providerCode = fromBody?.code ?? "";
    message = fromBody?.message || error.message;
  } else if (error instanceof Error) {
    message = error.message;
  } else if (error && typeof error === "object") {
    const record = error as Record<string, unknown>;
    if (typeof record.statusCode === "number") status = record.statusCode;
    if (typeof record.message === "string") message = record.message;
    if (typeof record.code === "string") providerCode = record.code;
    if (typeof record.responseBody === "string") {
      const fromBody = messageFromBody(record.responseBody);
      if (fromBody?.message) message = fromBody.message;
      if (fromBody?.code) providerCode = fromBody.code;
    }
  }
  const parts = [status != null ? String(status) : "", redact(providerCode), redact(message)].filter(Boolean);
  return parts.join(" ") || "request failed";
}
