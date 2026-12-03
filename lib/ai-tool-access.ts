/**
 * Per-tool switches for AI apps. Pure: no database, cookies, or network.
 *
 * On top of the level, role, and module checks in lib/mcp-tool-rules.ts, single tools can be
 * turned off:
 *   - for everyone with a role (admins, in Settings → Integrations → AI apps), and
 *   - for one connection (the person who connected it, on their AI connections page, or an admin).
 * A tool is listed and runs only when the level, role, and module allow it and nothing turned it
 * off. Turning a tool back on only removes a switch: it never gives a connection more than its
 * level and the person's role allow. An admin's switch on someone else's connection is locked, so
 * the owner cannot turn it back on. An AI app can never turn a tool back on for its own
 * connection, another connection of the same person, or that person's role.
 */

import { hasRole, type AppRole } from "./auth-rules";
import { AI_LEVEL_MIN_ROLE, hasLevel, levelsLabel, type AiLevel } from "./ai-levels";
import { CAPABILITY_INFO, roleHasByDefault, type Capability } from "./access-grant-rules";
import type { CollectionGrant } from "./collection-access-rules";
import { callerMeetsRule, ruleCapabilities, toolRuleAllows, type ToolCaller, type ToolRule } from "./mcp-tool-rules";

/** Roles whose tools an admin can switch. Guests never connect an AI app. */
export const TOOL_SWITCH_ROLES = ["viewer", "contributor", "approver", "admin"] as const;
export type ToolSwitchRole = (typeof TOOL_SWITCH_ROLES)[number];

export function isToolSwitchRole(value: unknown): value is ToolSwitchRole {
  return typeof value === "string" && (TOOL_SWITCH_ROLES as readonly string[]).includes(value);
}

export const ROLE_PLURAL_WORDS: Record<AppRole, string> = {
  guest: "Guests",
  viewer: "Viewers",
  contributor: "Contributors",
  approver: "Approvers",
  admin: "Admins",
};

const ROLE_WORD: Record<AppRole, string> = {
  guest: "Guest",
  viewer: "Viewer",
  contributor: "Contributor",
  approver: "Approver",
  admin: "Admin",
};

export const LEVEL_WORD: Record<AiLevel, string> = { read: "Read", contribute: "Contribute", review: "Review", admin: "Admin" };

/** Tools turned off for one call: by an admin for the person's role, and for this connection. */
export type ToolSwitches = {
  roleOff: readonly string[];
  connectionOff: readonly string[];
};

export const NO_SWITCHES: ToolSwitches = { roleOff: [], connectionOff: [] };

export type ToolBlockKind = "level" | "role" | "feature_off" | "role_off" | "connection_off";

export type ToolBlock = { kind: ToolBlockKind; message: string };

/**
 * Why this caller cannot use a tool right now, in plain words, or null when it can. The order is
 * the order a person would fix it in: level, role, the feature being off, then the switches.
 */
export function toolBlock(input: {
  tool: string;
  title: string;
  rule: ToolRule;
  caller: ToolCaller;
  switches: ToolSwitches;
  /** Where the person manages this connection, for the connection message. */
  manageUrl?: string;
}): ToolBlock | null {
  const { rule, caller, title } = input;
  const name = `“${title}” (${input.tool})`;
  if (!hasLevel(caller.levels, rule.level)) {
    return {
      kind: "level",
      message: `This connection can’t use ${name}: it needs the ${LEVEL_WORD[rule.level]} level, and this connection has ${levelsLabel(caller.levels)}. The person can connect the app again and tick ${LEVEL_WORD[rule.level]}, if their role and limits allow it.`,
    };
  }
  if (!callerMeetsRule(rule, caller)) {
    const needs = ruleCapabilities(rule);
    if (needs.length > 0) {
      const words = needs.map((capability) => `“${CAPABILITY_INFO[capability].label}”`).join(" and ");
      return {
        kind: "role",
        message: `${name} needs ${words} in ALMDAM, and the person this app acts for does not have ${needs.length > 1 ? "both" : "it"} right now. An admin can change that in Admin, Access.`,
      };
    }
    return {
      kind: "role",
      message: `${name} needs the ALMDAM role ${ROLE_WORD[rule.minRole]} or higher. The person this app acts for is ${ROLE_WORD[caller.role]}.`,
    };
  }
  if (rule.module && !rule.module(caller.flags, caller.role)) {
    return {
      kind: "feature_off",
      message: `${name} is not available because that part of ALMDAM is turned off in Settings.`,
    };
  }
  if (input.switches.roleOff.includes(input.tool)) {
    return {
      kind: "role_off",
      message: `An admin turned ${name} off for AI apps of ${ROLE_PLURAL_WORDS[caller.role]}. Ask an admin if you need it.`,
    };
  }
  if (input.switches.connectionOff.includes(input.tool)) {
    return {
      kind: "connection_off",
      message: `${name} is turned off for this AI connection.${input.manageUrl ? ` The person can see why at ${input.manageUrl}.` : ""}`,
    };
  }
  return null;
}

