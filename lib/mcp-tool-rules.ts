/**
 * Who may use each AI tool. Pure: no database, cookies, or network.
 *
 * A tool is listed and runs only when all of these hold on that call:
 *   - the connection's effective levels include the tool's level (see lib/ai-levels.ts),
 *   - the person's ALMDAM role is at least the tool's minimum role (the same role the page or
 *     route needs), or, for a tool behind a grantable capability (`capability`), the person can do
 *     that right now: their role's default or an access grant, and not taken away
 *     (lib/access-grant-rules.ts, the same check the page or route makes), and
 *   - the module behind it is on (feature toggles), for that role.
 * Write tools also count against the connection's "10 changes a minute" limit.
 */

import { hasRole, type AppRole } from "./auth-rules";
import { hasLevel, type AiLevel } from "./ai-levels";
import { APPROVE_CAPABILITIES, can, roleAccess, type Capability } from "./access-grant-rules";
import { reachesCollections, type CollectionGrant } from "./collection-access-rules";
import {
  activityLogEnabled,
  analyticsEnabled,
  assetExpiryEnabled,
  assetRequestsEnabled,
  bulkActionsEnabled,
  bulkUndoEnabled,
  coreAssetsEnabled,
  downloadPresetsAdminEnabled,
  dropboxImportEnabled,
  notificationsEnabled,
  ocrPhiEnabled,
  photoReleasesEnabled,
  publicRequestLinksEnabled,
  publicUploadLinksEnabled,
  rejectedAutoDeleteEnabled,
  shareLinksEnabled,
  similarAssetsEnabled,
  type FeatureFlags,
} from "./feature-flags";

export type ToolRule = {
  level: AiLevel;
  /** The role that has the tool by default. For a capability tool, the capability decides instead. */
  minRole: AppRole;
  /** Grantable capabilities the tool needs (all of them), instead of `minRole`. */
  capability?: Capability | readonly Capability[];
  /** Module toggle for this role. Absent means always on. */
  module?: (flags: FeatureFlags, role: AppRole) => boolean;
  /** Changes something: also limited to 10 a minute per connection. */
  write?: boolean;
};

/**
 * `capabilities` is what the person can do right now; missing means their role's defaults.
 * `collectionGrants` are the collections an admin added them to (lib/collection-access-rules.ts).
 */
export type ToolCaller = {
  levels: readonly AiLevel[];
  role: AppRole;
  flags: FeatureFlags;
  capabilities?: readonly Capability[];
  collectionGrants?: readonly CollectionGrant[];
};

export function ruleCapabilities(rule: Pick<ToolRule, "capability">): readonly Capability[] {
  if (!rule.capability) return [];
  return typeof rule.capability === "string" ? [rule.capability] : rule.capability;
}

/**
 * The role or capability part of a rule: the person may do what the tool does in ALMDAM. A tool
 * behind View Collections is also open to people an admin added to at least one collection, as the
 * Collections tab is (each collection is then checked on its own inside the tool).
 */
export function callerMeetsRule(
  rule: Pick<ToolRule, "minRole" | "capability">,
  caller: Pick<ToolCaller, "role" | "capabilities" | "collectionGrants">,
): boolean {
  // Guests never connect an AI app; a collection or file shared with them never opens a tool.
  if (caller.role === "guest") return false;
  const needs = ruleCapabilities(rule);
  if (needs.length === 0) return hasRole(caller.role, rule.minRole);
  const access = {
    ...(caller.capabilities ? { role: caller.role, capabilities: caller.capabilities } : roleAccess(caller.role)),
    collectionGrants: caller.collectionGrants,
  };
  return needs.every((capability) => (capability === "collections" ? reachesCollections(access) : can(access, capability)));
}

export function toolRuleAllows(rule: ToolRule, caller: ToolCaller): boolean {
  if (!hasLevel(caller.levels, rule.level)) return false;
  if (!callerMeetsRule(rule, caller)) return false;
  return rule.module ? rule.module(caller.flags, caller.role) : true;
}



// ---------------------------------------------------------------------------
// Read (phase 1)
// ---------------------------------------------------------------------------

export const READ_TOOL_NAMES = [
  "search_library",
  "get_asset",
  "view_asset",
  "get_download_link",
  "find_similar",
  "list_collections",
  "get_collection",
  "list_core_kits",
  "get_core_kit",
  "get_core_download",
  "list_releases",
  "get_release",
  "list_requests",
  "list_notifications",
  "get_activity",
] as const;

export type ReadToolName = (typeof READ_TOOL_NAMES)[number];

const read = (minRole: AppRole, module?: ToolRule["module"], capability?: Capability): ToolRule => ({
  level: "read",
  minRole,
  ...(module ? { module } : {}),
  ...(capability ? { capability } : {}),
});

