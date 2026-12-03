import "server-only";

import { openReviewFileIds } from "./review-request-access";
import { loadCollectionGrants } from "./collection-access";
import type { CollectionGrant } from "./collection-access-rules";
import { isAppRole, type AppRole } from "./auth-rules";
import { effectiveCapabilities, type Capability } from "./access-grant-rules";
import { loadGrantRows } from "./access-grants";
import { effectiveLevels, type AiLevel } from "./ai-levels";
import { getAiOverride, getAiRoleLimits } from "./ai-connector-settings";
import { findConnectionByToken, findLiveConnection, touchConnection, type TokenLookup } from "./ai-connections";
import { aiConnectorEnabled, getFeatureFlags } from "./feature-flags";
import { isMissingRelation } from "./pg-errors";
import { tokenKind } from "./ai-tokens";
import { AI_NOT_ALLOWED_NOW_MESSAGE, AI_PAUSED_MESSAGE, aiFailureShape, type AiFailureKind } from "./ai-pause-rules";

/**
 * Who an AI call acts for, worked out again on every request: the connection must be live, the
 * person active and not a guest, and the levels are cut to their role and the admin limits right
 * now, so a demotion, deactivation, or revoke applies at once.
 */
export type AiPrincipal = {
  connectionId: string;
  kind: "oauth" | "pat";
  /** App name (from its registration) or personal key label. */
  name: string;
  clientId: string | null;
  userId: string;
  email: string;
  role: AppRole;
  /** What the person can do in ALMDAM right now: role defaults plus access grants (read every call). */
  capabilities: Capability[];
  /** Files the person was asked to review, request still open (read every call). */
  reviewFiles: string[];
  /** Collections the person was added to, with the level (read every call; lib/collection-access-rules.ts). */
  collectionGrants: CollectionGrant[];
  /** What the person granted when they connected. */
  granted: AiLevel[];
  /** What this call may use. Never empty on a principal. */
  levels: AiLevel[];
};

export type AiAuthFailure = {
  ok: false;
  /** paused (503), not allowed right now (403), or a dead connection (401). See lib/ai-pause-rules.ts. */
  kind: AiFailureKind;
  status: 401 | 403 | 503;
  code: "invalid_token" | "insufficient_scope" | "temporarily_unavailable";
  /** Only a dead connection sends the app back through sign-in (WWW-Authenticate). */
  reauth: boolean;
  /** Seconds for Retry-After while paused. */
  retryAfter: number | null;
  message: string;
};

export type AiAuthResult = { ok: true; principal: AiPrincipal } | AiAuthFailure;

/** AI apps are paused: the switch is off. Connections are kept (lib/ai-pause-rules.ts). */
export const AI_OFF_MESSAGE = AI_PAUSED_MESSAGE;
export const AI_INVALID_MESSAGE = "This AI connection is no longer valid. Connect ALMDAM again from your AI app.";
export const AI_DEACTIVATED_MESSAGE = "This ALMDAM account is deactivated.";
export const AI_NO_ACCESS_MESSAGE = AI_NOT_ALLOWED_NOW_MESSAGE;
export const AI_NOT_READY_MESSAGE = "AI apps are not set up in this ALMDAM database yet. Try again later.";

function fail(kind: AiFailureKind, message: string): AiAuthFailure {
  return { ok: false, kind, ...aiFailureShape(kind), message };
}

/**
 * Turns a connection row into who the call acts for. A missing row (unknown, revoked, or expired
 * token) and a deactivated account are dead: 401, sign in again. A guest, or a role or person an
 * admin gave no AI level, is only "not allowed right now": 403, and the app keeps its sign-in.
 */
async function principalFrom(row: TokenLookup | null): Promise<AiAuthResult> {
  if (!row) return fail("invalid", AI_INVALID_MESSAGE);
  if (!row.active) return fail("invalid", AI_DEACTIVATED_MESSAGE);
  if (!isAppRole(row.role) || row.role === "guest") return fail("not_allowed", AI_NO_ACCESS_MESSAGE);
  const [roleLimits, override, grants, reviewFiles, collectionGrants] = await Promise.all([
    getAiRoleLimits(),
    getAiOverride(row.user_id),
    loadGrantRows(row.user_id),
    openReviewFileIds(row.user_id),
    loadCollectionGrants(row.user_id),
  ]);
  const capabilities = effectiveCapabilities(row.role, grants);
  const levels = effectiveLevels({ granted: row.levels, role: row.role, active: row.active, roleLimits, override, capabilities });
  if (levels.length === 0) return fail("not_allowed", AI_NO_ACCESS_MESSAGE);
  return {
    ok: true,
    principal: {
      connectionId: row.id,
      kind: row.kind,
      name: row.name,
      clientId: row.client_id,
      userId: row.user_id,
      email: row.email,
      role: row.role,
      capabilities,
      reviewFiles,
      collectionGrants,
      granted: row.levels,
      levels,
    },
  };
}

async function connectorOn(): Promise<boolean> {
  return aiConnectorEnabled(await getFeatureFlags());
}

/**
 * Access token or personal key from `Authorization: Bearer`. While AI apps are off every call is
 * paused (503) before the token is even looked at, so an app whose access token runs out during the
 * pause does not start a new sign-in; it refreshes once AI apps are back on.
 */
export async function authenticateAiToken(token: string | null): Promise<AiAuthResult> {
  if (!(await connectorOn())) return fail("paused", AI_OFF_MESSAGE);
  if (!token) return fail("invalid", "Connect ALMDAM from your AI app, or send a personal key.");
  const kind = tokenKind(token);
  if (kind !== "access" && kind !== "pat") return fail("invalid", AI_INVALID_MESSAGE);
  try {
    const result = await principalFrom(await findConnectionByToken(token));
    if (result.ok) {
      const id = result.principal.connectionId;
      void import("next/server")
        .then(({ after }) => after(() => touchConnection(id).catch(() => undefined)))
        .catch(() => undefined);
    }
    return result;
  } catch (error) {
    if (isMissingRelation(error)) return fail("paused", AI_NOT_READY_MESSAGE);
    throw error;
  }
}

/** Same checks for a download or preview link made by this connection. */
export async function authenticateAiConnection(connectionId: string): Promise<AiAuthResult> {
  if (!(await connectorOn())) return fail("paused", AI_OFF_MESSAGE);
  try {
    return await principalFrom(await findLiveConnection(connectionId));
  } catch (error) {
    if (isMissingRelation(error)) return fail("paused", AI_NOT_READY_MESSAGE);
    throw error;
  }
}
