/**
 * Admin feature toggles. Pure decisions live here; the database read is
 * cached for the current request. A missing table keeps DEFAULT_FEATURE_FLAGS.
 * Product modules default on. The Asana request stub, rejected-file auto-delete, the AI
 * connector, and the R2 image engine default off.
 */

import { cache } from "react";

export const FEATURE_FLAG_KEYS = [
  "photo_releases_enabled",
  "photo_releases_require_checklist_on_approve",
  "core_assets_enabled",
  "share_links_enabled",
  "share_link_password_enabled",
  "share_link_login_enabled",
  "dropbox_import_enabled",
  "public_upload_links_enabled",
  "bulk_actions_enabled",
  "ai_tagging_enabled",
  "download_presets_admin_enabled",
  "activity_log_enabled",
  "browse_quick_actions_enabled",
  "keyboard_navigation_enabled",
  "bulk_undo_enabled",
  "notifications_enabled",
  "slack_notifications_enabled",
  "asset_expiry_enabled",
  "analytics_enabled",
  "embed_links_enabled",
  "smart_search_enabled",
  "ocr_phi_enabled",
  "similar_assets_enabled",
  "asset_requests_enabled",
  "public_request_links_enabled",
  "access_requests_enabled",
  "asana_request_tasks_enabled",
  "guest_role_enabled",
  "r2_originals",
  "rejected_auto_delete_enabled",
  "ai_connector_enabled",
  "r2_image_engine_enabled",
] as const;

export type FeatureFlagKey = (typeof FEATURE_FLAG_KEYS)[number];

export type FeatureFlags = Record<FeatureFlagKey, boolean>;

/** Current product behavior. Used until a row says otherwise, and if the table is not there yet. */
export const DEFAULT_FEATURE_FLAGS: FeatureFlags = {
  photo_releases_enabled: true,
  photo_releases_require_checklist_on_approve: true,
  core_assets_enabled: true,
  share_links_enabled: true,
  share_link_password_enabled: true,
  share_link_login_enabled: true,
  dropbox_import_enabled: true,
  public_upload_links_enabled: true,
  bulk_actions_enabled: true,
  ai_tagging_enabled: true,
  download_presets_admin_enabled: true,
  activity_log_enabled: true,
  browse_quick_actions_enabled: true,
  keyboard_navigation_enabled: true,
  bulk_undo_enabled: true,
  notifications_enabled: true,
  slack_notifications_enabled: true,
  asset_expiry_enabled: true,
  analytics_enabled: true,
  embed_links_enabled: true,
  smart_search_enabled: true,
  ocr_phi_enabled: true,
  similar_assets_enabled: true,
  asset_requests_enabled: true,
  public_request_links_enabled: true,
  access_requests_enabled: true,
  asana_request_tasks_enabled: false,
  guest_role_enabled: true,
  r2_originals: true,
  rejected_auto_delete_enabled: false,
  ai_connector_enabled: false,
  r2_image_engine_enabled: false,
};

export function isFeatureFlagKey(value: string): value is FeatureFlagKey {
  return (FEATURE_FLAG_KEYS as readonly string[]).includes(value);
}

export function photoReleasesEnabled(flags: FeatureFlags): boolean {
  return flags.photo_releases_enabled;
}

/**
 * Checklist (and the rest of the release approve gate) is required only when
 * the module is on and the sub-toggle is on. Master off ignores the sub-toggle.
 */
export function checklistRequiredOnApprove(flags: FeatureFlags): boolean {
  return flags.photo_releases_enabled && flags.photo_releases_require_checklist_on_approve;
}

/** Expired or revoked linked releases block Approve only while the module is on. */
export function releaseRestrictionBlocksApprove(flags: FeatureFlags): boolean {
  return flags.photo_releases_enabled;
}

export function coreAssetsEnabled(flags: FeatureFlags): boolean {
  return flags.core_assets_enabled;
}

export function shareLinksEnabled(flags: FeatureFlags): boolean {
  return flags.share_links_enabled;
}

export function shareLinkPasswordEnabled(flags: FeatureFlags): boolean {
  return flags.share_link_password_enabled;
}