/**
 * Read tools only read. Collections need View Collections (Approvers by default, or an access
 * grant) or being added to a collection, and list only the collections the person may see;
 * releases are for Approvers, Activity for Admins, as in ALMDAM.
 */
export const READ_TOOL_RULES: Record<ReadToolName, ToolRule> = {
  search_library: read("viewer"),
  get_asset: read("viewer"),
  // A small picture of one file. Who may get which picture is decided per file (lib/mcp-vision-rules.ts).
  view_asset: read("viewer"),
  get_download_link: read("viewer"),
  find_similar: read("viewer", similarAssetsEnabled),
  list_collections: read("approver", undefined, "collections"),
  get_collection: read("approver", undefined, "collections"),
  list_core_kits: read("viewer", coreAssetsEnabled),
  get_core_kit: read("viewer", coreAssetsEnabled),
  get_core_download: read("viewer", coreAssetsEnabled),
  list_releases: read("approver", photoReleasesEnabled),
  get_release: read("approver", photoReleasesEnabled),
  list_requests: read("viewer", assetRequestsEnabled),
  list_notifications: read("viewer", notificationsEnabled),
  get_activity: read("admin", activityLogEnabled),
};

// ---------------------------------------------------------------------------
// Contribute (phase 2)
// ---------------------------------------------------------------------------

export const CONTRIBUTE_TOOL_NAMES = [
  "check_duplicates",
  "start_upload",
  "add_version",
  "get_upload_status",
  "finish_upload",
  "cancel_upload",
  "import_from_dropbox",
  "get_import_status",
  "update_asset_details",
  "add_tags",
  "remove_tags",
  "suggest_ai_tags",
  "create_request",
  "fulfill_request",
  "list_my_collections",
  "add_to_collection",
] as const;

export type ContributeToolName = (typeof CONTRIBUTE_TOOL_NAMES)[number];

const contribute = (minRole: AppRole, extra: Omit<ToolRule, "level" | "minRole"> = {}): ToolRule => ({
  level: "contribute",
  minRole,
  ...extra,
});

/** Upload tools need Upload files (Contributors by default, or an access grant), like the Upload page. */
const upload = (extra: Omit<ToolRule, "level" | "minRole"> = {}): ToolRule => contribute("contributor", { capability: "upload", ...extra });

export const CONTRIBUTE_TOOL_RULES: Record<ContributeToolName, ToolRule> = {
  check_duplicates: upload(),
  start_upload: upload({ write: true }),
  add_version: upload({ write: true }),
  get_upload_status: upload(),
  finish_upload: upload({ write: true }),
  cancel_upload: upload({ write: true }),
  import_from_dropbox: upload({ write: true, module: dropboxImportEnabled }),
  // Like the Upload page's progress list, status stays readable while Dropbox import is off.
  get_import_status: upload(),
  // Tags and details change after upload only with Edit tags (Approvers and Admins by default, or
  // an access grant; data model phase 2, M2). They edit tags on the file page, which has no toggle.
  update_asset_details: contribute("approver", { write: true, capability: "edit_tags" }),
  add_tags: contribute("approver", { write: true, capability: "edit_tags" }),
  remove_tags: contribute("approver", { write: true, capability: "edit_tags" }),
  suggest_ai_tags: contribute("contributor"),
  create_request: contribute("contributor", { write: true, module: assetRequestsEnabled }),
  fulfill_request: contribute("approver", { write: true, module: assetRequestsEnabled, capability: "requests" }),
  list_my_collections: contribute("contributor"),
  add_to_collection: contribute("contributor", { write: true }),
};

/** Contribute tools this caller may use right now, in the order above. */
export function allowedContributeTools(caller: ToolCaller): ContributeToolName[] {
  return CONTRIBUTE_TOOL_NAMES.filter((name) => toolRuleAllows(CONTRIBUTE_TOOL_RULES[name], caller));
}

// ---------------------------------------------------------------------------
// Review (phase 3)
// ---------------------------------------------------------------------------

export const REVIEW_TOOL_NAMES = [
  "list_review_queue",
  "get_review_item",
  "approve_assets",
  "restrict_assets",
  "reject_assets",
  "lift_restriction",
  "keep_rejected_file",
  "set_privacy_check",
  "clear_phi_flag",
  "set_expiry",
  "list_upload_links",
  "create_upload_link",
  "update_upload_link",
  "list_request_links",
  "create_request_link",
  "close_request_link",
  "link_release",
  "unlink_release",
  "list_share_links",
  "create_share_link",
  "update_share_link",
  "revoke_share_link",
] as const;

export type ReviewToolName = (typeof REVIEW_TOOL_NAMES)[number];

/** The request links page needs requests and request links both on. */
export function requestLinksOn(flags: FeatureFlags): boolean {
  return assetRequestsEnabled(flags) && publicRequestLinksEnabled(flags);
}

