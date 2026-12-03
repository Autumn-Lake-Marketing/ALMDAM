import assert from "node:assert/strict";
import test from "node:test";
import type { AppRole } from "./auth-rules";
import { DEFAULT_AI_ROLE_LIMITS, effectiveLevels, type AiLevel } from "./ai-levels";
import { DEFAULT_FEATURE_FLAGS, type FeatureFlags } from "./feature-flags";
import {
  ALL_TOOL_NAMES,
  ALL_TOOL_RULES,
  READ_TOOL_NAMES,
  READ_TOOL_RULES,
  isToolName,
  isWriteTool,
  toolRuleAllows,
  type ToolName,
} from "./mcp-tool-rules";
import {
  NO_SWITCHES,
  connectionCanEverUse,
  connectionSwitchGroups,
  connectionSwitchRefusal,
  effectiveToolNames,
  lockedAfterChange,
  roleCanEverUse,
  roleSwitchGroups,
  roleSwitchRefusal,
  switchChangesFromForm,
  toolBlock,
  toolCallRequest,
  type SwitchActor,
  type ToolSwitches,
} from "./ai-tool-access";

function flags(patch: Partial<FeatureFlags> = {}): FeatureFlags {
  return { ...DEFAULT_FEATURE_FLAGS, ...patch };
}

function caller(role: AppRole, granted: AiLevel[], patch: Partial<FeatureFlags> = {}) {
  return {
    levels: effectiveLevels({ granted, role, active: true, roleLimits: { ...DEFAULT_AI_ROLE_LIMITS, viewer: "read" }, override: null }),
    role,
    flags: flags(patch),
  };
}

const ALL = [...ALL_TOOL_NAMES] as ToolName[];

test("every tool has exactly one rule and the names are unique", () => {
  assert.equal(new Set(ALL).size, ALL.length);
  for (const name of ALL) assert.ok(ALL_TOOL_RULES[name], name);
  assert.equal(Object.keys(ALL_TOOL_RULES).length, ALL.length);
  assert.ok(isToolName("search_library"));
  assert.ok(!isToolName("drop_database"));
  assert.ok(!isToolName("toString"));
});

test("read tools never write and need Read", () => {
  for (const name of READ_TOOL_NAMES) {
    assert.equal(READ_TOOL_RULES[name].level, "read", name);
    assert.equal(isWriteTool(name), false, name);
  }
  assert.equal(isWriteTool("approve_assets"), true);
  assert.equal(isWriteTool("set_ai_tool_switch"), true);
  assert.equal(isWriteTool("get_ai_usage"), false);
  assert.equal(isWriteTool("read_resource"), false);
});

test("effective tool list = level/role gating minus role switches minus connection switches", () => {
  const cases: {
    label: string;
    role: AppRole;
    granted: AiLevel[];
    switches: ToolSwitches;
    has: string[];
    lacks: string[];
  }[] = [
    {
      label: "no switches: gating only",
      role: "contributor",
      granted: ["read", "contribute"],
      switches: NO_SWITCHES,
      has: ["search_library", "start_upload", "suggest_ai_tags"],
      // Tags after upload are for Approvers and Admins (data model phase 2, M2).
      lacks: ["approve_assets", "list_users", "list_collections", "add_tags", "remove_tags"],
    },
    {
      label: "role switch removes a tool",
      role: "contributor",
      granted: ["read", "contribute"],
      switches: { roleOff: ["start_upload"], connectionOff: [] },
      has: ["search_library", "finish_upload"],
      lacks: ["start_upload"],
    },
    {
      label: "connection switch removes a tool",
      role: "approver",
      granted: ["review"],
      switches: { roleOff: [], connectionOff: ["reject_assets", "get_download_link"] },
      has: ["approve_assets", "search_library"],
      lacks: ["reject_assets", "get_download_link"],
    },
    {
      label: "both switches add up",
      role: "admin",
      granted: ["admin"],
      switches: { roleOff: ["delete_assets"], connectionOff: ["update_setting"] },
      has: ["list_users", "approve_assets"],
      lacks: ["delete_assets", "update_setting"],
    },
    {
      label: "a switch never adds a tool the level does not allow",
      role: "approver",
      granted: ["read"],
      switches: NO_SWITCHES,
      has: ["search_library"],
      lacks: ["approve_assets", "start_upload"],
    },
  ];
  for (const c of cases) {
    const got = effectiveToolNames(ALL, ALL_TOOL_RULES, caller(c.role, c.granted), c.switches);
    for (const name of c.has) assert.ok(got.includes(name as ToolName), `${c.label}: has ${name}`);
    for (const name of c.lacks) assert.ok(!got.includes(name as ToolName), `${c.label}: lacks ${name}`);
    const gated = ALL.filter((name) => toolRuleAllows(ALL_TOOL_RULES[name], caller(c.role, c.granted)));
    assert.deepEqual(
      got,
      gated.filter((name) => !c.switches.roleOff.includes(name) && !c.switches.connectionOff.includes(name)),
      c.label,
    );
  }
});

