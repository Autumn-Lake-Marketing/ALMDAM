import "server-only";

import { cache } from "react";
import { logAudit } from "./audit";
import { db } from "./db";
import type { AppRole } from "./auth-rules";
import { NO_SWITCHES, ROLE_PLURAL_WORDS, TOOL_SWITCH_ROLES, isToolSwitchRole, type ToolSwitchRole, type ToolSwitches } from "./ai-tool-access";
import { isToolName } from "./mcp-tool-rules";
import { isMissingRelation } from "./pg-errors";

/**
 * Database side of the per-tool switches (lib/ai-tool-access.ts has the rules). Switches are
 * never deleted: turning a tool back on sets enabled = true. Before the migration is applied,
 * reads return "nothing switched off" and saves refuse with TOOL_SWITCHES_NOT_READY.
 */

export const TOOL_SWITCHES_NOT_READY =
  "Tool switches are not set up in the database yet. Apply the migration 20261017120000_ai_tool_switches.sql, then try again.";

export class ToolSwitchesNotReady extends Error {
  constructor() {
    super(TOOL_SWITCHES_NOT_READY);
  }
}

function cleanTools(rows: readonly { tool: string }[]): string[] {
  return rows.map((row) => row.tool).filter(isToolName);
}

/**
 * Tools turned off for this call: for the person's role and for this connection. Read again on
 * every MCP request. A database without the tables reads as nothing switched off.
 */
export async function getToolSwitches(role: AppRole, connectionId: string): Promise<ToolSwitches> {
  try {
    const { rows } = await db().query<{ scope: "role" | "connection"; tool: string }>(
      `select 'role' as scope, tool from asset_library.ai_role_tool_switches where role = $1 and not enabled
       union all
       select 'connection' as scope, tool from asset_library.ai_connection_tool_switches
        where connection_id = $2::uuid and not enabled`,
      [isToolSwitchRole(role) ? role : null, connectionId],
    );
    return {
      roleOff: cleanTools(rows.filter((row) => row.scope === "role")),
      connectionOff: cleanTools(rows.filter((row) => row.scope === "connection")),
    };
  } catch (error) {
    if (isMissingRelation(error)) return NO_SWITCHES;
    throw error;
  }
}

export type SwitchRow = {
  tool: string;
  enabled: boolean;
  locked: boolean;
  updated_at: string;
  updated_by_email: string;
};

/** Whether the switch tables exist (the migration is applied). */
export const toolSwitchesReady = cache(async (): Promise<boolean> => {
  try {
    await db().query(`select 1 from asset_library.ai_role_tool_switches limit 1`);
    await db().query(`select 1 from asset_library.ai_connection_tool_switches limit 1`);
    return true;
  } catch (error) {
    if (isMissingRelation(error)) return false;
    throw error;
  }
});

/** Every role's switched-off tools, for Settings. Missing tables read as none. */
export async function listRoleToolSwitches(): Promise<Record<ToolSwitchRole, SwitchRow[]>> {
  const out = Object.fromEntries(TOOL_SWITCH_ROLES.map((role) => [role, [] as SwitchRow[]])) as Record<ToolSwitchRole, SwitchRow[]>;
  try {
    const { rows } = await db().query<SwitchRow & { role: string }>(
      `select role, tool, enabled, false as locked, updated_at::text as updated_at, updated_by_email
         from asset_library.ai_role_tool_switches
        where not enabled
        order by role, tool`,
    );
    for (const row of rows) {
      if (isToolSwitchRole(row.role) && isToolName(row.tool)) out[row.role].push(row);
    }
    return out;
  } catch (error) {
    if (isMissingRelation(error)) return out;
    throw error;
  }
}

/** Switched-off tools on one connection. */
export async function listConnectionToolSwitches(connectionId: string): Promise<SwitchRow[]> {
  try {
    const { rows } = await db().query<SwitchRow>(
      `select tool, enabled, locked, updated_at::text as updated_at, updated_by_email
         from asset_library.ai_connection_tool_switches
        where connection_id = $1::uuid and not enabled
        order by tool`,
      [connectionId],
    );
    return rows.filter((row) => isToolName(row.tool));
  } catch (error) {
    if (isMissingRelation(error)) return [];
    throw error;
  }
}

/** How many tools are switched off on each connection, for the admin list. */
export async function countConnectionSwitchesOff(connectionIds: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (connectionIds.length === 0) return out;
  try {
    const { rows } = await db().query<{ connection_id: string; n: number }>(
      `select connection_id::text as connection_id, count(*)::int as n
         from asset_library.ai_connection_tool_switches
        where connection_id = any($1::uuid[]) and not enabled
        group by connection_id`,
      [connectionIds],
    );
    for (const row of rows) out.set(row.connection_id, row.n);
    return out;
  } catch (error) {
    if (isMissingRelation(error)) return out;
    throw error;
  }
}

export type SwitchChange = { tool: string; enable: boolean; title?: string };