export function shareLinkLoginEnabled(flags: FeatureFlags): boolean {
  return flags.share_link_login_enabled;
}

export function dropboxImportEnabled(flags: FeatureFlags): boolean {
  return flags.dropbox_import_enabled;
}

export function publicUploadLinksEnabled(flags: FeatureFlags): boolean {
  return flags.public_upload_links_enabled;
}

export function bulkActionsEnabled(flags: FeatureFlags): boolean {
  return flags.bulk_actions_enabled;
}

export function aiTaggingEnabled(flags: FeatureFlags): boolean {
  return flags.ai_tagging_enabled;
}

export function downloadPresetsAdminEnabled(flags: FeatureFlags): boolean {
  return flags.download_presets_admin_enabled;
}

export function activityLogEnabled(flags: FeatureFlags): boolean {
  return flags.activity_log_enabled;
}

export function browseQuickActionsEnabled(flags: FeatureFlags): boolean {
  return flags.browse_quick_actions_enabled;
}

export function keyboardNavigationEnabled(flags: FeatureFlags): boolean {
  return flags.keyboard_navigation_enabled;
}

export function bulkUndoEnabled(flags: FeatureFlags): boolean {
  return flags.bulk_undo_enabled;
}

export function notificationsEnabled(flags: FeatureFlags): boolean {
  return flags.notifications_enabled;
}

export function slackNotificationsEnabled(flags: FeatureFlags): boolean {
  return flags.slack_notifications_enabled;
}

export function assetExpiryEnabled(flags: FeatureFlags): boolean {
  return flags.asset_expiry_enabled;
}

export function analyticsEnabled(flags: FeatureFlags): boolean {
  return flags.analytics_enabled;
}

export function embedLinksEnabled(flags: FeatureFlags): boolean {
  return flags.embed_links_enabled;
}

export function smartSearchEnabled(flags: FeatureFlags): boolean {
  return flags.smart_search_enabled;
}

export function ocrPhiEnabled(flags: FeatureFlags): boolean {
  return flags.ocr_phi_enabled;
}

export function similarAssetsEnabled(flags: FeatureFlags): boolean {
  return flags.similar_assets_enabled;
}

export function assetRequestsEnabled(flags: FeatureFlags): boolean {
  return flags.asset_requests_enabled;
}

export function publicRequestLinksEnabled(flags: FeatureFlags): boolean {
  return flags.public_request_links_enabled;
}

export function accessRequestsEnabled(flags: FeatureFlags): boolean {
  return flags.access_requests_enabled;
}

/** Stub. Nothing in the request flow reads this. Settings shows it disabled. */
export function asanaRequestTasksEnabled(flags: FeatureFlags): boolean {
  return flags.asana_request_tasks_enabled;
}

/**
 * When off, admins cannot assign Guest to someone new. People who are already
 * guests stay guests: no downloads, watermarked previews.
 */
export function guestRoleEnabled(flags: FeatureFlags): boolean {
  return flags.guest_role_enabled;
}

/**
 * New big originals go to Cloudflare R2 (up to 100 GB, browser multipart, Dropbox jobs).
 * Off: back to the Supabase Storage path (200 MB). Stored originals stay readable either way.
 */
export function r2OriginalsEnabled(flags: FeatureFlags): boolean {
  return flags.r2_originals;
}

/** Stored copies of rejected files are deleted after 30 days. Off until an admin turns it on. */
export function rejectedAutoDeleteEnabled(flags: FeatureFlags): boolean {
  return flags.rejected_auto_delete_enabled;
}

/**
 * AI apps (Claude, ChatGPT, Cursor, scripts) can connect over MCP. Off until an admin turns it on.
 * While off, AI apps are paused: every call and token refresh answers 503 with Retry-After (never a
 * new sign-in), nothing is rotated or revoked, and the connect screen says AI apps are paused
 * (lib/ai-pause-rules.ts).
 */
export function aiConnectorEnabled(flags: FeatureFlags): boolean {
  return flags.ai_connector_enabled;
}

/**
 * Previews and download sizes from the in-house engine for files whose original is in R2
 * (lib/media-backend.ts). Off by default; MEDIA_BACKEND in the environment overrides it.
 */