/** True when the level, role, module, and both switches allow the tool. */
export function toolUsable(tool: string, rule: ToolRule, caller: ToolCaller, switches: ToolSwitches): boolean {
  return toolRuleAllows(rule, caller) && !switches.roleOff.includes(tool) && !switches.connectionOff.includes(tool);
}

/** Tools this caller may use right now: the gating table minus role switches minus connection switches. */
export function effectiveToolNames<T extends string>(
  names: readonly T[],
  rules: Readonly<Record<T, ToolRule>>,
  caller: ToolCaller,
  switches: ToolSwitches,
): T[] {
  return names.filter((name) => toolUsable(name, rules[name], caller, switches));
}

/**
 * Whether a role could ever use a tool, ignoring admin limits and modules: the role is at least
 * the tool's role (for a capability tool: the role has it by default) and can hold the tool's
 * level. Only these get a switch for that role.
 */
export function roleCanEverUse(role: AppRole, rule: ToolRule): boolean {
  const needs = ruleCapabilities(rule);
  const roleOk = needs.length > 0 ? needs.every((capability) => roleHasByDefault(role, capability)) : hasRole(role, rule.minRole);
  return role !== "guest" && roleOk && hasRole(role, AI_LEVEL_MIN_ROLE[rule.level]);
}

/**
 * Whether a connection could use a tool with every switch on: its levels right now and what the
 * person can do (their role, or for a capability tool their capabilities; missing means the role's
 * defaults; modules ignored, a feature can be turned back on). Turning a tool back on for a
 * connection is only offered for these.
 */
export function connectionCanEverUse(
  levels: readonly AiLevel[],
  role: AppRole,
  rule: ToolRule,
  capabilities?: readonly Capability[],
  /** Collections the person was added to (they open the collection tools without View Collections). */
  collectionGrants?: readonly CollectionGrant[],
): boolean {
  return hasLevel(levels, rule.level) && callerMeetsRule(rule, { role, capabilities, collectionGrants });
}

// ---------------------------------------------------------------------------
// Who may switch what
// ---------------------------------------------------------------------------

/**
 * Who is changing a switch:
 *   - "owner": the person who connected it, on their AI connections page.
 *   - "admin": an admin in ALMDAM (Settings).
 *   - "ai": an AI app with the Admin level, acting for `actorUserId`.
 */
export type SwitchActor =
  | { kind: "owner" }
  | { kind: "admin"; actorUserId: string }
  | { kind: "ai"; actorUserId: string; actorRole: AppRole; connectionId: string };

export type ConnectionSwitchTarget = {
  connectionId: string;
  ownerUserId: string;
  role: AppRole;
  /** The connection's levels right now (granted, cut to the person's role and limits). */
  levels: readonly AiLevel[];
  /** What the person can do right now (role defaults plus access grants); missing: role defaults. */
  capabilities?: readonly Capability[];
  /** Collections the person was added to. */
  collectionGrants?: readonly CollectionGrant[];
  /** The stored switch for this tool, if any. */
  current: { enabled: boolean; locked: boolean } | null;
};

