import "server-only";

import { hasRole, isAppRole, type AppRole } from "./auth-rules";
import { getConnection } from "./ai-connections";
import {
  connectionCanEverUse,
  connectionSwitchRefusal,
  isToolSwitchRole,
  roleSwitchRefusal,
  switchChangesFromForm,
  type SwitchActor,
} from "./ai-tool-access";
import { connectionAccessNow } from "./ai-connection-view";
import {
  listConnectionToolSwitches,
  listRoleToolSwitches,
  saveConnectionToolSwitches,
  saveRoleToolSwitches,
  toolSwitchesReady,
  TOOL_SWITCHES_NOT_READY,
} from "./ai-tool-switches";
import { toolTitle } from "./mcp-catalog";
import { isToolName, toolRuleFor } from "./mcp-tool-rules";

/**
 * Saves a tool switch form from AI connections (the owner) or Settings (an admin). Only tools the
 * form showed can change, every change is checked with the rules in lib/ai-tool-access.ts, and
 * nothing is saved if one is refused.
 */

export type ApplyResult = { ok: true; changed: number } | { ok: false; error: string };

type Person = { id: string; email: string; role: AppRole };

function knownTools(values: readonly string[]): string[] {
  return values.filter(isToolName);
}

export async function applyConnectionSwitchForm(input: {
  connectionId: string;
  shown: readonly string[];
  ticked: readonly string[];
  person: Person;
  /**
   * "owner": the person's own connection, from AI connections (an owner who is an admin may also
   * change admin locks there). "admin": any connection, from Settings.
   */
  as: "owner" | "admin";
}): Promise<ApplyResult> {
  const row = await getConnection(input.connectionId);
  if (!row || (input.as === "owner" && row.user_id !== input.person.id)) return { ok: false, error: "That connection was not found." };
  if (row.revoked_at) return { ok: false, error: "That connection is disconnected." };
  if (!isAppRole(row.role)) return { ok: false, error: "That connection's person has no ALMDAM role." };
  if (!(await toolSwitchesReady())) return { ok: false, error: TOOL_SWITCHES_NOT_READY };
  const [{ levels, capabilities, collectionGrants }, current] = await Promise.all([connectionAccessNow(row, row.role, row.active), listConnectionToolSwitches(row.id)]);
  const stored = new Map(current.map((item) => [item.tool, item]));
  // The form only shows tools this connection could use; anything else posted is ignored.
  const changes = switchChangesFromForm({
    shown: knownTools(input.shown).filter((tool) => connectionCanEverUse(levels, row.role as AppRole, toolRuleFor(tool)!, capabilities, collectionGrants)),
    ticked: knownTools(input.ticked),
    off: current.map((item) => item.tool),
  });
  if (changes.length === 0) return { ok: true, changed: 0 };
  const actor: SwitchActor =
    input.as === "owner" && !hasRole(input.person.role, "admin") ? { kind: "owner" } : { kind: "admin", actorUserId: input.person.id };
  for (const change of changes) {
    const item = stored.get(change.tool);
    const reason = connectionSwitchRefusal({
      actor,
      rule: toolRuleFor(change.tool)!,
      enable: change.enable,
      target: {
        connectionId: row.id,
        ownerUserId: row.user_id,
        role: row.role,
        levels,
        capabilities,
        collectionGrants,
        current: item ? { enabled: false, locked: item.locked } : null,
      },
    });
    if (reason) return { ok: false, error: `${toolTitle(change.tool)}: ${reason}` };
  }
  await saveConnectionToolSwitches({
    connection: { id: row.id, name: row.name, ownerEmail: row.email },
    changes: changes.map((change) => ({ ...change, title: toolTitle(change.tool) })),
    lockOff: input.as === "admin" && row.user_id !== input.person.id,
    actor: { id: input.person.id, email: input.person.email },
  });
  return { ok: true, changed: changes.length };
}

export async function applyRoleSwitchForm(input: {
  role: string;
  shown: readonly string[];
  ticked: readonly string[];
  person: Person;
}): Promise<ApplyResult> {
  if (!isToolSwitchRole(input.role)) return { ok: false, error: "Pick a role." };
  if (!(await toolSwitchesReady())) return { ok: false, error: TOOL_SWITCHES_NOT_READY };
  const role = input.role;
  const current = (await listRoleToolSwitches())[role];
  const changes = switchChangesFromForm({
    shown: knownTools(input.shown),
    ticked: knownTools(input.ticked),
    off: current.map((item) => item.tool),
  });
  if (changes.length === 0) return { ok: true, changed: 0 };
  for (const change of changes) {
    const reason = roleSwitchRefusal({
      actor: { kind: "admin", actorUserId: input.person.id },
      role,
      rule: toolRuleFor(change.tool)!,
      enable: change.enable,
    });
    if (reason) return { ok: false, error: `${toolTitle(change.tool)}: ${reason}` };
  }
  await saveRoleToolSwitches({
    role,
    changes: changes.map((change) => ({ ...change, title: toolTitle(change.tool) })),
    actor: { id: input.person.id, email: input.person.email },
  });
  return { ok: true, changed: changes.length };
}
