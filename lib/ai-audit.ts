/**
 * Activity rows for the AI connector. Summaries are pure; the write goes through logAudit with
 * actor_kind 'ai', so Activity can show an AI badge and filter by connection. AI rows are always
 * written, even with the Activity log off (see auditWriteAllowed).
 */

import { logAudit } from "./audit";
import { levelsLabel } from "./ai-levels";
import { writableSetting } from "./mcp-admin-rules";
import type { RefusalKind } from "./ai-usage-rules";

/** Plain words for each tool, as "<app> <words>". */
export const AI_TOOL_WORDS: Record<string, string> = {
  search_library: "searched the library",
  get_asset: "looked at a file",
  view_asset: "was shown a file's picture",
  get_download_link: "made a download link",
  find_similar: "looked for similar files",
  list_collections: "listed collections",
  get_collection: "opened a collection",
  list_core_kits: "listed Branding kits",
  get_core_kit: "opened a Branding kit",
  get_core_download: "made a Branding download link",
  list_releases: "listed photo releases",
  get_release: "opened a photo release",
  list_requests: "listed requests",
  list_notifications: "read notifications",
  get_activity: "read the activity log",
  read_resource: "read a guide page",
  check_duplicates: "checked for duplicates",
  start_upload: "started an upload",
  add_version: "started a new version upload",
  get_upload_status: "checked an upload",
  finish_upload: "finished an upload",
  cancel_upload: "cancelled an upload",
  import_from_dropbox: "imported from Dropbox",
  get_import_status: "checked Dropbox imports",
  update_asset_details: "edited file details",
  add_tags: "added tags",
  remove_tags: "removed tags",
  suggest_ai_tags: "asked for tag suggestions",
  create_request: "made a request",
  fulfill_request: "fulfilled a request",
  list_my_collections: "listed their collections",
  add_to_collection: "added files to a collection",
  list_review_queue: "read the review queue",
  get_review_item: "opened a file for review",
  approve_assets: "approved files",
  restrict_assets: "restricted files",
  reject_assets: "rejected files",
  lift_restriction: "lifted a restriction",
  keep_rejected_file: "changed whether a rejected file is kept",
  set_privacy_check: "answered the privacy checklist",
  clear_phi_flag: "cleared a PHI flag",
  set_expiry: "changed file expiry",
  list_upload_links: "listed upload links",
  create_upload_link: "created an upload link",
  update_upload_link: "changed an upload link",
  list_request_links: "listed request links",
  create_request_link: "created a request link",
  close_request_link: "closed a request link",
  link_release: "attached a photo release",
  unlink_release: "detached a photo release",
  list_share_links: "listed share links",
  create_share_link: "created a share link",
  update_share_link: "changed a share link",
  revoke_share_link: "revoked a share link",
  list_users: "listed people and invites",
  get_user: "looked at a person",
  invite_user: "pre-approved an email",
  cancel_invite: "cancelled an invite",
  change_user_role: "changed someone's role",
  deactivate_user: "deactivated someone",
  reactivate_user: "reactivated someone",
  set_person_ai_limit: "changed someone's AI limit",
  add_sign_in_domain: "allowed a sign-in domain",
  remove_sign_in_domain: "removed a sign-in domain",
  list_role_limits: "listed role limits",
  set_ai_role_limit: "changed a role's AI limit",
  list_settings: "listed settings",
  get_setting: "looked at a setting",
  update_setting: "changed a setting",
  create_collection: "created a collection",
  update_collection: "edited a collection",
  add_files_to_collection: "added files to a collection",
  remove_files_from_collection: "removed files from a collection",
  reorder_collection: "reordered a collection",
  change_collection_owner: "changed a collection's owner",
  archive_collection: "archived or unarchived a collection",
  delete_collection: "deleted a collection",
  create_core_kit: "created a Branding kit",
  update_core_kit: "edited a Branding kit",
  add_core_kit_file: "added a file to a Branding kit",
  remove_core_kit_file: "removed a file from a Branding kit",
  delete_core_kit: "deleted a Branding kit",
  import_core_kits: "started a Branding import from Dropbox",
  get_core_import_status: "checked a Branding import",
  archive_assets: "archived files",
  delete_assets: "deleted files' stored copies",
  undo_bulk_change: "undid a bulk change",
  get_analytics: "read analytics",
  export_analytics: "made an analytics export link",
  get_ai_usage: "read AI app usage",
  list_ai_tool_switches: "listed AI tool switches",
  set_ai_tool_switch: "turned an AI tool on or off",
  list_download_sizes: "listed download sizes",
  create_download_size: "added a download size",
  update_download_size: "edited a download size",
  move_download_size: "reordered download sizes",
  get_maintenance_status: "checked maintenance status",
  copy_older_originals: "started copying older originals to R2",
  warm_engine_sizes: "made sizes ahead of time with the image engine",
  retry_dropbox_copy: "retried a Dropbox copy",
};

