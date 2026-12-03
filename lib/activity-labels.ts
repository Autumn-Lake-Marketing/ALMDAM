/**
 * Plain names for the activity log. No database.
 */

import { SETTINGS } from "./settings-registry";

export const ACTIVITY_KINDS = ["files", "downloads", "searches", "requests", "sharing", "people", "settings", "alerts", "ai"] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

const ACTION_LABEL: Record<string, string> = {
  "asset.upload": "Uploaded a file",
  "asset.version_upload": "Uploaded a new version",
  "asset.version_added_needs_review": "Sent a file back to review with a new version",
  "asset.approve": "Approved a file",
  "asset.reject": "Rejected a file",
  "asset.rejected_purged": "Deleted a rejected file's stored copies",
  "asset.rejected_kept": "Kept a rejected file",
  "asset.rejected_keep_cleared": "Stopped keeping a rejected file",
  "asset.restrict": "Restricted a file",
  "asset.unrestrict": "Cleared a restriction",
  "asset.archive": "Archived a file",
  "asset.delete": "Deleted a file's stored copies",
  "asset.restore": "Restored a file",
  "asset.metadata_edit": "Edited file details",
  "asset.rename": "Renamed a file",
  "asset.expired": "File reached its expiry date",
  "asset.expiry_set": "Set an expiry date",
  "asset.expiry_extended": "Extended an expiry date",
  "asset.expiry_cleared": "Cleared an expiry date",
  "asset.ai_tags_rerun": "Re-ran automatic tags",
  "bulk.add_tags": "Added tags",
  "bulk.remove_tags": "Removed tags",
  "bulk.add_to_collection": "Added files to a collection",
  "bulk.archive": "Archived files",
  "bulk.approve": "Approved files",
  "bulk.ai_tags": "Re-ran automatic tags",
  "bulk.undo": "Undid a bulk change",
  "bulk.set_expiry": "Set expiry dates",
  "release.create": "Created a photo release",
  "release.edit": "Edited a photo release",
  "release.revoke": "Withdrew a photo release",
  "release.form_upload": "Uploaded a signed form",
  "release.form_view": "Opened a signed form",
  "release.link": "Linked a release to a file",
  "release.unlink": "Unlinked a release",
  "release.auto_restrict": "Restricted a file because a release ended",
  "collection.create": "Created a collection",
  "collection.edit": "Edited a collection",
  "collection.add_assets": "Added files to a collection",
  "collection.remove_assets": "Removed files from a collection",
  "collection.reorder": "Reordered a collection",
  "collection.archive": "Archived a collection",
  "collection.unarchive": "Unarchived a collection",
  "collection.delete": "Deleted a collection",
  "collection.owner_change": "Changed a collection's owner",
  "collection.access_change": "Changed who can see a collection",
  "guest_share.file": "Shared a file with a guest",
  "share_link.create": "Created a share link",
  "share_link.restricted_grant": "Shared a restricted file",
  "share_link.revoke": "Turned off a share link",
  "share_link.opened": "Shared link opened",
  "share_link.password_changed": "Changed a share link password",
  "share_link.expiry_change": "Changed when a share link ends",
  "gallery_link.create": "Created a gallery link",
  "gallery_link.revoke": "Turned off a gallery link",
  "gallery_link.edit": "Edited a gallery link",
  "upload_link.create": "Created an upload link",
  "upload_link.edit": "Edited an upload link",
  "upload_link.revoke": "Turned off an upload link",
  "user.role_change": "Changed a role",
  "user.deactivate": "Deactivated a person",
  "user.reactivate": "Reactivated a person",
  "user.access_change": "Changed what a person can do",
  "user.profile_facility": "Set a person's facility",
  "user.display_name": "Changed a display name",
  "user.creator_match_confirm": "Linked a Creator name to a person",
  "user.creator_match_dismiss": "Dismissed a Creator name match",
  "asset.review_request": "Asked someone to review a file",
  "asset.review_request_comment": "Sent feedback on a review request",
  "asset.review_request_close": "Closed a review request",
  "invite.create": "Pre-approved an email",
  "invite.delete": "Removed a pre-approved email",
  "domain.add": "Added a sign-in domain",
  "domain.remove": "Removed a sign-in domain",
  "user.account_setup": "Asked for a first-time sign-in account",
  "region.add": "Added a region",
  "region.rename": "Renamed a region",
  "region.remove": "Removed a region",
  "setting.feature_toggle": "Changed a setting",
  "preset.create": "Added a download size",
  "preset.edit": "Edited a download size",
  "preset.deactivate": "Turned off a download size",
  "preset.reorder": "Reordered download sizes",
  "embed.create": "Created an embed link",
  "embed.revoke": "Turned off an embed link",
  "embed.blocked_first": "An embed link was blocked",
  "request.create": "Created a request",
  "request.status_change": "Updated a request",
  "request.assign": "Assigned a request",
  "request.fulfil": "Fulfilled a request",
  "request.decline": "Declined a request",
  "request.access_decision": "Answered part of an access request",
  "request_link.create": "Created a request link",
  "request_link.revoke": "Turned off a request link",
  "notification.sent": "Alert sent",
  "user.sign_in": "Signed in",
  "user.password_change": "Changed password",
  "user.notifications": "Updated notification preferences",
  "user.dropbox_connect": "Connected Dropbox",
  "core.download": "Downloaded a Branding kit",
  "core.create": "Created a Branding kit",
  "core.edit": "Edited a Branding kit",
  "core.delete": "Deleted a Branding kit",
  "core.add_file": "Added a file to a Branding kit",
  "core.remove_file": "Removed a file from a Branding kit",
  "core_kit.import": "Imported branding logos",
  "preset.personal_save": "Saved a download size",
  "preset.personal_delete": "Removed a download size",
  "download.file": "Downloaded a file",
  "download.share": "Downloaded from a shared link",
  "search.query": "Searched",
  "ai.connect": "Connected an AI app",
  "ai.key_create": "Created a personal AI key",
  "ai.revoke": "Disconnected an AI app",
  "ai.revoke_all": "Disconnected every AI app",
  "ai.tool_call": "An AI app used ALMDAM",
  "ai.tool_switch": "Turned an AI tool on or off",
  "setting.ai_limit": "Changed an AI limit",
  "facility.details_edit": "Edited facility details",
  "brand_template.download": "Downloaded a brand template",
  "portal.read": "Marketing Portal read data",
  "portal.denied": "Refused a Marketing Portal request",
  "originals.backfill_batch": "Copied older originals to R2",
  "originals.cloudinary_copy_series": "Confirmed a Cloudinary to R2 originals copy",
  "originals.cloudinary_copy_claim": "Started a Cloudinary to R2 copy batch",
  "originals.cloudinary_copy_batch": "Copied originals from Cloudinary to R2",
};

