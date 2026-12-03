import "server-only";

import { isAppRole, type AppRole } from "./auth-rules";
import { getAiOverride, getAiRoleLimits } from "./ai-connector-settings";
import type { AiConnectionRow } from "./ai-connections";
import { effectiveLevels, type AiLevel } from "./ai-levels";
import { effectiveCapabilities, type Capability } from "./access-grant-rules";
import { loadGrantRows } from "./access-grants";
import { loadCollectionGrants } from "./collection-access";
import type { CollectionGrant } from "./collection-access-rules";
import { connectionSwitchGroups, isToolSwitchRole, roleSwitchGroups, type SwitchGroupView, type ToolSwitchRole } from "./ai-tool-access";
import { listConnectionToolSwitches, listRoleToolSwitches, toolSwitchesReady } from "./ai-tool-switches";
import { listRecentAiCalls, loadConnectionUsage } from "./ai-usage";
import { outcomeWords, type UsageDisplay } from "./ai-usage-rules";
import type { FeatureFlags } from "./feature-flags";
import { toolCatalog, toolTitle } from "./mcp-catalog";
import { toolRuleFor } from "./mcp-tool-rules";

/**
 * Data for the AI connection pages (the person's own /account/ai and the admin view in Settings):
 * usage with tool titles, the latest calls, and the tool switch rows. Never tool arguments.
 */

export async function usageDisplays(ids: readonly string[]): Promise<Map<string, UsageDisplay>> {
  const usage = await loadConnectionUsage(ids);
  const out = new Map<string, UsageDisplay>();
  for (const [id, row] of usage) {
    out.set(id, {
      summary: row.summary,
      live: row.live,
      topTools: (row.summary?.topTools ?? []).map((item) => ({ ...item, title: toolTitle(item.tool) })),
    });
  }
  return out;
}

export async function recentCallViews(connectionId: string) {
  const calls = await listRecentAiCalls(connectionId, 20);
  // Only the time, the tool's title, and plain result words leave the server: never the
  // Activity summary or the tool's arguments.
  return calls.map((call) => ({ at: call.at, title: toolTitle(call.tool), result: outcomeWords(call.outcome, call.refusal, call.summary) }));
}

/**
 * The connection's levels right now (granted, cut to the person's role, access grants, and the admin
 * limits) and what the person can do right now (role defaults plus access grants).
 */
export async function connectionAccessNow(
  row: Pick<AiConnectionRow, "user_id" | "levels">,
  role: string,
  active: boolean,
): Promise<{ levels: AiLevel[]; capabilities: Capability[]; collectionGrants: CollectionGrant[] }> {
  const [roleLimits, override, grants, collectionGrants] = await Promise.all([
    getAiRoleLimits(),
    getAiOverride(row.user_id),
    loadGrantRows(row.user_id),
    role === "guest" ? Promise.resolve([]) : loadCollectionGrants(row.user_id),
  ]);
  const capabilities = isAppRole(role) ? effectiveCapabilities(role, grants) : [];
  return { levels: effectiveLevels({ granted: row.levels, role, active, roleLimits, override, capabilities }), capabilities, collectionGrants };
}

/** The connection's levels right now. */
export async function connectionLevelsNow(row: Pick<AiConnectionRow, "user_id" | "levels">, role: string, active: boolean) {
  return (await connectionAccessNow(row, role, active)).levels;
}

export type SwitchView = { ready: boolean; groups: SwitchGroupView[] };

/** Switch rows for one connection, for its owner or an admin. */
export async function connectionSwitchView(input: {
  row: Pick<AiConnectionRow, "id" | "user_id" | "levels">;
  role: string;
  active: boolean;
  flags: FeatureFlags;
  viewer: "owner" | "admin";
}): Promise<SwitchView> {
  const role: AppRole = isAppRole(input.role) ? input.role : "guest";
  const [ready, { levels, capabilities, collectionGrants }, roleSwitches, connectionSwitches] = await Promise.all([
    toolSwitchesReady(),
    connectionAccessNow(input.row, role, input.active),
    listRoleToolSwitches(),
    listConnectionToolSwitches(input.row.id),
  ]);
  return {
    ready,
    groups: connectionSwitchGroups({
      catalog: toolCatalog(),
      ruleFor: toolRuleFor,
      levels,
      role,
      capabilities,
      collectionGrants,
      flags: input.flags,
      roleOff: isToolSwitchRole(role) ? roleSwitches[role].map((item) => item.tool) : [],
      connectionOff: connectionSwitches.map((item) => ({ tool: item.tool, locked: item.locked })),
      viewer: input.viewer,
    }),
  };
}

/** Switch rows for every role, for Settings. */
export async function roleSwitchViews(): Promise<{ ready: boolean; roles: Record<ToolSwitchRole, SwitchGroupView[]> }> {
  const [ready, roleSwitches] = await Promise.all([toolSwitchesReady(), listRoleToolSwitches()]);
  const roles = Object.fromEntries(
    (Object.keys(roleSwitches) as ToolSwitchRole[]).map((role) => [
      role,
      roleSwitchGroups({ catalog: toolCatalog(), ruleFor: toolRuleFor, role, roleOff: roleSwitches[role].map((item) => item.tool) }),
    ]),
  ) as Record<ToolSwitchRole, SwitchGroupView[]>;
  return { ready, roles };
}
