import "server-only";

import { cache } from "react";
import type { PoolClient } from "pg";
import { isAppRole, type AppRole } from "./auth-rules";
import { effectiveCapabilities, type Capability } from "./access-grant-rules";
import { loadGrantRowsFor } from "./access-grants";
import {
  AI_ROLE_LIMIT_KEYS,
  aiRoleLimitKey,
  isAiLevelLimit,
  roleLimitsFromSettings,
  DEFAULT_AI_ROLE_LIMITS,
  type AiLevelLimit,
} from "./ai-levels";
import { db } from "./db";
import { isMissingRelation } from "./pg-errors";

/** Highest AI level each role may grant. Missing keys and a missing table read as the defaults. */
export const getAiRoleLimits = cache(async (): Promise<Record<AppRole, AiLevelLimit>> => {
  try {
    const { rows } = await db().query<{ key: string; value: unknown }>(
      `select key, value from asset_library.app_settings where key = any($1::text[])`,
      [AI_ROLE_LIMIT_KEYS],
    );
    return roleLimitsFromSettings(rows);
  } catch (error) {
    if (isMissingRelation(error)) return { ...DEFAULT_AI_ROLE_LIMITS };
    throw error;
  }
});

export async function saveAiRoleLimit(
  role: Exclude<AppRole, "guest">,
  limit: AiLevelLimit,
  updatedByEmail: string,
  client?: PoolClient,
): Promise<void> {
  if (!isAiLevelLimit(limit)) throw new Error("Unknown AI level.");
  await (client ?? db()).query(
    `insert into asset_library.app_settings (key, value, updated_at, updated_by_email)
     values ($1, to_jsonb($2::text), now(), $3)
     on conflict (key) do update
       set value = excluded.value, updated_at = now(), updated_by_email = excluded.updated_by_email`,
    [aiRoleLimitKey(role), limit, updatedByEmail],
  );
}

/** This person's admin limit, or null when they follow their role. Missing table reads as none set. */
export async function getAiOverride(userId: string): Promise<AiLevelLimit | null> {
  try {
    const { rows } = await db().query<{ max_level: string | null }>(
      `select max_level from asset_library.ai_user_overrides where user_id = $1::uuid`,
      [userId],
    );
    const value = rows[0]?.max_level ?? null;
    return isAiLevelLimit(value) ? value : null;
  } catch (error) {
    if (isMissingRelation(error)) return null;
    throw error;
  }
}

export type AiOverrideRow = {
  user_id: string;
  email: string;
  role: string;
  active: boolean;
  max_level: AiLevelLimit;
  updated_at: string;
  updated_by_email: string | null;
  /** What the person can do right now (role defaults plus access grants). */
  capabilities: Capability[];
};

export async function listAiOverrides(): Promise<AiOverrideRow[]> {
  try {
    const { rows } = await db().query<AiOverrideRow>(
      `select o.user_id::text as user_id, u.email, u.role::text as role, u.active,
              o.max_level, o.updated_at::text as updated_at, o.updated_by_email
         from asset_library.ai_user_overrides o
         join asset_library.app_users u on u.id = o.user_id
        where o.max_level is not null
        order by lower(u.email)`,
    );
    const kept = rows.filter((row) => isAiLevelLimit(row.max_level));
    const grants = await loadGrantRowsFor(kept.map((row) => row.user_id));
    return kept.map((row) => ({
      ...row,
      capabilities: isAppRole(row.role) ? effectiveCapabilities(row.role, grants.get(row.user_id) ?? []) : [],
    }));
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

/** Set (or clear, with null) one person's limit. Returns the previous value. */
export async function saveAiOverride(
  userId: string,
  maxLevel: AiLevelLimit | null,
  updatedByEmail: string,
): Promise<AiLevelLimit | null> {
  const client = await db().connect();
  try {
    await client.query("begin");
    const { rows } = await client.query<{ max_level: string | null }>(
      `select max_level from asset_library.ai_user_overrides where user_id = $1::uuid for update`,
      [userId],
    );
    const previous = rows[0]?.max_level ?? null;
    await client.query(
      `insert into asset_library.ai_user_overrides (user_id, max_level, updated_at, updated_by_email)
       values ($1::uuid, $2, now(), $3)
       on conflict (user_id) do update
         set max_level = excluded.max_level, updated_at = now(), updated_by_email = excluded.updated_by_email`,
      [userId, maxLevel, updatedByEmail],
    );
    await client.query("commit");
    return isAiLevelLimit(previous) ? previous : null;
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
