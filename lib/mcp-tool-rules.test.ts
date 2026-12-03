import assert from "node:assert/strict";
import test from "node:test";
import type { AppRole } from "./auth-rules";
import { DEFAULT_AI_ROLE_LIMITS, effectiveLevels, type AiLevel, type AiLevelLimit } from "./ai-levels";
import { DEFAULT_FEATURE_FLAGS, type FeatureFlags } from "./feature-flags";
import {
  ADMIN_TOOL_NAMES,
  ADMIN_TOOL_RULES,
  CONTRIBUTE_TOOL_NAMES,
  CONTRIBUTE_TOOL_RULES,
  REVIEW_TOOL_NAMES,
  REVIEW_TOOL_RULES,
  allowedAdminTools,
  allowedContributeTools,
  allowedReviewTools,
  bulkUndoOn,
  coreImportOn,
  requestLinksOn,
  toolRuleAllows,
  type AdminToolName,
  type ContributeToolName,
  type ReviewToolName,
} from "./mcp-tool-rules";

const ALL = [...CONTRIBUTE_TOOL_NAMES];
// add_tags / remove_tags: tags change after upload only for Approvers and Admins (phase 2, M2).
const APPROVER_ONLY: ContributeToolName[] = ["update_asset_details", "add_tags", "remove_tags", "fulfill_request"];
const CONTRIBUTOR_TOOLS = ALL.filter((name) => !APPROVER_ONLY.includes(name));

function levelsFor(role: AppRole, granted: AiLevel[], override: AiLevelLimit | null = null): AiLevel[] {
  return effectiveLevels({ granted, role, active: true, roleLimits: DEFAULT_AI_ROLE_LIMITS, override });
}

function flags(patch: Partial<FeatureFlags> = {}): FeatureFlags {
  return { ...DEFAULT_FEATURE_FLAGS, ...patch };
}

test("every contribute tool needs the Contribute level and at least a Contributor", () => {
  for (const name of ALL) {
    const rule = CONTRIBUTE_TOOL_RULES[name];
    assert.equal(rule.level, "contribute", name);
    assert.ok(rule.minRole === "contributor" || rule.minRole === "approver", name);
  }
});

test("level gating for contribute tools: role, granted levels, and admin limits", () => {
  const cases: { label: string; role: AppRole; granted: AiLevel[]; override?: AiLevelLimit | null; want: ContributeToolName[] }[] = [
    { label: "viewer who ticked Contribute still gets none", role: "viewer", granted: ["read", "contribute"], want: [] },
    { label: "contributor with Read only", role: "contributor", granted: ["read"], want: [] },
    { label: "contributor with Contribute", role: "contributor", granted: ["read", "contribute"], want: CONTRIBUTOR_TOOLS },
    { label: "contributor capped to Read by an admin", role: "contributor", granted: ["read", "contribute"], override: "read", want: [] },
    { label: "approver with Contribute", role: "approver", granted: ["read", "contribute"], want: ALL },
    { label: "approver with Review (cumulative)", role: "approver", granted: ["review"], want: ALL },
    { label: "admin with Contribute", role: "admin", granted: ["read", "contribute"], want: ALL },
    { label: "admin limited to none", role: "admin", granted: ["read", "contribute"], override: "none", want: [] },
    { label: "guest never", role: "guest", granted: ["read", "contribute"], want: [] },
  ];
  for (const c of cases) {
    const levels = levelsFor(c.role, c.granted, c.override ?? null);
    assert.deepEqual(allowedContributeTools({ levels, role: c.role, flags: flags() }), c.want, c.label);
  }
});

test("module toggles hide the tools behind them", () => {
  const contributor = { levels: levelsFor("contributor", ["read", "contribute"]), role: "contributor" as const };
  const approver = { levels: levelsFor("approver", ["read", "contribute"]), role: "approver" as const };
  const cases: { label: string; caller: typeof contributor | typeof approver; patch: Partial<FeatureFlags>; hidden: ContributeToolName[] }[] = [
    { label: "Dropbox import off", caller: contributor, patch: { dropbox_import_enabled: false }, hidden: ["import_from_dropbox"] },
    { label: "requests off (contributor)", caller: contributor, patch: { asset_requests_enabled: false }, hidden: ["create_request"] },
    { label: "requests off (approver)", caller: approver, patch: { asset_requests_enabled: false }, hidden: ["create_request", "fulfill_request"] },
    { label: "bulk actions off: approvers keep tag tools", caller: approver, patch: { bulk_actions_enabled: false }, hidden: [] },
  ];
  for (const c of cases) {
    const on = allowedContributeTools({ ...c.caller, flags: flags() });
    const off = allowedContributeTools({ ...c.caller, flags: flags(c.patch) });
    assert.deepEqual(
      on.filter((name) => !off.includes(name)),
      c.hidden,
      c.label,
    );
  }
});

