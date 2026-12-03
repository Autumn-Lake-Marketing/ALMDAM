/**
 * Activity-log summaries and the append-only writer.
 * Summaries are pure. The insert is scheduled after the response and never blocks it.
 */

import { AsyncLocalStorage } from "node:async_hooks";

export const AUDIT_ENTITY_TYPES = [
  "asset",
  "release",
  "collection",
  "share_link",
  "gallery_link",
  "user",
  "setting",
  "upload_link",
  "preset",
  "embed_link",
  "request",
  "request_link",
  "core_kit",
  "ai_connection",
  "facility",
  "portal",
] as const;

export type AuditEntityType = (typeof AUDIT_ENTITY_TYPES)[number];

/** Bulk rows Undo can reverse, plus the undo marker itself. */
export const UNDO_LOG_ACTIONS = [
  "bulk.add_tags",
  "bulk.remove_tags",
  "bulk.archive",
  "bulk.add_to_collection",
  "bulk.undo",
] as const;

const SUMMARY_PHRASE: Record<string, string> = {
  "asset.upload": "Uploaded",
  "asset.version_upload": "New version uploaded",
  "asset.version_added_needs_review": "New version sent back to review",
  "asset.approve": "Approved",
  "asset.reject": "Rejected",
  "asset.rejected_purged": "Deleted stored files for a rejected file",
  "asset.rejected_kept": "Kept a rejected file",
  "asset.rejected_keep_cleared": "Stopped keeping a rejected file",
  "asset.restrict": "Restricted",
  "asset.unrestrict": "Restriction cleared",
  "asset.archive": "Archived",
  "asset.delete": "Deleted stored files",
  "asset.restore": "Restored",
  "asset.metadata_edit": "Metadata edited",
  "asset.rename": "Renamed",
  "asset.expired": "Expired",
  "asset.expiry_set": "Expiry date set",
  "asset.expiry_extended": "Expiry extended",
  "asset.expiry_cleared": "Expiry cleared",
  "share_link.opened": "Share link opened",
  "notification.sent": "Notification sent",
  "bulk.set_expiry": "Expiry set",
  "asset.ai_tags_rerun": "AI tags re-run",
  "release.create": "Release created",
  "release.edit": "Release edited",
  "release.revoke": "Release revoked",
  "release.form_upload": "Signed form uploaded",
  "release.link": "Release linked",
  "release.unlink": "Release unlinked",
  "release.auto_restrict": "Restricted because a linked release expired or was revoked",
  "collection.create": "Collection created",
  "collection.edit": "Collection edited",
  "collection.add_assets": "Assets added to a collection",
  "collection.remove_assets": "Assets removed from a collection",
  "collection.reorder": "Collection reordered",
  "collection.archive": "Collection archived",
  "collection.unarchive": "Collection unarchived",
  "collection.delete": "Collection deleted",
  "collection.owner_change": "Collection owner changed",
  "collection.access_change": "Collection access changed",
  "guest_share.file": "File shared with a guest",
  "share_link.create": "Share link created",
  "share_link.restricted_grant": "Shared a restricted file",
  "share_link.revoke": "Share link revoked",
  "share_link.password_changed": "Share link password changed",
  "share_link.expiry_change": "Share link end date changed",
  "gallery_link.create": "Gallery link created",
  "gallery_link.revoke": "Gallery link revoked",
  "gallery_link.edit": "Gallery link edited",
  "upload_link.create": "Upload link created",
  "upload_link.edit": "Upload link edited",
  "upload_link.revoke": "Upload link revoked",
  "user.role_change": "Role changed",
  "user.deactivate": "User deactivated",
  "user.reactivate": "User reactivated",
  "user.access_change": "Access changed",
  "user.profile_facility": "Profile facility changed",
  "user.display_name": "Display name changed",
  "user.creator_match_confirm": "Creator name linked to a person",
  "user.creator_match_dismiss": "Creator name match dismissed",
  "asset.review_request": "Review requested",
  "asset.review_request_comment": "Review feedback sent",
  "asset.review_request_close": "Review request closed",
  "invite.create": "Invite created",
  "invite.delete": "Invite deleted",
  "domain.add": "Domain added",
  "domain.remove": "Domain removed",
  "user.account_setup": "First-time sign-in account requested",
  "region.add": "Region added",
  "region.rename": "Region renamed",
  "region.remove": "Region removed",
  "setting.feature_toggle": "Feature toggle updated",
  "preset.create": "Added a download size",
  "preset.edit": "Edited a download size",
  "preset.deactivate": "Turned off a download size",
  "preset.reorder": "Reordered download sizes",
  "bulk.add_tags": "Tags added",
  "bulk.remove_tags": "Tags removed",
  "bulk.add_to_collection": "Added to a collection",
  "bulk.archive": "Archived",
  "bulk.approve": "Approved",
  "bulk.ai_tags": "AI tags re-run",
  "bulk.undo": "Undid a bulk change",
  "embed.create": "Embed link created",
  "embed.revoke": "Embed link revoked",
  "embed.blocked_first": "Embed link blocked",
  "request.create": "Request created",
  "request.status_change": "Request status changed",
  "request.assign": "Request assigned",
  "request.fulfil": "Request fulfilled",
  "request.access_decision": "Access request answered",
  "request.decline": "Request declined",
  "request_link.create": "Request link created",
  "request_link.revoke": "Request link revoked",
  "ai.connect": "AI app connected",
  "ai.key_create": "Personal AI key created",
  "ai.revoke": "AI connection disconnected",
  "ai.tool_call": "AI app used a tool",
  "core.delete": "Branding kit deleted",
  "core.add_file": "File added to a Branding kit",
  "core.remove_file": "File removed from a Branding kit",
  "core_kit.import": "Branding logos imported",
  "setting.ai_limit": "AI limit changed",
  "facility.details_edit": "Facility details edited",
  "brand_template.download": "Brand template downloaded",
  "portal.read": "Marketing Portal read",
  "portal.denied": "Marketing Portal request refused",
};