/**
 * Every Review tool needs the Review level and the Approver role: the people who can do it in
 * ALMDAM. Tools behind a grantable capability need that capability instead of the role (the same
 * check the Review page, Requests, and Collections make): the Review queue, Approve uploads (with
 * the Review queue, like PATCH /api/review/[id]), See Requests, View Collections.
 */
const review = (extra: Omit<ToolRule, "level" | "minRole"> = {}): ToolRule => ({ level: "review", minRole: "approver", ...extra });
const QUEUE = { capability: "review_queue" } as const;
const APPROVE = { capability: APPROVE_CAPABILITIES } as const;
const REQUESTS = { capability: "requests" } as const;
const COLLECTIONS = { capability: "collections" } as const;

export const REVIEW_TOOL_RULES: Record<ReviewToolName, ToolRule> = {
  list_review_queue: review(QUEUE),
  get_review_item: review(QUEUE),
  approve_assets: review({ write: true, ...APPROVE }),
  restrict_assets: review({ write: true, ...QUEUE }),
  reject_assets: review({ write: true, ...QUEUE }),
  lift_restriction: review({ write: true, ...APPROVE }),
  keep_rejected_file: review({ write: true, module: rejectedAutoDeleteEnabled, ...QUEUE }),
  set_privacy_check: review({ write: true, module: photoReleasesEnabled, ...QUEUE }),
  clear_phi_flag: review({ write: true, module: ocrPhiEnabled, ...QUEUE }),
  set_expiry: review({ write: true, module: assetExpiryEnabled }),
  list_upload_links: review({ module: publicUploadLinksEnabled }),
  create_upload_link: review({ write: true, module: publicUploadLinksEnabled }),
  update_upload_link: review({ write: true, module: publicUploadLinksEnabled }),
  list_request_links: review({ module: requestLinksOn, ...REQUESTS }),
  create_request_link: review({ write: true, module: requestLinksOn, ...REQUESTS }),
  close_request_link: review({ write: true, module: requestLinksOn, ...REQUESTS }),
  link_release: review({ write: true, module: photoReleasesEnabled }),
  unlink_release: review({ write: true, module: photoReleasesEnabled }),
  list_share_links: review({ module: shareLinksEnabled, ...COLLECTIONS }),
  create_share_link: review({ write: true, module: shareLinksEnabled, ...COLLECTIONS }),
  update_share_link: review({ write: true, module: shareLinksEnabled, ...COLLECTIONS }),
  revoke_share_link: review({ write: true, module: shareLinksEnabled, ...COLLECTIONS }),
};

/** Review tools this caller may use right now, in the order above. */
export function allowedReviewTools(caller: ToolCaller): ReviewToolName[] {
  return REVIEW_TOOL_NAMES.filter((name) => toolRuleAllows(REVIEW_TOOL_RULES[name], caller));
}

// ---------------------------------------------------------------------------
// Admin (phase 4)
// ---------------------------------------------------------------------------

export const ADMIN_TOOL_NAMES = [
  // People and sign-in
  "list_users",
  "get_user",
  "invite_user",
  "cancel_invite",
  "change_user_role",
  "deactivate_user",
  "reactivate_user",
  "set_person_ai_limit",
  "add_sign_in_domain",
  "remove_sign_in_domain",
  // Roles
  "list_role_limits",
  "set_ai_role_limit",
  // Settings and feature toggles
  "list_settings",
  "get_setting",
  "update_setting",
  // Collections (any collection)
  "create_collection",
  "update_collection",
  "add_files_to_collection",
  "remove_files_from_collection",
  "reorder_collection",
  "change_collection_owner",
  "archive_collection",
  "delete_collection",
  // Core kits
  "create_core_kit",
  "update_core_kit",
  "add_core_kit_file",
  "remove_core_kit_file",
  "delete_core_kit",
  "import_core_kits",
  "get_core_import_status",
  // Files
  "archive_assets",
  "delete_assets",
  "undo_bulk_change",
  // Analytics
  "get_analytics",
  "export_analytics",
  // AI apps (phase 5)
  "get_ai_usage",
  "list_ai_tool_switches",
  "set_ai_tool_switch",
  // Download sizes (phase 5)
  "list_download_sizes",
  "create_download_size",
  "update_download_size",
  "move_download_size",
  // Maintenance (phase 5)
  "get_maintenance_status",
  "copy_older_originals",
  "warm_engine_sizes",
  "retry_dropbox_copy",
] as const;

export type AdminToolName = (typeof ADMIN_TOOL_NAMES)[number];

/** The Core import page needs Core kits and Dropbox import both on. */
export function coreImportOn(flags: FeatureFlags): boolean {
  return coreAssetsEnabled(flags) && dropboxImportEnabled(flags);
}

