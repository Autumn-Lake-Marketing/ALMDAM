import { clientSecretOk, getAiClient, getPersonForAi, revokeByToken } from "@/lib/ai-connections";
import { logAiConnectionChange } from "@/lib/ai-audit";
import { basicClientCredentials, corsPreflight, oauthError, readFormOrJson, withCors } from "@/lib/ai-http";
import { isMissingRelation } from "@/lib/pg-errors";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * OAuth token revocation (RFC 7009): an AI app disconnects itself. Public in proxy.ts.
 * Revoking either the access or the refresh token ends the whole connection. Unknown tokens
 * still get 200, as the RFC asks, so the endpoint does not reveal which tokens exist.
 */
export async function POST(request: Request) {
  const body = await readFormOrJson(request);
  const basic = basicClientCredentials(request.headers.get("authorization"));
  const clientId = basic?.clientId ?? body.client_id ?? "";
  const clientSecret = basic?.clientSecret ?? body.client_secret ?? null;
  if (!body.token) return oauthError("invalid_request", "token is required.");
  try {
    if (clientId) {
      const client = await getAiClient(clientId);
      if (!client || !clientSecretOk(client, clientSecret)) {
        return oauthError("invalid_client", "This app is not registered, or its secret is wrong.", 401);
      }
    }
    const revoked = await revokeByToken(body.token, clientId || null);
    if (revoked) {
      const person = await getPersonForAi(revoked.user_id);
      logAiConnectionChange({
        action: "ai.revoke",
        actor: { id: revoked.user_id, email: person?.email ?? "unknown" },
        byApp: true,
        connection: { id: revoked.id, name: revoked.name, levels: revoked.levels },
      });
    }
  } catch (error) {
    if (!isMissingRelation(error)) throw error;
  }
  return withCors(new Response(null, { status: 200, headers: { "Cache-Control": "no-store" } }));
}

export function OPTIONS() {
  return corsPreflight();
}