test("toolBlock says why, in the order a person would fix it", () => {
  const cases: { label: string; tool: ToolName; who: ReturnType<typeof caller>; switches: ToolSwitches; kind: string | null }[] = [
    { label: "fine", tool: "search_library", who: caller("viewer", ["read"]), switches: NO_SWITCHES, kind: null },
    { label: "level", tool: "start_upload", who: caller("contributor", ["read"]), switches: NO_SWITCHES, kind: "level" },
    { label: "role", tool: "update_asset_details", who: caller("contributor", ["contribute"]), switches: NO_SWITCHES, kind: "role" },
    { label: "feature off", tool: "find_similar", who: caller("viewer", ["read"], { similar_assets_enabled: false }), switches: NO_SWITCHES, kind: "feature_off" },
    { label: "role off", tool: "search_library", who: caller("viewer", ["read"]), switches: { roleOff: ["search_library"], connectionOff: [] }, kind: "role_off" },
    {
      label: "connection off",
      tool: "search_library",
      who: caller("viewer", ["read"]),
      switches: { roleOff: [], connectionOff: ["search_library"] },
      kind: "connection_off",
    },
    {
      label: "role off wins over connection off",
      tool: "search_library",
      who: caller("viewer", ["read"]),
      switches: { roleOff: ["search_library"], connectionOff: ["search_library"] },
      kind: "role_off",
    },
  ];
  for (const c of cases) {
    const block = toolBlock({ tool: c.tool, title: "T", rule: ALL_TOOL_RULES[c.tool], caller: c.who, switches: c.switches });
    assert.equal(block?.kind ?? null, c.kind, c.label);
    if (block) assert.match(block.message, /“T”/, c.label);
  }
});

test("roleCanEverUse and connectionCanEverUse", () => {
  assert.equal(roleCanEverUse("viewer", ALL_TOOL_RULES.search_library), true);
  assert.equal(roleCanEverUse("viewer", ALL_TOOL_RULES.start_upload), false);
  assert.equal(roleCanEverUse("contributor", ALL_TOOL_RULES.update_asset_details), false);
  assert.equal(roleCanEverUse("approver", ALL_TOOL_RULES.update_asset_details), true);
  assert.equal(roleCanEverUse("guest", ALL_TOOL_RULES.search_library), false);
  assert.equal(roleCanEverUse("admin", ALL_TOOL_RULES.delete_assets), true);
  assert.equal(connectionCanEverUse(["read"], "approver", ALL_TOOL_RULES.approve_assets), false);
  assert.equal(connectionCanEverUse(["read", "contribute", "review"], "approver", ALL_TOOL_RULES.approve_assets), true);
  assert.equal(connectionCanEverUse(["read", "contribute"], "contributor", ALL_TOOL_RULES.fulfill_request), false);
});

const OWNER: SwitchActor = { kind: "owner" };
const ADMIN: SwitchActor = { kind: "admin", actorUserId: "admin-1" };
const AI_SELF: SwitchActor = { kind: "ai", actorUserId: "u1", actorRole: "admin", connectionId: "c1" };

function target(patch: Partial<Parameters<typeof connectionSwitchRefusal>[0]["target"]> = {}) {
  return {
    connectionId: "c1",
    ownerUserId: "u1",
    role: "admin" as AppRole,
    levels: ["read", "contribute", "review", "admin"] as AiLevel[],
    current: { enabled: false, locked: false },
    ...patch,
  };
}