/** "confirm": the call only showed a preview and asked the person to confirm; nothing changed. */
export type AiOutcome = "ok" | "confirm" | "refused" | "error";

const ARG_STRING_MAX = 200;
const ARG_ARRAY_MAX = 20;
/**
 * Never logged: the confirmation code, link passwords, request titles (they can name people), and
 * reject reasons (written to the uploader, kept on the file only).
 */
const ARG_KEYS_DROPPED = new Set(["confirm_token", "password", "title", "reason"]);

/**
 * update_setting's value is kept only for a real, changeable setting. A key that is not one (for
 * example an attempt to set a webhook or token) is logged without its value, so a secret pasted
 * into a refused call never reaches Activity.
 */
function withoutUnknownSettingValue(args: unknown): unknown {
  if (!args || typeof args !== "object" || Array.isArray(args)) return args;
  const row = args as Record<string, unknown>;
  if (!("value" in row) || !("key" in row)) return args;
  const key = typeof row.key === "string" ? row.key : "";
  if (writableSetting(key).ok) return args;
  const rest: Record<string, unknown> = { ...row };
  delete rest.value;
  return { ...rest, value: "[not logged]" };
}

/** Tool arguments for the log: short strings, short lists, no nested objects past one level. */
export function trimToolArgs(args: unknown, depth = 0): unknown {
  if (depth === 0) args = withoutUnknownSettingValue(args);
  if (typeof args === "string") return args.length > ARG_STRING_MAX ? `${args.slice(0, ARG_STRING_MAX)}…` : args;
  if (typeof args === "number" || typeof args === "boolean" || args == null) return args ?? null;
  if (Array.isArray(args)) return args.slice(0, ARG_ARRAY_MAX).map((item) => trimToolArgs(item, depth + 1));
  if (typeof args === "object") {
    if (depth >= 2) return "[object]";
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(args as Record<string, unknown>)) {
      if (ARG_KEYS_DROPPED.has(key)) continue;
      out[key] = trimToolArgs(value, depth + 1);
    }
    return out;
  }
  return null;
}

export function aiToolSummary(input: {
  appName: string;
  tool: string;
  email: string;
  outcome: AiOutcome;
  reason?: string | null;
}): string {
  const app = `AI app “${input.appName.slice(0, 60)}”`;
  const words = AI_TOOL_WORDS[input.tool] ?? `used ${input.tool}`;
  if (input.outcome === "ok") return `${app} ${words} for ${input.email}`;
  if (input.outcome === "confirm") return `${app} asked ${input.email} to confirm first (${input.tool}). Nothing changed yet`;
  const reason = (input.reason ?? "").trim().slice(0, 160);
  const verb = input.outcome === "refused" ? "was refused" : "hit an error";
  return `${app} ${verb} (${input.tool}) for ${input.email}${reason ? `: ${reason}` : ""}`;
}

