/**
 * OAuth 2.1 rules for the AI connector: discovery documents, client registration checks, and
 * authorize-request checks. Pure: no database, cookies, or network.
 */

import { AI_LEVELS, AI_LEVEL_SCOPE } from "./ai-levels";
import { isValidCodeChallenge } from "./ai-tokens";

export const MCP_PATH = "/api/mcp";
export const CONNECT_PATH = "/connect";
export const TOKEN_PATH = "/api/mcp/oauth/token";
export const REGISTER_PATH = "/api/mcp/oauth/register";
export const REVOKE_PATH = "/api/mcp/oauth/revoke";
export const PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource";
export const AUTH_SERVER_PATH = "/.well-known/oauth-authorization-server";

export const SCOPES_SUPPORTED = AI_LEVELS.map((level) => AI_LEVEL_SCOPE[level]);

export const CLIENT_NAME_MAX = 100;
export const REDIRECT_URI_MAX = 2000;
export const REDIRECT_URIS_MAX = 10;

export function mcpResourceUrl(origin: string): string {
  return `${origin}${MCP_PATH}`;
}

/** RFC 9728 protected-resource metadata for /api/mcp. */
export function protectedResourceMetadata(origin: string) {
  return {
    resource: mcpResourceUrl(origin),
    authorization_servers: [origin],
    scopes_supported: SCOPES_SUPPORTED,
    bearer_methods_supported: ["header"],
    resource_name: "ALMDAM (Autumn Lake asset library)",
    resource_documentation: `${origin}/help#ai_connector_enabled`,
  };
}

/** RFC 8414 authorization-server metadata. */
export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}${CONNECT_PATH}`,
    token_endpoint: `${origin}${TOKEN_PATH}`,
    registration_endpoint: `${origin}${REGISTER_PATH}`,
    revocation_endpoint: `${origin}${REVOKE_PATH}`,
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    revocation_endpoint_auth_methods_supported: ["none", "client_secret_post", "client_secret_basic"],
    scopes_supported: SCOPES_SUPPORTED,
    service_documentation: `${origin}/help#ai_connector_enabled`,
  };
}

/** `WWW-Authenticate` for a 401 from /api/mcp. Points the AI app at the discovery document. */
export function wwwAuthenticate(origin: string, error?: { code: "invalid_token" | "insufficient_scope"; description: string }): string {
  const parts = [`Bearer resource_metadata="${origin}${PROTECTED_RESOURCE_PATH}"`];
  if (error) {
    parts.push(`error="${error.code}"`);
    parts.push(`error_description="${error.description.replace(/["\\]/g, "")}"`);
  }
  return parts.join(", ");
}

const BLOCKED_SCHEMES = new Set([
  "javascript:",
  "data:",
  "file:",
  "vbscript:",
  "about:",
  "blob:",
  "ftp:",
  "ws:",
  "wss:",
  "mailto:",
  "tel:",
  "sms:",
]);

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * A redirect URI an AI app may register: https anywhere, http only on this computer (desktop
 * apps), or an app's own scheme like `cursor://`. No fragments, no user info, nothing script-like.
 */
export function validateRedirectUri(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || value.length > REDIRECT_URI_MAX) return null;
  if (/[\s\u0000-\u001f\u007f\\]/.test(value)) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.hash || value.includes("#")) return null;
  if (url.username || url.password) return null;
  const scheme = url.protocol.toLowerCase();
  if (BLOCKED_SCHEMES.has(scheme)) return null;
  if (scheme === "https:") return url.hostname ? value : null;
  if (scheme === "http:") return LOOPBACK_HOSTS.has(url.hostname.toLowerCase()) ? value : null;
  if (!/^[a-z][a-z0-9+.-]*:$/.test(scheme)) return null;
  return value;
}

/** Display name from the app's own registration: printable, single line, trimmed. */
export function cleanClientName(raw: unknown): string {
  const text = typeof raw === "string" ? raw : "";
  const cleaned = text
    .replace(/[\u0000-\u001f\u007f<>]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, CLIENT_NAME_MAX);
  return cleaned || "AI app";
}

export type TokenEndpointAuthMethod = "none" | "client_secret_post" | "client_secret_basic";

export type ClientRegistration = {
  client_name: string;
  redirect_uris: string[];
  token_endpoint_auth_method: TokenEndpointAuthMethod;
};

export type RegistrationResult =
  | { ok: true; value: ClientRegistration }
  | { ok: false; error: "invalid_redirect_uri" | "invalid_client_metadata"; description: string };