export type SwitchAuditActor = {
  id: string | null;
  email: string;
  /** Set when an AI app made the change: its connection. */
  aiConnectionId?: string | null;
};

function toolWords(change: SwitchChange): string {
  return change.title ? `“${change.title}” (${change.tool})` : change.tool;
}

/** Saves role switches in one transaction and writes one Activity row per tool. */
export async function saveRoleToolSwitches(input: {
  role: ToolSwitchRole;
  changes: readonly SwitchChange[];
  actor: SwitchAuditActor;
}): Promise<void> {
  if (input.changes.length === 0) return;
  const kind = input.actor.aiConnectionId ? "ai" : "user";
  const client = await db().connect();
  try {
    await client.query("begin");
    for (const change of input.changes) {
      await client.query(
        `insert into asset_library.ai_role_tool_switches (role, tool, enabled, updated_at, updated_by_email, updated_by_kind)
         values ($1, $2, $3, now(), $4, $5)
         on conflict (role, tool) do update
           set enabled = excluded.enabled, updated_at = now(),
               updated_by_email = excluded.updated_by_email, updated_by_kind = excluded.updated_by_kind`,
        [input.role, change.tool, change.enable, input.actor.email, kind],
      );
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (isMissingRelation(error)) throw new ToolSwitchesNotReady();
    throw error;
  } finally {
    client.release();
  }
  logAudit(
    input.changes.map((change) => ({
      actorUserId: input.actor.id,
      actorEmail: input.actor.email,
      ...(input.actor.aiConnectionId ? { actorKind: "ai" as const, aiConnectionId: input.actor.aiConnectionId } : {}),
      action: "ai.tool_switch",
      entityType: "setting" as const,
      entityId: `ai_tools_${input.role}`,
      before: { enabled: !change.enable },
      after: { tool: change.tool, enabled: change.enable, role: input.role },
      summary: `Turned AI tool ${toolWords(change)} ${change.enable ? "back on" : "off"} for ${ROLE_PLURAL_WORDS[input.role]} by ${input.actor.email}`,
    })),
  );
}

/**
 * Saves switches on one connection in one transaction. `lockOff` marks tools turned off by an
 * admin on someone else's connection, so the owner cannot turn them back on.
 */
export async function saveConnectionToolSwitches(input: {
  connection: { id: string; name: string; ownerEmail: string };
  changes: readonly SwitchChange[];
  lockOff: boolean;
  actor: SwitchAuditActor;
}): Promise<void> {
  if (input.changes.length === 0) return;
  const kind = input.actor.aiConnectionId ? "ai" : "user";
  const client = await db().connect();
  try {
    await client.query("begin");
    for (const change of input.changes) {
      await client.query(
        `insert into asset_library.ai_connection_tool_switches
           (connection_id, tool, enabled, locked, updated_at, updated_by_email, updated_by_kind)
         values ($1::uuid, $2, $3, $4, now(), $5, $6)
         on conflict (connection_id, tool) do update
           set enabled = excluded.enabled, locked = excluded.locked, updated_at = now(),
               updated_by_email = excluded.updated_by_email, updated_by_kind = excluded.updated_by_kind`,
        [input.connection.id, change.tool, change.enable, !change.enable && input.lockOff, input.actor.email, kind],
      );
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    if (isMissingRelation(error)) throw new ToolSwitchesNotReady();
    throw error;
  } finally {
    client.release();
  }
  const name = input.connection.name.slice(0, 60);
  const owner = input.connection.ownerEmail.toLowerCase() === input.actor.email.toLowerCase() ? "" : ` of ${input.connection.ownerEmail}`;
  logAudit(
    input.changes.map((change) => ({
      actorUserId: input.actor.id,
      actorEmail: input.actor.email,
      // AI rows carry the acting connection; people's rows carry the connection they changed.
      ...(input.actor.aiConnectionId
        ? { actorKind: "ai" as const, aiConnectionId: input.actor.aiConnectionId }
        : { aiConnectionId: input.connection.id }),
      action: "ai.tool_switch",
      entityType: "ai_connection" as const,
      entityId: input.connection.id,
      before: { enabled: !change.enable },
      after: { tool: change.tool, enabled: change.enable, locked: !change.enable && input.lockOff },
      summary: `Turned AI tool ${toolWords(change)} ${change.enable ? "back on" : "off"} for AI connection “${name}”${owner} by ${input.actor.email}`,
    })),
  );
}

/** The stored switch for one tool on one connection, or null. */
export async function getConnectionSwitch(connectionId: string, tool: string): Promise<{ enabled: boolean; locked: boolean } | null> {
  try {
    const { rows } = await db().query<{ enabled: boolean; locked: boolean }>(
      `select enabled, locked from asset_library.ai_connection_tool_switches where connection_id = $1::uuid and tool = $2`,
      [connectionId, tool],
    );
    return rows[0] ?? null;
  } catch (error) {
    if (isMissingRelation(error)) return null;
    throw error;
  }
}