export function r2ImageEngineEnabled(flags: FeatureFlags): boolean {
  return flags.r2_image_engine_enabled;
}

/**
 * Gate used by routes and pages. A missing key keeps its default because
 * `featureFlagsFromSettings` starts from `DEFAULT_FEATURE_FLAGS`.
 * Product gates default on. `asana_request_tasks_enabled`,
 * `rejected_auto_delete_enabled`, `ai_connector_enabled`, and `r2_image_engine_enabled` default off
 * and are not in this list.
 */
export const FEATURE_GATES = [
  { key: "share_links_enabled", allow: shareLinksEnabled },
  { key: "share_link_password_enabled", allow: shareLinkPasswordEnabled },
  { key: "share_link_login_enabled", allow: shareLinkLoginEnabled },
  { key: "dropbox_import_enabled", allow: dropboxImportEnabled },
  { key: "public_upload_links_enabled", allow: publicUploadLinksEnabled },
  { key: "bulk_actions_enabled", allow: bulkActionsEnabled },
  { key: "ai_tagging_enabled", allow: aiTaggingEnabled },
  { key: "download_presets_admin_enabled", allow: downloadPresetsAdminEnabled },
  { key: "activity_log_enabled", allow: activityLogEnabled },
  { key: "browse_quick_actions_enabled", allow: browseQuickActionsEnabled },
  { key: "keyboard_navigation_enabled", allow: keyboardNavigationEnabled },
  { key: "bulk_undo_enabled", allow: bulkUndoEnabled },
  { key: "notifications_enabled", allow: notificationsEnabled },
  { key: "slack_notifications_enabled", allow: slackNotificationsEnabled },
  { key: "asset_expiry_enabled", allow: assetExpiryEnabled },
  { key: "analytics_enabled", allow: analyticsEnabled },
  { key: "embed_links_enabled", allow: embedLinksEnabled },
  { key: "smart_search_enabled", allow: smartSearchEnabled },
  { key: "ocr_phi_enabled", allow: ocrPhiEnabled },
  { key: "similar_assets_enabled", allow: similarAssetsEnabled },
  { key: "asset_requests_enabled", allow: assetRequestsEnabled },
  { key: "public_request_links_enabled", allow: publicRequestLinksEnabled },
  { key: "access_requests_enabled", allow: accessRequestsEnabled },
  { key: "guest_role_enabled", allow: guestRoleEnabled },
  { key: "r2_originals", allow: r2OriginalsEnabled },
] as const satisfies readonly { key: FeatureFlagKey; allow: (flags: FeatureFlags) => boolean }[];