/** RFC 7591 request body. Only the authorization code flow (with refresh) is offered. */
export function parseClientRegistration(body: unknown): RegistrationResult {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "invalid_client_metadata", description: "Send the registration as a JSON object." };
  }
  const row = body as Record<string, unknown>;
  const uris = row.redirect_uris;
  if (!Array.isArray(uris) || uris.length === 0) {
    return { ok: false, error: "invalid_redirect_uri", description: "Add at least one redirect URI." };
  }
  if (uris.length > REDIRECT_URIS_MAX) {
    return { ok: false, error: "invalid_redirect_uri", description: `At most ${REDIRECT_URIS_MAX} redirect URIs.` };
  }
  const redirect: string[] = [];
  for (const raw of uris) {
    const ok = validateRedirectUri(raw);
    if (!ok) {
      return {
        ok: false,
        error: "invalid_redirect_uri",
        description: "Redirect URIs must be https, http on localhost, or an app link, with no #fragment.",
      };
    }
    if (!redirect.includes(ok)) redirect.push(ok);
  }
  const grants = row.grant_types;
  if (grants !== undefined) {
    if (!Array.isArray(grants) || !grants.every((g) => g === "authorization_code" || g === "refresh_token")) {
      return { ok: false, error: "invalid_client_metadata", description: "Only authorization_code and refresh_token are supported." };
    }
    if (!grants.includes("authorization_code")) {
      return { ok: false, error: "invalid_client_metadata", description: "authorization_code is required." };
    }
  }
  const responses = row.response_types;
  if (responses !== undefined && (!Array.isArray(responses) || !responses.every((r) => r === "code"))) {
    return { ok: false, error: "invalid_client_metadata", description: "Only the code response type is supported." };
  }
  const methodRaw = row.token_endpoint_auth_method ?? "none";
  if (methodRaw !== "none" && methodRaw !== "client_secret_post" && methodRaw !== "client_secret_basic") {
    return { ok: false, error: "invalid_client_metadata", description: "That token endpoint auth method is not supported." };
  }
  return {
    ok: true,
    value: {
      client_name: cleanClientName(row.client_name),
      redirect_uris: redirect,
      token_endpoint_auth_method: methodRaw,
    },
  };
}

/** The resource an AI app asked for must be this server's MCP endpoint (or the site itself). */
export function resourceMatches(resource: string | null | undefined, origin: string): boolean {
  if (resource == null || resource === "") return true;
  const trimmed = resource.trim().replace(/\/+$/, "");
  return trimmed === mcpResourceUrl(origin) || trimmed === origin;
}

/** `redirect_uri` plus query parameters, keeping any query the app registered. */
export function redirectWithParams(redirectUri: string, params: Record<string, string | null | undefined>): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(params)) {
    if (value != null && value !== "") url.searchParams.set(key, value);
  }
  return url.toString();
}

export type AuthorizeParams = {
  client_id: string;
  redirect_uri: string;
  response_type: string;
  code_challenge: string;
  code_challenge_method: string;
  state: string;
  scope: string;
  resource: string;
};

export function readAuthorizeParams(input: { get(key: string): string | null | undefined }): AuthorizeParams {
  const read = (key: string) => (input.get(key) ?? "").toString().trim();
  return {
    client_id: read("client_id"),
    redirect_uri: read("redirect_uri"),
    response_type: read("response_type"),
    code_challenge: read("code_challenge"),
    code_challenge_method: read("code_challenge_method"),
    state: (input.get("state") ?? "").toString().slice(0, 1000),
    scope: read("scope"),
    resource: read("resource"),
  };
}

export type AuthorizeCheck =
  /** Do not redirect: the app or its redirect URI is unknown. Show the message instead. */
  | { kind: "fatal"; message: string }
  /** Send the person back to the app with an OAuth error. */
  | { kind: "redirect_error"; error: string; description: string; redirectUri: string }
  | { kind: "ok"; redirectUri: string };

/**
 * Checks an authorize request against the registered client. The redirect URI must match one
 * the app registered exactly. PKCE with S256 is required.
 */
export function checkAuthorizeRequest(
  params: AuthorizeParams,
  client: { client_id: string; redirect_uris: readonly string[] } | null,
  origin: string,
): AuthorizeCheck {
  if (!params.client_id || !client) {
    return { kind: "fatal", message: "This AI app is not registered with ALMDAM. Remove it in the app and add ALMDAM again." };
  }
  if (!params.redirect_uri && client.redirect_uris.length !== 1) {
    return { kind: "fatal", message: "The AI app did not say where to send you back. Try connecting again from the app." };
  }
  const redirectUri = params.redirect_uri || client.redirect_uris[0];
  if (!client.redirect_uris.includes(redirectUri)) {
    return { kind: "fatal", message: "The AI app asked to send you somewhere it did not register. Try connecting again from the app." };
  }
  if (params.response_type !== "code") {
    return { kind: "redirect_error", error: "unsupported_response_type", description: "Only response_type=code is supported.", redirectUri };
  }
  if (params.code_challenge_method !== "S256" || !isValidCodeChallenge(params.code_challenge)) {
    return { kind: "redirect_error", error: "invalid_request", description: "PKCE with S256 is required.", redirectUri };
  }
  if (!resourceMatches(params.resource, origin)) {
    return { kind: "redirect_error", error: "invalid_target", description: "That resource is not this server.", redirectUri };
  }
  return { kind: "ok", redirectUri };
}

/** Host shown on the consent screen so people can tell where they will be sent. */
export function redirectHostLabel(redirectUri: string): string {
  try {
    const url = new URL(redirectUri);
    if (url.protocol === "https:" || url.protocol === "http:") return url.host;
    return `${url.protocol}//${url.host}`.replace(/\/\/$/, "");
  } catch {
    return redirectUri.slice(0, 60);
  }
}

/** Origin from forwarded headers, same rule as `requestOrigin` in lib/auth.ts. */
export function originFromHeaders(headers: { get(name: string): string | null }): string {
  const proto = headers.get("x-forwarded-proto")?.split(",")[0]?.trim() || "https";
  const host = headers.get("x-forwarded-host")?.split(",")[0]?.trim() || headers.get("host");
  if (!host) return "http://localhost:3000";
  return `${proto}://${host}`;
}