test("write tools are the ones that change something", () => {
  const writes = ALL.filter((name) => CONTRIBUTE_TOOL_RULES[name].write);
  assert.deepEqual(writes, [
    "start_upload",
    "add_version",
    "finish_upload",
    "cancel_upload",
    "import_from_dropbox",
    "update_asset_details",
    "add_tags",
    "remove_tags",
    "create_request",
    "fulfill_request",
    "add_to_collection",
  ]);
});

test("toolRuleAllows checks level, role, and module", () => {
  const rule = { level: "contribute" as const, minRole: "contributor" as const, module: (f: FeatureFlags) => f.dropbox_import_enabled };
  assert.equal(toolRuleAllows(rule, { levels: ["read", "contribute"], role: "contributor", flags: flags() }), true);
  assert.equal(toolRuleAllows(rule, { levels: ["read"], role: "admin", flags: flags() }), false);
  assert.equal(toolRuleAllows(rule, { levels: ["read", "contribute"], role: "viewer", flags: flags() }), false);
  assert.equal(toolRuleAllows(rule, { levels: ["read", "contribute"], role: "contributor", flags: flags({ dropbox_import_enabled: false }) }), false);
});

test("a capability tool follows the person's capabilities, not the role (access grants)", () => {
  const rule = { level: "contribute" as const, minRole: "approver" as const, capability: "edit_tags" as const };
  const levels = ["read", "contribute"] as const;
  assert.equal(toolRuleAllows(rule, { levels, role: "approver", flags: flags() }), true, "no capabilities given: role defaults");
  assert.equal(toolRuleAllows(rule, { levels, role: "contributor", flags: flags() }), false);
  assert.equal(toolRuleAllows(rule, { levels, role: "contributor", flags: flags(), capabilities: ["upload", "edit_tags"] }), true, "granted");
  assert.equal(toolRuleAllows(rule, { levels, role: "approver", flags: flags(), capabilities: ["upload"] }), false, "taken away");
  assert.equal(toolRuleAllows(rule, { levels: ["read"], role: "contributor", flags: flags(), capabilities: ["edit_tags"] }), false, "still needs the level");
  // Tags no longer follow the bulk toggle: whoever has Edit tags edits them on the file page too.
  assert.equal(toolRuleAllows(CONTRIBUTE_TOOL_RULES.add_tags, { levels, role: "approver", flags: flags({ bulk_actions_enabled: false }) }), true);
  const approve = REVIEW_TOOL_RULES.approve_assets;
  const reviewLevels = ["read", "contribute", "review"] as const;
  assert.equal(toolRuleAllows(approve, { levels: reviewLevels, role: "contributor", flags: flags(), capabilities: ["approve_uploads"] }), false, "approve needs the Review queue too");
  assert.equal(toolRuleAllows(approve, { levels: reviewLevels, role: "contributor", flags: flags(), capabilities: ["review_queue", "approve_uploads"] }), true);
});

const REVIEW_ALL = [...REVIEW_TOOL_NAMES];

test("every review tool needs the Review level and at least an Approver", () => {
  for (const name of REVIEW_ALL) {
    assert.equal(REVIEW_TOOL_RULES[name].level, "review", name);
    assert.equal(REVIEW_TOOL_RULES[name].minRole, "approver", name);
  }
  assert.equal(new Set([...REVIEW_ALL, ...ALL]).size, REVIEW_ALL.length + ALL.length, "no name is both Contribute and Review");
});