/** Keys that must never land in an audit payload. */
const FORBIDDEN_AUDIT_KEYS = new Set([
  "full_name",
  "guardian_name",
  "subject_name",
  "subjects",
  "filename",
  "notes",
  "revoke_reason",
  "form_object_path",
  "password",
  "password_hash",
  "token",
  "alt_text",
  "details",
  "requester_name",
  "requester_email",
  "decline_reason",
  "internal_notes",
  "reason",
]);

export type AuditEntry = {
  actorUserId?: string | null;
  actorEmail?: string | null;
  /**
   * "ai" when an AI app acted for actorEmail; "service" for another app calling ALMDAM server to
   * server (the Marketing Portal read API). People (and system jobs) leave it unset.
   */
  actorKind?: "user" | "ai" | "service";
  /** asset_library.ai_connections.id for AI rows. */
  aiConnectionId?: string | null;
  action: string;
  entityType: AuditEntityType;
  entityId?: string | null;
  assetId?: string | null;
  batchId?: string | null;
  summary?: string;
  detail?: string | null;
  count?: number | null;
  before?: unknown;
  after?: unknown;
};

export function buildAuditSummary(input: {
  action: string;
  actorEmail?: string | null;
  detail?: string | null;
  count?: number | null;
}): string {
  const actor = (input.actorEmail ?? "").trim() || "unknown";
  if (input.action === "release.auto_restrict") {
    return SUMMARY_PHRASE["release.auto_restrict"];
  }
  const phrase = SUMMARY_PHRASE[input.action] ?? input.action;
  const detail = (input.detail ?? "").trim();
  const countBit = input.count != null ? ` (${input.count})` : "";
  const detailBit = detail ? ` (${detail})` : "";
  return `${phrase}${countBit} by ${actor}${detailBit}`;
}

export function scrubAuditJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => scrubAuditJson(item));
  if (!value || typeof value !== "object") return value;
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_AUDIT_KEYS.has(key)) continue;
    out[key] = scrubAuditJson(item);
  }
  return out;
}

const ALWAYS_LOGGED_ACTIONS: readonly string[] = ["release.form_view", "asset.rejected_purged", "asset.delete", "user.account_setup"];

export function auditWriteAllowed(
  action: string,
  batchId: string | null | undefined,
  flags: { activity_log_enabled: boolean; bulk_undo_enabled: boolean },
): boolean {
  if (flags.activity_log_enabled) return true;
  // Opening a signed photo-release form (PHI) is always recorded, even with the Activity log off.
  if (ALWAYS_LOGGED_ACTIONS.includes(action)) return true;
  // Everything an AI app does, and connecting or disconnecting one, is always recorded too.
  if (action.startsWith("ai.")) return true;
  // So is every read by the Marketing Portal (a service with its own token).
  if (action.startsWith("portal.")) return true;
  if (!flags.bulk_undo_enabled || !batchId) return false;
  return (UNDO_LOG_ACTIONS as readonly string[]).includes(action);
}

function scheduleAfter(task: () => Promise<void>): void {
  void import("next/server")
    .then(({ after }) => {
      try {
        after(() => {
          void task().catch((error) => console.error("[audit]", error));
        });
      } catch (error) {
        console.error("[audit]", error);
      }
    })
    .catch((error) => console.error("[audit]", error));
}

/** The AI connection a tool call runs for, and the person it acts as. */
export type AiActing = { email: string; connectionId: string };

const aiActing = new AsyncLocalStorage<AiActing>();

/**
 * Runs one AI tool call. Every Activity row written inside it as that person gets the AI badge
 * and the connection id, so changes made through shared lib functions (lift a restriction, set an
 * expiry, create a link, ...) show as done by the AI app without each function passing it along.
 */
export function runAsAiApp<T>(acting: AiActing, work: () => T): T {
  return aiActing.run(acting, work);
}

