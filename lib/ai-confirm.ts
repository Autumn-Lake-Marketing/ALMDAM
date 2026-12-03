import "server-only";

import { db } from "./db";
import { CONFIRM_TTL_MS, checkConfirmToken, confirmArgsHash, type ConfirmCheck, type ConfirmRow } from "./ai-confirm-rules";
import { hashToken, newToken } from "./ai-tokens";

/**
 * Two-step confirmation for AI tools that change or remove a lot (see lib/ai-confirm-rules.ts).
 * Phase 1 tools are read-only and do not call these yet; Contribute, Review, and Admin tools will.
 */

/** New five-minute, single-use code for this connection, tool, and arguments. */
export async function issueConfirmToken(
  connectionId: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<{ token: string; expiresAt: string }> {
  const token = newToken("code");
  const expiresAt = new Date(Date.now() + CONFIRM_TTL_MS).toISOString();
  await db().query(
    `insert into asset_library.ai_confirm_tokens (token_hash, connection_id, tool, args_hash, expires_at)
     values ($1, $2::uuid, $3, $4, $5::timestamptz)`,
    [hashToken(token), connectionId, tool, confirmArgsHash(tool, args), expiresAt],
  );
  return { token, expiresAt };
}

/**
 * Accepts the code at most once. The row is marked used in the same statement that checks it,
 * so two racing calls cannot both pass. On a refusal, says why in plain words.
 */
export async function consumeConfirmToken(
  token: string,
  connectionId: string,
  tool: string,
  args: Record<string, unknown>,
): Promise<ConfirmCheck> {
  const argsHash = confirmArgsHash(tool, args);
  const tokenHash = hashToken(token);
  const { rowCount } = await db().query(
    `update asset_library.ai_confirm_tokens
        set used_at = now()
      where token_hash = $1
        and connection_id = $2::uuid
        and tool = $3
        and args_hash = $4
        and used_at is null
        and expires_at > now()`,
    [tokenHash, connectionId, tool, argsHash],
  );
  if ((rowCount ?? 0) > 0) return "ok";
  const { rows } = await db().query<ConfirmRow>(
    `select connection_id::text as connection_id, tool, args_hash, expires_at, used_at
       from asset_library.ai_confirm_tokens
      where token_hash = $1`,
    [tokenHash],
  );
  const check = checkConfirmToken(rows[0], { connectionId, tool, argsHash, now: Date.now() });
  return check === "ok" ? "used" : check;
}