test("review-level gating: role, granted levels, and admin limits", () => {
  const cases: { label: string; role: AppRole; granted: AiLevel[]; override?: AiLevelLimit | null; want: ReviewToolName[] }[] = [
    { label: "contributor who ticked Review still gets none", role: "contributor", granted: ["review"], want: [] },
    { label: "contributor with everything granted", role: "contributor", granted: ["admin"], want: [] },
    { label: "contributor raised to Review by an admin (capped by role)", role: "contributor", granted: ["review"], override: "review", want: [] },
    { label: "viewer", role: "viewer", granted: ["review"], override: "review", want: [] },
    { label: "guest", role: "guest", granted: ["review"], want: [] },
    { label: "approver with Contribute only", role: "approver", granted: ["read", "contribute"], want: [] },
    { label: "approver with Read only", role: "approver", granted: ["read"], want: [] },
    { label: "approver with Review", role: "approver", granted: ["read", "contribute", "review"], want: REVIEW_ALL },
    { label: "approver ticking only Review gets it (cumulative)", role: "approver", granted: ["review"], want: REVIEW_ALL },
    { label: "approver capped to Contribute by an admin", role: "approver", granted: ["review"], override: "contribute", want: [] },
    { label: "admin with Review", role: "admin", granted: ["review"], want: REVIEW_ALL },
    { label: "admin with Admin granted", role: "admin", granted: ["admin"], want: REVIEW_ALL },
    { label: "admin limited to Contribute", role: "admin", granted: ["admin"], override: "contribute", want: [] },
  ];
  for (const c of cases) {
    const levels = levelsFor(c.role, c.granted, c.override ?? null);
    // Rejected-file auto-delete is off by default; it only gates keep_rejected_file.
    assert.deepEqual(allowedReviewTools({ levels, role: c.role, flags: flags({ rejected_auto_delete_enabled: true }) }), c.want, c.label);
  }
});

test("a Contributor-level connection can use none of the review tools, whatever is switched on", () => {
  const levels = levelsFor("approver", ["read", "contribute"]);
  for (const name of REVIEW_ALL) {
    assert.equal(toolRuleAllows(REVIEW_TOOL_RULES[name], { levels, role: "approver", flags: flags() }), false, name);
  }
});

test("module toggles hide the review tools behind them", () => {
  const caller = { levels: levelsFor("approver", ["review"]), role: "approver" as const };
  const cases: { label: string; patch: Partial<FeatureFlags>; hidden: ReviewToolName[] }[] = [
    { label: "rejected auto-delete off", patch: { rejected_auto_delete_enabled: false }, hidden: ["keep_rejected_file"] },
    { label: "photo releases off", patch: { photo_releases_enabled: false }, hidden: ["set_privacy_check", "link_release", "unlink_release"] },
    { label: "PHI flags off", patch: { ocr_phi_enabled: false }, hidden: ["clear_phi_flag"] },
    { label: "asset expiry off", patch: { asset_expiry_enabled: false }, hidden: ["set_expiry"] },
    { label: "upload links off", patch: { public_upload_links_enabled: false }, hidden: ["list_upload_links", "create_upload_link", "update_upload_link"] },
    { label: "request links off", patch: { public_request_links_enabled: false }, hidden: ["list_request_links", "create_request_link", "close_request_link"] },
    { label: "requests off", patch: { asset_requests_enabled: false }, hidden: ["list_request_links", "create_request_link", "close_request_link"] },
    { label: "share links off", patch: { share_links_enabled: false }, hidden: ["list_share_links", "create_share_link", "update_share_link", "revoke_share_link"] },
    { label: "bulk actions off hides nothing (one file at a time still works)", patch: { bulk_actions_enabled: false }, hidden: [] },
  ];
  const all = { ...flags(), rejected_auto_delete_enabled: true };
  for (const c of cases) {
    const on = allowedReviewTools({ ...caller, flags: all });
    const off = allowedReviewTools({ ...caller, flags: { ...all, ...c.patch } });
    assert.deepEqual(on.filter((name) => !off.includes(name)), c.hidden, c.label);
  }
  assert.equal(requestLinksOn(flags()), true);
});

test("review write tools are the ones that change something", () => {
  const reads = REVIEW_ALL.filter((name) => !REVIEW_TOOL_RULES[name].write);
  assert.deepEqual(reads, ["list_review_queue", "get_review_item", "list_upload_links", "list_request_links", "list_share_links"]);
});

const ADMIN_ALL = [...ADMIN_TOOL_NAMES];

test("every admin tool needs the Admin level and the Admin role", () => {
  for (const name of ADMIN_ALL) {
    assert.equal(ADMIN_TOOL_RULES[name].level, "admin", name);
    assert.equal(ADMIN_TOOL_RULES[name].minRole, "admin", name);
  }
  assert.equal(new Set([...ADMIN_ALL, ...REVIEW_ALL, ...ALL]).size, ADMIN_ALL.length + REVIEW_ALL.length + ALL.length, "no name is in two levels");
});