const KIND_PREFIX: { kind: ActivityKind; prefixes: string[] }[] = [
  { kind: "files", prefixes: ["asset.", "bulk.", "preset.", "release.", "core.create", "core.edit", "core.delete", "core.add_file", "core.remove_file", "core_kit."] },
  { kind: "downloads", prefixes: ["download.", "core.download", "brand_template."] },
  { kind: "searches", prefixes: ["search."] },
  { kind: "requests", prefixes: ["request.", "request_link."] },
  { kind: "sharing", prefixes: ["share_link.", "gallery_link.", "embed.", "collection.", "upload_link.", "guest_share.", "portal."] },
  { kind: "people", prefixes: ["user.", "invite.", "domain."] },
  { kind: "settings", prefixes: ["setting.", "facility.", "region.", "originals."] },
  { kind: "alerts", prefixes: ["notification."] },
  { kind: "ai", prefixes: ["ai."] },
];

export function isActivityKind(value: string): value is ActivityKind {
  return (ACTIVITY_KINDS as readonly string[]).includes(value);
}

export function activityKind(action: string): ActivityKind | null {
  for (const row of KIND_PREFIX) {
    if (row.prefixes.some((prefix) => action.startsWith(prefix))) return row.kind;
  }
  return null;
}

export function actionsForKind(kind: ActivityKind): string[] {
  return Object.keys(ACTION_LABEL).filter((action) => activityKind(action) === kind);
}

/** SQL `like` prefixes for a type filter. Includes actions that are not in the label map. */
export function kindLikePrefixes(kind: ActivityKind): string[] {
  return KIND_PREFIX.find((row) => row.kind === kind)?.prefixes ?? [];
}