test("connection switches: who may turn tools back on", () => {
  const rule = ALL_TOOL_RULES.approve_assets;
  const cases: { label: string; actor: SwitchActor; target: ReturnType<typeof target>; enable: boolean; refused: boolean }[] = [
    { label: "anyone may turn a tool off", actor: AI_SELF, target: target(), enable: false, refused: false },
    { label: "AI never re-enables its own connection", actor: AI_SELF, target: target(), enable: true, refused: true },
    {
      label: "AI never re-enables another connection of the same person",
      actor: AI_SELF,
      target: target({ connectionId: "c2" }),
      enable: true,
      refused: true,
    },
    {
      label: "AI may re-enable someone else's connection",
      actor: AI_SELF,
      target: target({ connectionId: "c3", ownerUserId: "u9" }),
      enable: true,
      refused: false,
    },
    { label: "owner re-enables their own switch", actor: OWNER, target: target(), enable: true, refused: false },
    {
      label: "owner cannot re-enable an admin's locked switch",
      actor: OWNER,
      target: target({ current: { enabled: false, locked: true } }),
      enable: true,
      refused: true,
    },
    {
      label: "admin can re-enable a locked switch",
      actor: ADMIN,
      target: target({ current: { enabled: false, locked: true } }),
      enable: true,
      refused: false,
    },
    {
      label: "never on beyond the level",
      actor: OWNER,
      target: target({ role: "approver", levels: ["read"] }),
      enable: true,
      refused: true,
    },
    {
      label: "never on beyond the role",
      actor: ADMIN,
      target: target({ role: "contributor", levels: ["read", "contribute"] }),
      enable: true,
      refused: true,
    },
  ];
  for (const c of cases) {
    const reason = connectionSwitchRefusal({ actor: c.actor, rule, target: c.target, enable: c.enable });
    assert.equal(Boolean(reason), c.refused, `${c.label}: ${reason}`);
  }
});

test("role switches: admins only, never re-enabled by an AI for its own role", () => {
  const rule = ALL_TOOL_RULES.search_library;
  const aiApprover: SwitchActor = { kind: "ai", actorUserId: "u1", actorRole: "admin", connectionId: "c1" };
  const cases: { label: string; actor: SwitchActor; role: string; enable: boolean; refused: boolean; tool?: ToolName }[] = [
    { label: "admin turns off for viewers", actor: ADMIN, role: "viewer", enable: false, refused: false },
    { label: "admin turns back on", actor: ADMIN, role: "viewer", enable: true, refused: false },
    { label: "owner never", actor: OWNER, role: "viewer", enable: false, refused: true },
    { label: "guest is not a switch role", actor: ADMIN, role: "guest", enable: false, refused: true },
    { label: "AI may turn off for its own role", actor: aiApprover, role: "admin", enable: false, refused: false },
    { label: "AI never re-enables its own role", actor: aiApprover, role: "admin", enable: true, refused: true },
    { label: "AI may re-enable another role", actor: aiApprover, role: "viewer", enable: true, refused: false },
    { label: "role that can't use the tool", actor: ADMIN, role: "viewer", enable: false, refused: true, tool: "start_upload" },
  ];
  for (const c of cases) {
    const reason = roleSwitchRefusal({ actor: c.actor, role: c.role, rule: ALL_TOOL_RULES[c.tool ?? "search_library"] ?? rule, enable: c.enable });
    assert.equal(Boolean(reason), c.refused, `${c.label}: ${reason}`);
  }
});

test("admin switches on someone else's connection are locked", () => {
  assert.equal(lockedAfterChange({ enable: false, byAdmin: true, ownConnection: false }), true);
  assert.equal(lockedAfterChange({ enable: false, byAdmin: true, ownConnection: true }), false);
  assert.equal(lockedAfterChange({ enable: false, byAdmin: false, ownConnection: true }), false);
  assert.equal(lockedAfterChange({ enable: true, byAdmin: true, ownConnection: false }), false);
});

