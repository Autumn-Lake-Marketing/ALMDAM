/**
 * How the AI connector answers when it cannot serve a call. Pure: no database or network.
 *
 * Two kinds of "no", so AI apps keep their sign-in through anything temporary:
 *
 *   Paused (the AI apps switch is off, or the tables are not there yet): HTTP 503 with
 *     Retry-After, no WWW-Authenticate, and never invalid_grant. Apps keep their tokens, refresh
 *     tokens are left alone (nothing is rotated), and they carry on once AI apps are back on.
 *   Not allowed right now (the person is a guest, or an admin limit gives their role or them no AI
 *     level): HTTP 403 with no WWW-Authenticate, so the app does not throw its sign-in away and
 *     works again when the admin changes the limit.
 *
 * Only a dead connection asks the app to sign in again (401 invalid_token with WWW-Authenticate on
 * /api/mcp, invalid_grant on the token endpoint): an unknown, revoked, or expired token, or a
 * deactivated account. Disconnect and Disconnect everyone are permanent.
 */

/** Seconds an app should wait before trying again while AI apps are paused. */
export const AI_PAUSE_RETRY_AFTER_S = 300;

export const AI_PAUSED_MESSAGE =
  "AI apps are paused in ALMDAM right now. Your connection is kept; try again later. An admin can turn AI apps back on in Settings, Integrations.";
export const AI_NOT_ALLOWED_NOW_MESSAGE =
  "Your ALMDAM account is not allowed to use an AI app right now. Your connection is kept; ask an admin if you need it.";

export type AiFailureKind =
  /** The switch is off (or AI apps are not set up yet): 503, try again later. */
  | "paused"
  /** Guest, or no AI level for the role or person right now: 403, no new sign-in. */
  | "not_allowed"
  /** Unknown, revoked, or expired token, or a deactivated account: 401, sign in again. */
  | "invalid";

export type AiFailureShape = {
  status: 401 | 403 | 503;
  /** Bearer error code for WWW-Authenticate (only sent for `invalid`). */
  code: "invalid_token" | "insufficient_scope" | "temporarily_unavailable";
  /** Whether the app must sign in again: only then is WWW-Authenticate sent. */
  reauth: boolean;
  /** Seconds for Retry-After, when the app should simply try again later. */
  retryAfter: number | null;
};

export function aiFailureShape(kind: AiFailureKind): AiFailureShape {
  switch (kind) {
    case "paused":
      return { status: 503, code: "temporarily_unavailable", reauth: false, retryAfter: AI_PAUSE_RETRY_AFTER_S };
    case "not_allowed":
      return { status: 403, code: "insufficient_scope", reauth: false, retryAfter: null };
    case "invalid":
      return { status: 401, code: "invalid_token", reauth: true, retryAfter: null };
  }
}

/**
 * Response headers for a refused /api/mcp call. WWW-Authenticate (which sends an app back through
 * sign-in) only for a dead connection; Retry-After only while paused.
 */
export function aiFailureHeaders(
  failure: Pick<AiFailureShape, "reauth" | "retryAfter">,
  wwwAuthenticate: () => string,
): Record<string, string> {
  const headers: Record<string, string> = { "Cache-Control": "no-store" };
  if (failure.reauth) headers["WWW-Authenticate"] = wwwAuthenticate();
  if (failure.retryAfter != null) headers["Retry-After"] = String(failure.retryAfter);
  return headers;
}

/** Token endpoint answers that keep the app's refresh token (RFC 6749 body). */
export const TOKEN_PAUSED = Object.freeze({
  status: 503 as const,
  error: "temporarily_unavailable",
  description: AI_PAUSED_MESSAGE,
  headers: Object.freeze({ "Retry-After": String(AI_PAUSE_RETRY_AFTER_S) }),
});

export const TOKEN_NOT_ALLOWED = Object.freeze({
  status: 403 as const,
  error: "access_denied",
  description: AI_NOT_ALLOWED_NOW_MESSAGE,
});

/** Plain words for a stored revoke_reason, shown next to "Disconnected". */
export function revokeReasonLabel(reason: string | null | undefined): string | null {
  switch ((reason ?? "").trim()) {
    case "":
      return null;
    case "replaced by reconnect":
      return "replaced when the app connected again";
    case "disconnect everyone":
      return "an admin disconnected everyone";
    default:
      return reason!.trim().slice(0, 120);
  }
}

/**
 * The app name reconnecting compares (Oct 27, 2026, item 14): trimmed, runs of whitespace read as
 * one space, lower case, and cut to the 100 characters a connection stores. Some apps (Cursor)
 * register a new client_id every time they connect, so "the same app" is the same client_id OR the
 * same name. An empty name only ever matches by client_id.
 */
export function normalizeAiAppName(name: string | null | undefined): string {
  return (name ?? "").slice(0, 100).replace(/\s+/g, " ").trim().toLowerCase();
}

/** The same normalization in SQL, for a column or parameter (`expr` is trusted SQL, never input). */
export function normalizeAiAppNameSql(expr: string): string {
  return `lower(btrim(regexp_replace(left(${expr}, 100), '\\s+', ' ', 'g')))`;
}

/** Whether a live connection is replaced when this person connects this app again. */
export function replacedByReconnect(
  existing: { clientId: string | null; name: string | null },
  incoming: { clientId: string; name: string },
): boolean {
  if (existing.clientId && existing.clientId === incoming.clientId) return true;
  const name = normalizeAiAppName(incoming.name);
  return name.length > 0 && normalizeAiAppName(existing.name) === name;
}
