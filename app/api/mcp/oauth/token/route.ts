import {
  REPLACED_BY_RECONNECT,
  clientSecretOk,
  consumeAuthorizationCode,
  createOAuthConnection,
  findConnectionByRefresh,
  getAiClient,
  getPersonForAi,
  peekAuthorizationCode,
  rotateRefreshToken,
} from "@/lib/ai-connections";
import { getAiOverride, getAiRoleLimits } from "@/lib/ai-connector-settings";
import { logAiConnectionChange } from "@/lib/ai-audit";
import { basicClientCredentials, corsPreflight, oauthError, oauthJson, readFormOrJson } from "@/lib/ai-http";
import { effectiveLevels, scopeString, type AiLevel } from "@/lib/ai-levels";
import { originFromHeaders, resourceMatches } from "@/lib/ai-oauth-rules";
import { TOKEN_NOT_ALLOWED, TOKEN_PAUSED } from "@/lib/ai-pause-rules";
import { aiConnectorEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { isMissingRelation } from "@/lib/pg-errors";
import { isAppRole } from "@/lib/auth-rules";
import { effectiveCapabilities } from "@/lib/access-grant-rules";
import { loadGrantRows } from "@/lib/access-grants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * OAuth token endpoint. Public in proxy.ts (AI apps call it server to server).
 * - authorization_code: single-use code from /connect, PKCE S256 verifier required. Connecting
 *   again (same person, same app) replaces the earlier connection (lib/ai-connections.ts).
 * - refresh_token: swaps for a new access and refresh token; the old refresh token stops working.
 * Before any token is issued the person is checked again (active, not a guest, and still allowed
 * the levels), so a deactivation or demotion between consent and exchange is honored.
 *
 * Only a dead grant is invalid_grant (unknown, used, revoked, or expired code or refresh token, or a
 * deactivated account): the app must connect again. While AI apps are off the endpoint answers 503
 * temporarily_unavailable with Retry-After, and a person whose role has no AI level right now gets
 * 403 access_denied; in both cases nothing is consumed or rotated, so the app's refresh token still
 * works once AI apps are back on (lib/ai-pause-rules.ts).
 */
type PersonNow = { ok: true; levels: AiLevel[]; email: string } | { ok: false; why: "gone" | "not_allowed" };

async function levelsNow(userId: string, granted: readonly AiLevel[]): Promise<PersonNow> {
  const person = await getPersonForAi(userId);
  if (!person || !person.active) return { ok: false, why: "gone" };
  if (!isAppRole(person.role) || person.role === "guest") return { ok: false, why: "not_allowed" };
  const [roleLimits, override, grants] = await Promise.all([getAiRoleLimits(), getAiOverride(userId), loadGrantRows(userId)]);
  const capabilities = effectiveCapabilities(person.role, grants);
  const levels = effectiveLevels({ granted, role: person.role, active: person.active, roleLimits, override, capabilities });
  return levels.length > 0 ? { ok: true, levels, email: person.email } : { ok: false, why: "not_allowed" };
}

function paused(): Response {
  return oauthError(TOKEN_PAUSED.error, TOKEN_PAUSED.description, TOKEN_PAUSED.status, { ...TOKEN_PAUSED.headers });
}

function notAllowedNow(): Response {
  return oauthError(TOKEN_NOT_ALLOWED.error, TOKEN_NOT_ALLOWED.description, TOKEN_NOT_ALLOWED.status);
}

export async function POST(request: Request) {
  const body = await readFormOrJson(request);
  const basic = basicClientCredentials(request.headers.get("authorization"));
  const clientId = basic?.clientId ?? body.client_id ?? "";
  const clientSecret = basic?.clientSecret ?? body.client_secret ?? null;
  if (!clientId) return oauthError("invalid_client", "client_id is required.", 401);
  // Paused: nothing is read, consumed, or rotated, so the app's tokens still work once AI apps are on.
  if (!aiConnectorEnabled(await getFeatureFlags())) return paused();

  try {
    const client = await getAiClient(clientId);
    if (!client || !clientSecretOk(client, clientSecret)) {
      return oauthError("invalid_client", "This app is not registered, or its secret is wrong.", 401);
    }

    if (body.grant_type === "authorization_code") {
      if (!body.code || !body.code_verifier) {
        return oauthError("invalid_request", "code and code_verifier are required.");
      }
      if (!resourceMatches(body.resource, originFromHeaders(request.headers))) {
        return oauthError("invalid_target", "That resource is not this server.");
      }
      // A role with no AI level right now answers before the code is used, so it still works once allowed.
      const pending = await peekAuthorizationCode(body.code, clientId);
      if (pending) {
        const before = await levelsNow(pending.userId, pending.levels);
        if (!before.ok && before.why === "not_allowed") return notAllowedNow();
      }
      const exchange = await consumeAuthorizationCode({
        code: body.code,
        clientId,
        redirectUri: body.redirect_uri || null,
        codeVerifier: body.code_verifier,
      });
      if (!exchange.ok) return oauthError(exchange.error, exchange.description);
      const now = await levelsNow(exchange.userId, exchange.levels);
      if (!now.ok) {
        return now.why === "gone"
          ? oauthError("invalid_grant", "This ALMDAM account cannot connect an AI app.")
          : notAllowedNow();
      }
      const tokens = await createOAuthConnection({
        userId: exchange.userId,
        clientId,
        name: client.client_name,
        levels: now.levels,
      });
      for (const old of tokens.replaced) {
        logAiConnectionChange({
          action: "ai.revoke",
          actor: { id: exchange.userId, email: now.email },
          connection: { id: old.id, name: old.name, levels: old.levels },
          reason: REPLACED_BY_RECONNECT,
        });
      }
      logAiConnectionChange({
        action: "ai.connect",
        actor: { id: exchange.userId, email: now.email },
        connection: { id: tokens.connectionId, name: client.client_name, levels: now.levels },
      });
      return oauthJson({
        access_token: tokens.accessToken,
        token_type: "Bearer",
        expires_in: tokens.expiresIn,
        refresh_token: tokens.refreshToken,
        scope: scopeString(now.levels),
      });
    }

    if (body.grant_type === "refresh_token") {
      if (!body.refresh_token) return oauthError("invalid_request", "refresh_token is required.");
      const current = await findConnectionByRefresh(body.refresh_token, clientId);
      if (!current) return oauthError("invalid_grant", "That refresh token is not valid, was revoked, or expired. Connect again.");
      const now = await levelsNow(current.user_id, current.levels);
      if (!now.ok) {
        // A deactivated account is final; a role with no AI level right now keeps the refresh token.
        return now.why === "gone" ? oauthError("invalid_grant", "This ALMDAM account is deactivated. Connect again.") : notAllowedNow();
      }
      const rotated = await rotateRefreshToken({ refreshToken: body.refresh_token, clientId });
      if (!rotated.ok) return oauthError(rotated.error, rotated.description);
      return oauthJson({
        access_token: rotated.tokens.accessToken,
        token_type: "Bearer",
        expires_in: rotated.tokens.expiresIn,
        refresh_token: rotated.tokens.refreshToken,
        scope: scopeString(now.levels),
      });
    }

    return oauthError("unsupported_grant_type", "Use authorization_code or refresh_token.");
  } catch (error) {
    if (isMissingRelation(error)) {
      return oauthError("temporarily_unavailable", "AI apps are not set up yet. Try again later.", 503, { ...TOKEN_PAUSED.headers });
    }
    throw error;
  }
}

export function OPTIONS() {
  return corsPreflight();
}