/** Nav items that belong to a module. Other hrefs stay visible. Child paths count too. */
export function staffNavHrefEnabled(href: string, flags: FeatureFlags): boolean {
  const path = href.split(/[?#]/)[0] || "/";
  if (path === "/branding" || path.startsWith("/branding/")) return coreAssetsEnabled(flags);
  if (path === "/releases" || path.startsWith("/releases/")) return photoReleasesEnabled(flags);
  if (path === "/links" || path.startsWith("/links/")) return publicUploadLinksEnabled(flags);
  if (path === "/admin/links" || path.startsWith("/admin/links/")) return publicUploadLinksEnabled(flags);
  if (path === "/activity" || path.startsWith("/activity/")) return activityLogEnabled(flags);
  if (path === "/notifications" || path.startsWith("/notifications/")) return notificationsEnabled(flags);
  if (path === "/analytics" || path.startsWith("/analytics/")) return analyticsEnabled(flags);
  if (path === "/embeds" || path.startsWith("/embeds/")) return embedLinksEnabled(flags);
  if (path === "/requests" || path.startsWith("/requests/")) return assetRequestsEnabled(flags);
  return true;
}

/**
 * Unwrap one app_settings value. node-pg usually parses jsonb already
 * (boolean stays boolean, string stays string). A raw JSON token is parsed
 * once so a jsonb string still reads as a string.
 */
export function readAppSetting(value: unknown): unknown {
  if (typeof value !== "string") return value;
  const trimmed = value.trim();
  if (trimmed === "true" || trimmed === "false" || trimmed === "null") {
    try {
      return JSON.parse(trimmed);
    } catch {
      return value;
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return value;
    }
  }
  return value;
}

/** Boolean toggles. A jsonb string "true" / "false" counts. Anything else keeps the fallback. */
export function readBooleanSetting(value: unknown, fallback: boolean): boolean {
  const parsed = readAppSetting(value);
  if (typeof parsed === "boolean") return parsed;
  if (parsed === "true") return true;
  if (parsed === "false") return false;
  return fallback;
}

/** Non-boolean settings are jsonb strings. Objects and booleans are not strings. */
export function readStringSetting(value: unknown): string | null {
  const parsed = readAppSetting(value);
  return typeof parsed === "string" ? parsed : null;
}

export function featureFlagsFromSettings(rows: readonly { key: string; value: unknown }[]): FeatureFlags {
  const flags: FeatureFlags = { ...DEFAULT_FEATURE_FLAGS };
  for (const row of rows) {
    if (!isFeatureFlagKey(row.key)) continue;
    flags[row.key] = readBooleanSetting(row.value, flags[row.key]);
  }
  return flags;
}

export function isMissingAppSettings(error: unknown): boolean {
  const code =
    typeof error === "object" && error && "code" in error ? String((error as { code: unknown }).code) : "";
  return code === "42P01" || code === "3F000";
}

export const getFeatureFlags = cache(async (): Promise<FeatureFlags> => {
  try {
    const { db } = await import("./db");
    const { rows } = await db().query<{ key: string; value: unknown }>(
      `select key, value from asset_library.app_settings where key = any($1::text[])`,
      [[...FEATURE_FLAG_KEYS]],
    );
    return featureFlagsFromSettings(rows);
  } catch (error) {
    if (isMissingAppSettings(error)) return { ...DEFAULT_FEATURE_FLAGS };
    throw error;
  }
});

export async function getFeatureFlag(key: FeatureFlagKey): Promise<boolean> {
  const flags = await getFeatureFlags();
  return flags[key];
}

/**
 * Checkbox forms omit an unchecked box. Only keys the form actually rendered
 * (submittedKeys) are written. A key that is not on the form keeps its stored value.
 */
export function flagsAfterFormSubmit(
  current: FeatureFlags,
  submittedKeys: readonly string[],
  checked: ReadonlySet<string>,
): { flags: FeatureFlags; keys: FeatureFlagKey[] } {
  const flags = { ...current };
  const keys: FeatureFlagKey[] = [];
  const seen = new Set<string>();
  for (const raw of submittedKeys) {
    if (!isFeatureFlagKey(raw) || seen.has(raw)) continue;
    seen.add(raw);
    keys.push(raw);
    flags[raw] = checked.has(raw);
  }
  return { flags, keys };
}

/** Writes only the keys present on `changes`. An empty change set does nothing. */
export async function saveFeatureFlagChanges(changes: Partial<FeatureFlags>, updatedByEmail: string): Promise<void> {
  const keys = (Object.keys(changes) as FeatureFlagKey[]).filter(
    (key) => isFeatureFlagKey(key) && typeof changes[key] === "boolean",
  );
  if (keys.length === 0) return;
  const flags: FeatureFlags = { ...DEFAULT_FEATURE_FLAGS };
  for (const key of keys) flags[key] = changes[key] as boolean;
  await saveFeatureFlags(flags, updatedByEmail, keys);
}

export async function saveFeatureFlags(
  flags: FeatureFlags,
  updatedByEmail: string,
  keys: readonly FeatureFlagKey[] = FEATURE_FLAG_KEYS,
): Promise<void> {
  const unique = [...new Set(keys)].filter(isFeatureFlagKey);
  if (unique.length === 0) return;
  const { db } = await import("./db");
  const client = await db().connect();
  try {
    await client.query("begin");
    for (const key of unique) {
      await client.query(
        `insert into asset_library.app_settings (key, value, updated_at, updated_by_email)
         values ($1, to_jsonb($2::boolean), now(), $3)
         on conflict (key) do update
           set value = excluded.value,
               updated_at = now(),
               updated_by_email = excluded.updated_by_email`,
        [key, flags[key], updatedByEmail],
      );
    }
    await client.query("commit");
  } catch (error) {
    await client.query("rollback").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
