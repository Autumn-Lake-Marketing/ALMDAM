/**
 * HTTP helpers for the AI connector's public endpoints (/api/mcp, OAuth, discovery). These take a
 * bearer token or no credentials at all, never cookies, so cross-origin calls are allowed.
 */

import { createHash } from "node:crypto";

export const AI_CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept, Mcp-Session-Id, Mcp-Protocol-Version, Last-Event-ID",
  "Access-Control-Expose-Headers": "WWW-Authenticate, Retry-After, Mcp-Session-Id, Mcp-Protocol-Version",
  "Access-Control-Max-Age": "86400",
};

export function withCors(response: Response): Response {
  for (const [key, value] of Object.entries(AI_CORS_HEADERS)) response.headers.set(key, value);
  return response;
}

export function corsPreflight(): Response {
  return withCors(new Response(null, { status: 204 }));
}

/** RFC 6749 error body. Never cached. */
export function oauthError(error: string, description: string, status = 400, extra?: Record<string, string>): Response {
  return withCors(
    Response.json(
      { error, error_description: description },
      { status, headers: { "Cache-Control": "no-store", Pragma: "no-cache", ...extra } },
    ),
  );
}

export function oauthJson(body: unknown, status = 200): Response {
  return withCors(Response.json(body, { status, headers: { "Cache-Control": "no-store", Pragma: "no-cache" } }));
}

/** Form or JSON body as a flat string map. Token and revoke endpoints accept both. */
export async function readFormOrJson(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get("content-type") ?? "";
  const out: Record<string, string> = {};
  try {
    if (type.includes("application/json")) {
      const body = (await request.json()) as unknown;
      if (body && typeof body === "object" && !Array.isArray(body)) {
        for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
          if (typeof value === "string") out[key] = value;
        }
      }
      return out;
    }
    const text = await request.text();
    for (const [key, value] of new URLSearchParams(text)) out[key] = value;
  } catch {
    return out;
  }
  return out;
}

/** client_id and client_secret from HTTP Basic (client_secret_basic), if sent. */
export function basicClientCredentials(header: string | null): { clientId: string; clientSecret: string } | null {
  const match = /^Basic\s+([A-Za-z0-9+/=]+)\s*$/i.exec(header ?? "");
  if (!match) return null;
  let decoded: string;
  try {
    decoded = Buffer.from(match[1], "base64").toString("utf8");
  } catch {
    return null;
  }
  const colon = decoded.indexOf(":");
  if (colon < 0) return null;
  try {
    return {
      clientId: decodeURIComponent(decoded.slice(0, colon)),
      clientSecret: decodeURIComponent(decoded.slice(colon + 1)),
    };
  } catch {
    return null;
  }
}

/** sha256 of the caller's IP, for per-instance limits. The raw IP is never kept. */
export function ipKey(headers: { get(name: string): string | null }): string {
  const ip = headers.get("x-forwarded-for")?.split(",")[0]?.trim() || headers.get("x-real-ip") || "unknown";
  return createHash("sha256").update(`almdam:ai-ip:${ip}`).digest("hex").slice(0, 32);
}