/** Plain reason a connection switch change is refused, or null. */
export function connectionSwitchRefusal(input: {
  actor: SwitchActor;
  rule: ToolRule;
  target: ConnectionSwitchTarget;
  enable: boolean;
}): string | null {
  const { actor, target } = input;
  if (!input.enable) return null;
  if (actor.kind === "ai") {
    if (actor.connectionId === target.connectionId) {
      return "An AI app can never turn a tool back on for its own connection. The person can do it on their AI apps page (Account, then AI apps).";
    }
    if (actor.actorUserId === target.ownerUserId) {
      return "An AI app can never turn a tool back on for another AI connection of the person it acts for. They can do it on their AI apps page (Account, then AI apps).";
    }
  }
  if (actor.kind === "owner" && target.current?.locked && target.current.enabled === false) {
    return "An admin turned this tool off for your connection. Ask an admin if you need it.";
  }
  if (!connectionCanEverUse(target.levels, target.role, input.rule, target.capabilities, target.collectionGrants)) {
    return `This connection can’t use that tool anyway: it needs the ${LEVEL_WORD[input.rule.level]} level and the role ${ROLE_WORD[input.rule.minRole]}. Turning it on would not change anything.`;
  }
  return null;
}

/** Plain reason a role switch change is refused, or null. */
export function roleSwitchRefusal(input: { actor: SwitchActor; role: string; rule: ToolRule; enable: boolean }): string | null {
  if (!isToolSwitchRole(input.role)) return "Pick viewer, contributor, approver, or admin. Guests can never connect an AI app.";
  if (input.actor.kind === "owner") return "Only admins can turn tools on or off for a role.";
  if (!roleCanEverUse(input.role, input.rule)) {
    return `${ROLE_PLURAL_WORDS[input.role]} can’t use that tool anyway, so there is nothing to switch.`;
  }
  if (input.enable && input.actor.kind === "ai" && input.actor.actorRole === input.role) {
    return "An AI app can never turn a tool back on for the role of the person it acts for. An admin can do it in Settings, Integrations.";
  }
  return null;
}

/**
 * Whether a connection switch is locked after this change: an admin turning a tool off on someone
 * else's connection locks it, so the owner cannot turn it back on. Turning a tool on unlocks it.
 */
export function lockedAfterChange(input: { enable: boolean; byAdmin: boolean; ownConnection: boolean }): boolean {
  return !input.enable && input.byAdmin && !input.ownConnection;
}

/**
 * Switch changes from a form: one checkbox per tool that was shown (`shown`), ticked when on.
 * Returns only the tools whose state changes. Tools not shown keep what they had.
 */
export function switchChangesFromForm(input: {
  shown: readonly string[];
  ticked: readonly string[];
  /** Tools currently off. */
  off: readonly string[];
}): { tool: string; enable: boolean }[] {
  const ticked = new Set(input.ticked);
  const off = new Set(input.off);
  const out: { tool: string; enable: boolean }[] = [];
  for (const tool of new Set(input.shown)) {
    const wantOn = ticked.has(tool);
    const isOn = !off.has(tool);
    if (wantOn !== isOn) out.push({ tool, enable: wantOn });
  }
  return out;
}

/**
 * The tool name, request id, and arguments of a JSON-RPC `tools/call` request, or null for any
 * other message (responses, notifications, other methods, or a malformed call).
 */
export function toolCallRequest(message: unknown): { id: string | number; name: string; args: Record<string, unknown> } | null {
  if (!message || typeof message !== "object" || Array.isArray(message)) return null;
  const row = message as { method?: unknown; id?: unknown; params?: unknown };
  if (row.method !== "tools/call") return null;
  if (typeof row.id !== "string" && typeof row.id !== "number") return null;
  const params = row.params as { name?: unknown; arguments?: unknown } | null | undefined;
  if (!params || typeof params !== "object" || typeof params.name !== "string") return null;
  const args =
    params.arguments && typeof params.arguments === "object" && !Array.isArray(params.arguments)
      ? (params.arguments as Record<string, unknown>)
      : {};
  return { id: row.id, name: params.name, args };
}