export function logAiToolCall(input: {
  principal: { connectionId: string; name: string; userId: string; email: string };
  tool: string;
  outcome: AiOutcome;
  reason?: string | null;
  /** Why a refused call was refused, for usage counts. */
  refusal?: RefusalKind;
  args?: unknown;
  assetId?: string | null;
}): void {
  logAudit({
    actorUserId: input.principal.userId,
    actorEmail: input.principal.email,
    actorKind: "ai",
    aiConnectionId: input.principal.connectionId,
    action: "ai.tool_call",
    entityType: "ai_connection",
    entityId: input.principal.connectionId,
    assetId: input.assetId ?? null,
    summary: aiToolSummary({
      appName: input.principal.name,
      tool: input.tool,
      email: input.principal.email,
      outcome: input.outcome,
      reason: input.reason,
    }),
    after: {
      tool: input.tool,
      outcome: input.outcome,
      ...(input.outcome === "refused" && input.refusal ? { refusal: input.refusal } : {}),
      args: trimToolArgs(input.args ?? {}),
    },
  });
}

/**
 * Connect, key creation, and disconnect. Written as the person who did it (actor kind "user"),
 * tagged with the connection so Activity can filter by it. `byApp` marks a disconnect the AI app
 * asked for itself (OAuth token revocation).
 */
export function logAiConnectionChange(input: {
  action: "ai.connect" | "ai.key_create" | "ai.revoke";
  actor: { id: string | null; email: string };
  byApp?: boolean;
  connection: { id: string; name: string; levels: readonly string[] };
  ownerEmail?: string | null;
  /** Why a connection was revoked, when it was not a plain Disconnect ("replaced by reconnect"). */
  reason?: string | null;
}): void {
  const levels = levelsLabel(input.connection.levels);
  const name = input.connection.name.slice(0, 60);
  const owner = input.ownerEmail && input.ownerEmail !== input.actor.email ? ` of ${input.ownerEmail}` : "";
  const summary =
    input.action === "ai.connect"
      ? `Connected AI app “${name}” (${levels}) for ${input.actor.email}`
      : input.action === "ai.key_create"
        ? `Created personal AI key “${name}” (${levels}) for ${input.actor.email}`
        : input.reason
          ? `AI connection “${name}” for ${input.actor.email} ended: ${input.reason}`
          : input.byApp
            ? `AI app “${name}” disconnected itself for ${input.actor.email}`
            : `Disconnected AI connection “${name}”${owner} by ${input.actor.email}`;
  logAudit({
    actorUserId: input.actor.id,
    actorEmail: input.actor.email,
    actorKind: input.byApp ? "ai" : "user",
    aiConnectionId: input.connection.id,
    action: input.action,
    entityType: "ai_connection",
    entityId: input.connection.id,
    summary,
    after: { levels: input.connection.levels, ...(input.reason ? { reason: input.reason } : {}) },
  });
}

/** Disconnect everyone: one Activity row with the counts (and the ids, at most 200). */
export function logAiDisconnectEveryone(input: {
  actor: { id: string; email: string };
  apps: number;
  keys: number;
  people: number;
  ids: readonly string[];
}): void {
  const parts = [
    input.apps > 0 ? `${input.apps} ${input.apps === 1 ? "app" : "apps"}` : "",
    input.keys > 0 ? `${input.keys} personal ${input.keys === 1 ? "key" : "keys"}` : "",
  ].filter(Boolean);
  logAudit({
    actorUserId: input.actor.id,
    actorEmail: input.actor.email,
    action: "ai.revoke_all",
    entityType: "ai_connection",
    entityId: null,
    summary: `Disconnected every AI app: ${parts.join(" and ")} for ${input.people} ${input.people === 1 ? "person" : "people"}, by ${input.actor.email}`,
    after: { apps: input.apps, keys: input.keys, people: input.people, connection_ids: input.ids.slice(0, 200) },
  });
}
