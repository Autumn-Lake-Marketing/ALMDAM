"use server";

import { redirect } from "next/navigation";
import { requireRole, requestOrigin } from "@/lib/auth";
import { createAuthorizationCode, getAiClient } from "@/lib/ai-connections";
import { getAiOverride, getAiRoleLimits } from "@/lib/ai-connector-settings";
import { grantableLevels, levelsToGrant, personLimit } from "@/lib/ai-levels";
import { checkAuthorizeRequest, readAuthorizeParams, redirectWithParams } from "@/lib/ai-oauth-rules";
import { aiConnectorEnabled, getFeatureFlags } from "@/lib/feature-flags";

/**
 * Allow or Don't allow on /connect. Every check from the page runs again here: the person's
 * session, the AI switch, the app and its exact redirect URI, PKCE, and what this person may
 * grant. Allow makes a single-use, five-minute code and sends the person back to the app.
 */
export async function decideConnect(formData: FormData): Promise<void> {
  const user = await requireRole("guest");
  if (user instanceof Response) return;
  const params = readAuthorizeParams({ get: (key) => (formData.get(key) as string | null) ?? null });
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value) query.set(key, value);
  const back = `/connect?${query.toString()}`;

  const origin = await requestOrigin();
  const client = await getAiClient(params.client_id);
  const check = checkAuthorizeRequest({ ...params, response_type: "code" }, client, origin);
  // Bad requests go back to the page, which explains them; nothing redirects to the app unasked.
  if (check.kind !== "ok") redirect(back);
  const redirectUri = check.redirectUri;

  if (formData.get("decision") !== "allow") {
    redirect(redirectWithParams(redirectUri, { error: "access_denied", error_description: "The person did not allow this app.", state: params.state }));
  }
  if (!aiConnectorEnabled(await getFeatureFlags())) redirect(back);

  const [roleLimits, override] = await Promise.all([getAiRoleLimits(), getAiOverride(user.id)]);
  const grantable = grantableLevels(personLimit({ role: user.role, roleLimits, override, capabilities: user.capabilities }));
  const levels = levelsToGrant(formData.getAll("level").map(String), grantable);
  if (levels.length === 0) {
    redirect(redirectWithParams(redirectUri, { error: "access_denied", error_description: "This account cannot connect an AI app.", state: params.state }));
  }

  const code = await createAuthorizationCode({
    clientId: params.client_id,
    userId: user.id,
    levels,
    redirectUri,
    codeChallenge: params.code_challenge,
    resource: params.resource || null,
  });
  redirect(redirectWithParams(redirectUri, { code, state: params.state }));
}