/** Undo on the bulk toast needs bulk actions and Undo both on. */
export function bulkUndoOn(flags: FeatureFlags): boolean {
  return bulkActionsEnabled(flags) && bulkUndoEnabled(flags);
}

/**
 * Every Admin tool needs the Admin level and the Admin role: exactly the people who can do it in
 * ALMDAM (Settings, Collections → Edit, the Core import, Analytics). Every write asks to confirm
 * first (lib/ai-confirm-rules.ts), whatever the count.
 */
const admin = (extra: Omit<ToolRule, "level" | "minRole"> = {}): ToolRule => ({ level: "admin", minRole: "admin", ...extra });

export const ADMIN_TOOL_RULES: Record<AdminToolName, ToolRule> = {
  list_users: admin(),
  get_user: admin(),
  invite_user: admin({ write: true }),
  cancel_invite: admin({ write: true }),
  change_user_role: admin({ write: true }),
  deactivate_user: admin({ write: true }),
  reactivate_user: admin({ write: true }),
  set_person_ai_limit: admin({ write: true }),
  add_sign_in_domain: admin({ write: true }),
  remove_sign_in_domain: admin({ write: true }),
  list_role_limits: admin(),
  set_ai_role_limit: admin({ write: true }),
  list_settings: admin(),
  get_setting: admin(),
  update_setting: admin({ write: true }),
  create_collection: admin({ write: true }),
  update_collection: admin({ write: true }),
  add_files_to_collection: admin({ write: true }),
  remove_files_from_collection: admin({ write: true }),
  reorder_collection: admin({ write: true }),
  change_collection_owner: admin({ write: true }),
  archive_collection: admin({ write: true }),
  delete_collection: admin({ write: true }),
  create_core_kit: admin({ write: true, module: coreAssetsEnabled }),
  update_core_kit: admin({ write: true, module: coreAssetsEnabled }),
  add_core_kit_file: admin({ write: true, module: coreAssetsEnabled }),
  remove_core_kit_file: admin({ write: true, module: coreAssetsEnabled }),
  delete_core_kit: admin({ write: true, module: coreAssetsEnabled }),
  import_core_kits: admin({ write: true, module: coreImportOn }),
  // Like the Upload page's progress list, status stays readable while Dropbox import is off.
  get_core_import_status: admin({ module: coreAssetsEnabled }),
  archive_assets: admin({ write: true, module: bulkActionsEnabled }),
  delete_assets: admin({ write: true }),
  undo_bulk_change: admin({ write: true, module: bulkUndoOn }),
  get_analytics: admin({ module: analyticsEnabled }),
  export_analytics: admin({ module: analyticsEnabled }),
  get_ai_usage: admin(),
  list_ai_tool_switches: admin(),
  set_ai_tool_switch: admin({ write: true }),
  // Listing sizes is always allowed; editing follows the Settings switch for size editing.
  list_download_sizes: admin(),
  create_download_size: admin({ write: true, module: downloadPresetsAdminEnabled }),
  update_download_size: admin({ write: true, module: downloadPresetsAdminEnabled }),
  move_download_size: admin({ write: true, module: downloadPresetsAdminEnabled }),
  get_maintenance_status: admin(),
  copy_older_originals: admin({ write: true }),
  warm_engine_sizes: admin(),
  retry_dropbox_copy: admin({ write: true, module: dropboxImportEnabled }),
};

/** Admin tools this caller may use right now, in the order above. */
export function allowedAdminTools(caller: ToolCaller): AdminToolName[] {
  return ADMIN_TOOL_NAMES.filter((name) => toolRuleAllows(ADMIN_TOOL_RULES[name], caller));
}

// ---------------------------------------------------------------------------
// Every tool
// ---------------------------------------------------------------------------

/** Every AI tool, in the order the levels build on each other. */
export const ALL_TOOL_NAMES = [...READ_TOOL_NAMES, ...CONTRIBUTE_TOOL_NAMES, ...REVIEW_TOOL_NAMES, ...ADMIN_TOOL_NAMES] as const;

export type ToolName = (typeof ALL_TOOL_NAMES)[number];

export const ALL_TOOL_RULES: Record<ToolName, ToolRule> = {
  ...READ_TOOL_RULES,
  ...CONTRIBUTE_TOOL_RULES,
  ...REVIEW_TOOL_RULES,
  ...ADMIN_TOOL_RULES,
};

export function isToolName(value: unknown): value is ToolName {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(ALL_TOOL_RULES, value);
}

/** The rule for a tool, or null for a name ALMDAM does not have. */
export function toolRuleFor(name: string): ToolRule | null {
  return isToolName(name) ? ALL_TOOL_RULES[name] : null;
}

/** True for tools that change something (they also count toward "10 changes a minute"). */
export function isWriteTool(name: string): boolean {
  return Boolean(toolRuleFor(name)?.write);
}