export function activityActionLabel(action: string, summary = ""): string {
  if (action === "setting.feature_toggle") return plainSettingSummary(summary);
  if (
    action === "download.file" ||
    action === "download.share" ||
    action === "search.query" ||
    action === "share_link.restricted_grant" ||
    action === "setting.ai_limit" ||
    action.startsWith("ai.") ||
    action.startsWith("originals.")
  ) {
    return summary.trim() || ACTION_LABEL[action] || "Other change";
  }
  return ACTION_LABEL[action] ?? "Other change";
}

/** "Oct 7, 2026" in the library time zone. */
export function formatHistoryStart(iso: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  return date.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "Asia/Hebron",
  });
}

export function plainSettingSummary(summary: string): string {
  let text = summary;
  const labels: string[] = [];
  for (const entry of SETTINGS) {
    if (entry.kind !== "flag" && entry.kind !== "boolean" && entry.kind !== "string") continue;
    if (!text.includes(entry.id)) continue;
    text = text.replaceAll(entry.id, entry.label);
    labels.push(entry.label);
  }
  if (text.startsWith("Changed setting:")) return text.replace(/\s+by\s+\S+$/, "");
  const change =
    text.match(/\b(on → off|off → on)\b/i) ??
    text.match(/\b((?:guest|viewer|contributor|approver|admin) → (?:guest|viewer|contributor|approver|admin))\b/i);
  if (labels.length === 1 && change) return `Changed setting: ${labels[0]} (${change[1]})`;
  if (labels.length === 1) return `Changed setting: ${labels[0]}`;
  return "Changed a setting";
}

export function settingChangeSummary(label: string, from: string, to: string): string {
  return `Changed setting: ${label} (${from} → ${to})`;
}

export function activityItem(row: {
  entity_type: string;
  entity_id: string | null;
  asset_id: string | null;
}): { href: string; label: string } | null {
  const id = row.entity_id;
  switch (row.entity_type) {
    case "asset":
      return row.asset_id ? { href: `/assets/${row.asset_id}`, label: "File" } : null;
    case "request":
      return id ? { href: `/requests/${id}`, label: "Request" } : null;
    case "request_link":
      return { href: "/requests/links", label: "Request link" };
    case "collection":
      return id ? { href: `/collections/${id}`, label: "Collection" } : null;
    case "share_link":
    case "gallery_link":
      return { href: "/collections", label: "Share link" };
    case "user":
    case "invite":
      return { href: "/settings/users", label: "Person" };
    case "domain":
      return { href: "/settings/users", label: "Sign-in domain" };
    case "setting":
      return { href: "/settings", label: "Setting" };
    case "upload_link":
      return { href: "/admin/links", label: "Outside upload links" };
    case "embed_link":
      return { href: "/embeds", label: "Embed link" };
    case "preset":
      return { href: "/settings/library", label: "Download size" };
    case "core_kit":
      return id ? { href: `/branding/${id}`, label: "Branding kit" } : { href: "/branding", label: "Branding kit" };
    case "release":
      return id ? { href: `/releases/${id}`, label: "Release" } : { href: "/releases", label: "Release" };
    case "ai_connection":
      if (row.asset_id) return { href: `/assets/${row.asset_id}`, label: "File" };
      return id ? { href: `/activity?connection=${encodeURIComponent(id)}`, label: "AI connection" } : null;
    default:
      return row.asset_id ? { href: `/assets/${row.asset_id}`, label: "File" } : null;
  }
}

/**
 * The Activity total when the whole feed was not counted: exact on the last page (the rows before
 * it plus the ones shown), unknown (null) while there is more.
 */
export function activityTotal(page: { offset: number; shown: number; hasMore: boolean }): number | null {
  return page.hasMore ? null : Math.max(0, page.offset) + Math.max(0, page.shown);
}

/** "Showing 51–100 of 120", or "Showing 1–50 · more on the next page" when the total is not known. */
export function activityRangeLabel(page: { offset: number; shown: number; total: number | null }): string {
  const start = page.shown === 0 ? 0 : page.offset + 1;
  const end = page.offset + page.shown;
  return page.total == null ? `Showing ${start}–${end} · more on the next page` : `Showing ${start}–${end} of ${page.total}`;
}