test("switch changes from a form only touch tools that were shown and changed", () => {
  const changes = switchChangesFromForm({
    shown: ["a", "b", "c", "d"],
    ticked: ["a", "c"],
    off: ["c", "d", "z"],
  });
  assert.deepEqual(changes, [
    { tool: "b", enable: false },
    { tool: "c", enable: true },
  ]);
  assert.deepEqual(switchChangesFromForm({ shown: [], ticked: ["a"], off: [] }), []);
});

test("toolCallRequest only picks out tools/call requests", () => {
  assert.deepEqual(toolCallRequest({ jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "get_asset", arguments: { asset_id: "x" } } }), {
    id: 7,
    name: "get_asset",
    args: { asset_id: "x" },
  });
  assert.deepEqual(toolCallRequest({ jsonrpc: "2.0", id: "a", method: "tools/call", params: { name: "list_users" } }), {
    id: "a",
    name: "list_users",
    args: {},
  });
  assert.equal(toolCallRequest({ jsonrpc: "2.0", method: "tools/call", params: { name: "x" } }), null, "notification");
  assert.equal(toolCallRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" }), null);
  assert.equal(toolCallRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {} }), null);
  assert.equal(toolCallRequest([{ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "x" } }]), null);
  assert.equal(toolCallRequest(null), null);
  assert.deepEqual(toolCallRequest({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "x", arguments: [1] } })?.args, {});
});

const CATALOG = [
  { name: "search_library", title: "Search the library", summary: "s", level: "read" as const, minRole: "viewer" as const },
  { name: "find_similar", title: "Find similar", summary: "s", level: "read" as const, minRole: "viewer" as const },
  { name: "start_upload", title: "Start an upload", summary: "s", level: "contribute" as const, minRole: "contributor" as const },
  { name: "update_asset_details", title: "Edit details", summary: "s", level: "contribute" as const, minRole: "approver" as const },
  { name: "approve_assets", title: "Approve", summary: "s", level: "review" as const, minRole: "approver" as const },
];

test("connection switch rows: only usable tools, role and admin locks, feature notes", () => {
  const groups = connectionSwitchGroups({
    catalog: CATALOG,
    ruleFor: (name) => (isToolName(name) ? ALL_TOOL_RULES[name] : null),
    levels: ["read", "contribute"],
    role: "contributor",
    flags: flags({ similar_assets_enabled: false }),
    roleOff: ["search_library"],
    connectionOff: [{ tool: "start_upload", locked: true }],
    viewer: "owner",
  });
  assert.deepEqual(
    groups.map((group) => [group.label, group.tools.map((tool) => tool.name)]),
    [
      ["Read", ["search_library", "find_similar"]],
      ["Contribute", ["start_upload"]],
    ],
  );
  const [search, similar] = groups[0].tools;
  assert.equal(search.on, false);
  assert.equal(search.editable, false);
  assert.match(search.note ?? "", /Contributors by an admin/);
  assert.equal(similar.on, true);
  assert.equal(similar.editable, true);
  assert.match(similar.note ?? "", /off in Settings/);
  const upload = groups[1].tools[0];
  assert.equal(upload.on, false);
  assert.equal(upload.editable, false, "owner cannot undo an admin lock");

  const adminView = connectionSwitchGroups({
    catalog: CATALOG,
    ruleFor: (name) => (isToolName(name) ? ALL_TOOL_RULES[name] : null),
    levels: ["read", "contribute"],
    role: "contributor",
    flags: flags(),
    roleOff: [],
    connectionOff: [{ tool: "start_upload", locked: true }],
    viewer: "admin",
  });
  assert.equal(adminView[1].tools[0].editable, true, "admins can undo a lock");
});

test("role switch rows list only tools the role can ever use", () => {
  const groups = roleSwitchGroups({
    catalog: CATALOG,
    ruleFor: (name) => (isToolName(name) ? ALL_TOOL_RULES[name] : null),
    role: "contributor",
    roleOff: ["start_upload"],
  });
  assert.deepEqual(
    groups.flatMap((group) => group.tools.map((tool) => `${tool.name}:${tool.on ? "on" : "off"}`)),
    ["search_library:on", "find_similar:on", "start_upload:off"],
  );
});