test("admin-level gating: only an Admin whose connection has Admin gets admin tools", () => {
  const cases: { label: string; role: AppRole; granted: AiLevel[]; override?: AiLevelLimit | null; want: AdminToolName[] }[] = [
    { label: "admin with Admin granted", role: "admin", granted: ["admin"], want: ADMIN_ALL },
    { label: "admin ticking everything", role: "admin", granted: ["read", "contribute", "review", "admin"], want: ADMIN_ALL },
    { label: "admin with Review only (a Review-level connection)", role: "admin", granted: ["read", "contribute", "review"], want: [] },
    { label: "admin with Read only", role: "admin", granted: ["read"], want: [] },
    { label: "admin capped to Review by an admin limit", role: "admin", granted: ["admin"], override: "review", want: [] },
    { label: "admin capped to none", role: "admin", granted: ["admin"], override: "none", want: [] },
    { label: "approver who ticked Admin", role: "approver", granted: ["admin"], want: [] },
    { label: "approver raised to Admin by an override (capped by role)", role: "approver", granted: ["admin"], override: "admin", want: [] },
    { label: "contributor", role: "contributor", granted: ["admin"], override: "admin", want: [] },
    { label: "viewer", role: "viewer", granted: ["admin"], override: "admin", want: [] },
    { label: "guest", role: "guest", granted: ["admin"], override: "admin", want: [] },
  ];
  for (const c of cases) {
    const levels = levelsFor(c.role, c.granted, c.override ?? null);
    assert.deepEqual(allowedAdminTools({ levels, role: c.role, flags: flags() }), c.want, c.label);
  }
});

test("a Review-level connection can use none of the admin tools, whatever is switched on", () => {
  const levels = levelsFor("admin", ["read", "contribute", "review"]);
  const everythingOn = Object.fromEntries(Object.keys(flags()).map((key) => [key, true])) as FeatureFlags;
  for (const name of ADMIN_ALL) {
    assert.equal(toolRuleAllows(ADMIN_TOOL_RULES[name], { levels, role: "admin", flags: everythingOn }), false, name);
  }
});

test("a demoted admin loses every admin tool on the next call", () => {
  for (const role of ["approver", "contributor", "viewer", "guest"] as AppRole[]) {
    const levels = levelsFor(role, ["admin"]);
    assert.deepEqual(allowedAdminTools({ levels, role, flags: flags() }), [], role);
  }
});

test("module toggles hide the admin tools behind them", () => {
  const caller = { levels: levelsFor("admin", ["admin"]), role: "admin" as const };
  const cases: { label: string; patch: Partial<FeatureFlags>; hidden: AdminToolName[] }[] = [
    {
      label: "Core kits off",
      patch: { core_assets_enabled: false },
      hidden: ["create_core_kit", "update_core_kit", "add_core_kit_file", "remove_core_kit_file", "delete_core_kit", "import_core_kits", "get_core_import_status"],
    },
    {
      label: "Dropbox import off hides the import and the Dropbox copy retry",
      patch: { dropbox_import_enabled: false },
      hidden: ["import_core_kits", "retry_dropbox_copy"],
    },
    {
      label: "download size editing off keeps the list",
      patch: { download_presets_admin_enabled: false },
      hidden: ["create_download_size", "update_download_size", "move_download_size"],
    },
    { label: "bulk actions off", patch: { bulk_actions_enabled: false }, hidden: ["archive_assets", "undo_bulk_change"] },
    { label: "Undo off", patch: { bulk_undo_enabled: false }, hidden: ["undo_bulk_change"] },
    { label: "analytics off", patch: { analytics_enabled: false }, hidden: ["get_analytics", "export_analytics"] },
    { label: "AI apps off changes no tool list (every call is refused before tools)", patch: { ai_connector_enabled: false }, hidden: [] },
    { label: "Activity off hides nothing", patch: { activity_log_enabled: false }, hidden: [] },
  ];
  for (const c of cases) {
    const on = allowedAdminTools({ ...caller, flags: flags() });
    const off = allowedAdminTools({ ...caller, flags: flags(c.patch) });
    assert.deepEqual(on.filter((name) => !off.includes(name)), c.hidden, c.label);
  }
  assert.equal(coreImportOn(flags()), true);
  assert.equal(bulkUndoOn(flags({ bulk_actions_enabled: false })), false);
});

test("admin read tools are the ones that change nothing", () => {
  const reads = ADMIN_ALL.filter((name) => !ADMIN_TOOL_RULES[name].write);
  assert.deepEqual(reads, [
    "list_users",
    "get_user",
    "list_role_limits",
    "list_settings",
    "get_setting",
    "get_core_import_status",
    "get_analytics",
    "export_analytics",
    "get_ai_usage",
    "list_ai_tool_switches",
    "list_download_sizes",
    "get_maintenance_status",
    // Writes only cached sizes in R2 and its own progress rows; changes no file or setting.
    "warm_engine_sizes",
  ]);
});