function sameEmail(a: string | null | undefined, b: string): boolean {
  const left = (a ?? "").trim().toLowerCase();
  return Boolean(left) && left === b.trim().toLowerCase();
}

/**
 * Pure: marks rows the person wrote during an AI call as done by the AI app. Rows that already
 * say who did them, and system rows (another actor, such as the photo-release job), are left alone.
 */
export function withAiAttribution(rows: readonly AuditEntry[], acting: AiActing | undefined): AuditEntry[] {
  if (!acting) return [...rows];
  return rows.map((row) =>
    row.actorKind || row.aiConnectionId || !sameEmail(row.actorEmail, acting.email)
      ? row
      : { ...row, actorKind: "ai" as const, aiConnectionId: acting.connectionId },
  );
}

/** Rows worth writing: an action, and not an explicitly empty summary. AI calls add the AI badge. */
function auditRows(entry: AuditEntry | readonly AuditEntry[]): AuditEntry[] {
  const rows = (Array.isArray(entry) ? [...entry] : [entry as AuditEntry]).filter((row) => row.action && row.summary !== "");
  return withAiAttribution(rows, aiActing.getStore());
}

/**
 * Pure: one multi-row insert for audit_log. Null when there is nothing to write.
 * actor_kind and ai_connection_id are written only when a row comes from an AI app, names an
 * AI connection, or comes from a service, so other rows keep working on a database without
 * 20261014120200_audit_actor_kind.sql. `serviceAsUser` writes "service" rows as "user" (a
 * database without 20261125120000_audit_actor_kind_service.sql refuses "service").
 */
export function buildAuditInsert(
  entries: readonly AuditEntry[],
  opts: { serviceAsUser?: boolean } = {},
): { text: string; values: unknown[] } | null {
  if (entries.length === 0) return null;
  const withAi = entries.some((row) => row.actorKind === "ai" || row.actorKind === "service" || Boolean(row.aiConnectionId));
  const values: unknown[] = [];
  const tuples: string[] = [];
  for (const row of entries) {
    const summary = row.summary ?? buildAuditSummary(row);
    const base = values.length;
    values.push(
      row.actorUserId ?? null,
      row.actorEmail?.trim() || null,
      row.action,
      row.entityType,
      row.entityId ?? null,
      row.assetId ?? null,
      row.batchId ?? null,
      summary,
      row.before == null ? null : JSON.stringify(scrubAuditJson(row.before)),
      row.after == null ? null : JSON.stringify(scrubAuditJson(row.after)),
    );
    let tuple = `$${base + 1}::uuid, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}::uuid, $${base + 7}::uuid, $${base + 8}, $${base + 9}::jsonb, $${base + 10}::jsonb`;
    if (withAi) {
      const kind = row.actorKind === "ai" ? "ai" : row.actorKind === "service" && !opts.serviceAsUser ? "service" : "user";
      values.push(kind, row.aiConnectionId ?? null);
      tuple += `, $${base + 11}, $${base + 12}::uuid`;
    }
    tuples.push(`(${tuple})`);
  }
  const columns = `actor_user_id, actor_email, action, entity_type, entity_id, asset_id, batch_id, summary, before, after${
    withAi ? ", actor_kind, ai_connection_id" : ""
  }`;
  return {
    text: `insert into asset_library.audit_log
         (${columns})
       values ${tuples.join(", ")}`,
    values,
  };
}

type AuditQueryable = { query: (text: string, values?: unknown[]) => Promise<unknown> };

/**
 * Write audit rows now, on the caller's connection, so they commit or roll back with the change.
 * Bulk Undo depends on these rows, so a failure throws instead of being swallowed.
 * The caller decides whether the row is allowed (`auditWriteAllowed`).
 */
export async function insertAuditRows(
  client: AuditQueryable,
  entry: AuditEntry | readonly AuditEntry[],
): Promise<void> {
  const insert = buildAuditInsert(auditRows(entry));
  if (!insert) return;
  await client.query(insert.text, insert.values);
}

/** Insert after the response. Failures are logged and swallowed. No-op rows are dropped. */
export function logAudit(entry: AuditEntry | readonly AuditEntry[]): void {
  const list = auditRows(entry);
  if (list.length === 0) return;
  scheduleAfter(async () => {
    const { getFeatureFlags } = await import("./feature-flags");
    const { db } = await import("./db");
    const flags = await getFeatureFlags();
    const keep = list.filter((row) => auditWriteAllowed(row.action, row.batchId, flags));
    const insert = buildAuditInsert(keep);
    if (!insert) return;
    try {
      await db().query(insert.text, insert.values);
    } catch (error) {
      // Before 20261125120000_audit_actor_kind_service.sql the check allows only user and ai.
      const { pgErrorCode } = await import("./pg-errors");
      if (pgErrorCode(error) !== "23514" || !keep.some((row) => row.actorKind === "service")) throw error;
      const retry = buildAuditInsert(keep, { serviceAsUser: true });
      if (retry) await db().query(retry.text, retry.values);
    }
  });
}
