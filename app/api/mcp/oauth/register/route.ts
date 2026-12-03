import { registerAiClient } from "@/lib/ai-connections";
import { corsPreflight, ipKey, oauthError, oauthJson } from "@/lib/ai-http";
import { parseClientRegistration } from "@/lib/ai-oauth-rules";
import { registerRateLimited } from "@/lib/ai-rate-rules";
import { aiConnectorEnabled, getFeatureFlags } from "@/lib/feature-flags";
import { isMissingRelation } from "@/lib/pg-errors";
import { TOKEN_PAUSED } from "@/lib/ai-pause-rules";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * OAuth dynamic client registration (RFC 7591). AI apps call this once to get a client_id.
 * Public in proxy.ts. Registering grants nothing: a person still has to sign in and approve on
 * /connect. Refused while AI apps are turned off, and capped per IP.
 */
export async function POST(request: Request) {
  // Paused, like every other AI endpoint while the switch is off (lib/ai-pause-rules.ts).
  if (!aiConnectorEnabled(await getFeatureFlags())) {
    return oauthError(TOKEN_PAUSED.error, TOKEN_PAUSED.description, TOKEN_PAUSED.status, { ...TOKEN_PAUSED.headers });
  }
  if (registerRateLimited(ipKey(request.headers))) {
    return oauthError("slow_down", "Too many registrations. Try again later.", 429, { "Retry-After": "3600" });
  }
  const body = (await request.json().catch(() => null)) as unknown;
  const parsed = parseClientRegistration(body);
  if (!parsed.ok) return oauthError(parsed.error, parsed.description, 400);
  try {
    const { client, clientSecret } = await registerAiClient(parsed.value);
    return oauthJson(
      {
        client_id: client.client_id,
        client_id_issued_at: Math.floor(new Date(client.created_at).getTime() / 1000),
        client_name: client.client_name,
        redirect_uris: client.redirect_uris,
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: client.token_endpoint_auth_method,
        ...(clientSecret ? { client_secret: clientSecret, client_secret_expires_at: 0 } : {}),
      },
      201,
    );
  } catch (error) {
    if (isMissingRelation(error)) return oauthError("temporarily_unavailable", "AI apps are not set up yet.", 503);
    throw error;
  }
}

export function OPTIONS() {
  return corsPreflight();
}