// ---------------------------------------------------------------------------
// Switch forms: grouped rows for Settings and AI connections
// ---------------------------------------------------------------------------

export type SwitchCatalogEntry = { name: string; title: string; summary: string; level: AiLevel; minRole: AppRole };

export type SwitchRowView = {
  name: string;
  title: string;
  summary: string;
  on: boolean;
  /** False when this viewer cannot change it here; `note` says why. */
  editable: boolean;
  note: string | null;
};

export type SwitchGroupView = { level: AiLevel; label: string; tools: SwitchRowView[] };

const LEVEL_ORDER: readonly AiLevel[] = ["read", "contribute", "review", "admin"];

function grouped(rows: readonly (SwitchRowView & { level: AiLevel })[]): SwitchGroupView[] {
  return LEVEL_ORDER.map((level) => ({
    level,
    label: LEVEL_WORD[level],
    tools: rows
      .filter((row) => row.level === level)
      .map((row) => ({ name: row.name, title: row.title, summary: row.summary, on: row.on, editable: row.editable, note: row.note })),
  })).filter((group) => group.tools.length > 0);
}

/**
 * Rows for one connection's switches: only tools the connection could use with every switch on
 * (its level and the person's role). Tools an admin turned off for the role cannot be turned on
 * here; an admin's lock on the connection can only be changed by an admin.
 */
export function connectionSwitchGroups(input: {
  catalog: readonly SwitchCatalogEntry[];
  ruleFor: (name: string) => ToolRule | null;
  levels: readonly AiLevel[];
  role: AppRole;
  /** What the person can do right now (role defaults plus access grants); missing: role defaults. */
  capabilities?: readonly Capability[];
  /** Collections the person was added to. */
  collectionGrants?: readonly CollectionGrant[];
  flags: ToolCaller["flags"];
  roleOff: readonly string[];
  connectionOff: readonly { tool: string; locked: boolean }[];
  viewer: "owner" | "admin";
}): SwitchGroupView[] {
  const rows: (SwitchRowView & { level: AiLevel })[] = [];
  for (const entry of input.catalog) {
    const rule = input.ruleFor(entry.name);
    if (!rule || !connectionCanEverUse(input.levels, input.role, rule, input.capabilities, input.collectionGrants)) continue;
    const stored = input.connectionOff.find((row) => row.tool === entry.name);
    const roleOff = input.roleOff.includes(entry.name);
    const lockedForViewer = Boolean(stored?.locked) && input.viewer === "owner";
    const featureOff = rule.module ? !rule.module(input.flags, input.role) : false;
    rows.push({
      level: entry.level,
      name: entry.name,
      title: entry.title,
      summary: entry.summary,
      on: !stored && !roleOff,
      editable: !roleOff && !lockedForViewer,
      note: roleOff
        ? `Turned off for ${ROLE_PLURAL_WORDS[input.role]} by an admin`
        : lockedForViewer
          ? "Turned off by an admin"
          : stored?.locked
            ? "Turned off by an admin (locked for the owner)"
            : featureOff
              ? "That feature is off in Settings right now"
              : null,
    });
  }
  return grouped(rows);
}

/** Rows for one role's switches: only tools that role could ever use. */
export function roleSwitchGroups(input: {
  catalog: readonly SwitchCatalogEntry[];
  ruleFor: (name: string) => ToolRule | null;
  role: ToolSwitchRole;
  roleOff: readonly string[];
}): SwitchGroupView[] {
  const rows: (SwitchRowView & { level: AiLevel })[] = [];
  for (const entry of input.catalog) {
    const rule = input.ruleFor(entry.name);
    if (!rule || !roleCanEverUse(input.role, rule)) continue;
    rows.push({
      level: entry.level,
      name: entry.name,
      title: entry.title,
      summary: entry.summary,
      on: !input.roleOff.includes(entry.name),
      editable: true,
      note: null,
    });
  }
  return grouped(rows);
}
