/**
 * Map of the admin Settings area. Pure data: no React, no server-only, no database.
 * A new flag or setting adds one entry here and shows up in its section, in search,
 * and (when module is set) on All features.
 */

import { hasRole, type AppRole } from "./auth-rules";

export type SettingsSectionId =
  | "general"
  | "users"
  | "library"
  | "sharing"
  | "notifications"
  | "ai"
  | "compliance"
  | "integrations"
  | "requests";

export const SETTINGS_SECTIONS: readonly {
  id: SettingsSectionId;
  label: string;
  path: `/settings/${string}`;
  icon: string;
  blurb: string;
  minRole: AppRole;
}[] = [
  {
    id: "general",
    label: "General",
    path: "/settings/general",
    icon: "SlidersHorizontal",
    blurb: "Every feature at a glance.",
    minRole: "admin",
  },
  {
    id: "users",
    label: "Users & access",
    path: "/settings/users",
    icon: "Users",
    blurb: "Who can sign in, and as which role.",
    minRole: "admin",
  },
  {
    id: "library",
    label: "Library",
    path: "/settings/library",
    icon: "Images",
    blurb: "How people browse, select, and download.",
    minRole: "admin",
  },
  {
    id: "sharing",
    label: "Sharing",
    path: "/settings/sharing",
    icon: "Share2",
    blurb: "Links for people outside ALMDAM.",
    minRole: "admin",
  },
  {
    id: "notifications",
    label: "Notifications",
    path: "/settings/notifications",
    icon: "Bell",
    blurb: "The bell, the notifications page, and Slack.",
    minRole: "admin",
  },
  {
    id: "ai",
    label: "AI & smart search",
    path: "/settings/ai",
    icon: "Sparkles",
    blurb: "Tags, search, similar files, and the AI connection.",
    minRole: "admin",
  },
  {
    id: "compliance",
    label: "Compliance",
    path: "/settings/compliance",
    icon: "ShieldCheck",
    blurb: "Photo consent, private health info, and expiry dates.",
    minRole: "admin",
  },
  {
    id: "integrations",
    label: "Integrations",
    path: "/settings/integrations",
    icon: "Plug",
    blurb: "AI apps, Dropbox, Slack, the AI connection, and Asana.",
    minRole: "admin",
  },
  {
    id: "requests",
    label: "Requests",
    path: "/settings/requests",
    icon: "Inbox",
    blurb: "Staff requests, public request links, and access requests.",
    minRole: "admin",
  },
];

export type SettingKind = "flag" | "boolean" | "string" | "panel" | "status" | "link";

export type SettingEntry = {
  id: string;
  kind: SettingKind;
  section: SettingsSectionId;
  group?: string;
  label: string;
  description: string;
  offNote?: string;
  parent?: string;
  minRole: AppRole;
  keywords?: string[];
  module?: boolean;
  defaultValue?: boolean;
  href?: string;
  legacyAnchors?: string[];
  /** Stub rows stay disabled. The form still posts the current value. */
  readOnly?: boolean;
  /** Help article id. Defaults to the setting id. */
  helpId?: string;
  /** Hidden until the feature exists. The registry entry stays for the flag. */
  hidden?: boolean;
};

export const SETTINGS: readonly SettingEntry[] = [
  {
    id: "all-features",
    kind: "panel",
    section: "general",
    label: "All features",
    description: "Every feature, and who changed it.",
    minRole: "admin",
    keywords: ["toggles", "modules", "overview", "features"],
    legacyAnchors: ["feature-toggles", "settings-features"],
  },
  {
    id: "activity_log_enabled",
    kind: "flag",
    section: "general",
    group: "Admin tools",
    label: "Activity log",
    description: "A history of who changed what.",
    offNote: "The Activity page is hidden. Undo can still record what it needs.",
    minRole: "admin",
    keywords: ["audit", "history"],
    module: true,
    defaultValue: true,
  },
  {
    id: "activity-page",
    kind: "link",
    section: "general",
    group: "Admin tools",
    label: "Open activity",
    description: "Open the activity history.",
    parent: "activity_log_enabled",
    minRole: "admin",
    href: "/activity",
  },
  {
    id: "analytics_enabled",
    kind: "flag",
    section: "general",
    group: "Admin tools",
    label: "Analytics",
    description: "Reports on downloads, searches, and people.",
    offNote: "The page is hidden. Searches are still counted.",
    minRole: "admin",
    keywords: ["reports", "csv", "dashboard"],
    module: true,
    defaultValue: true,
  },
  {
    id: "analytics-page",
    kind: "link",
    section: "general",
    group: "Admin tools",
    label: "Open analytics",
    description: "Open the reports.",
    parent: "analytics_enabled",
    minRole: "admin",
    href: "/analytics",
  },
  {
    id: "guest_role_enabled",
    kind: "flag",
    section: "users",
    group: "Roles",
    label: "Guest role",
    description: "View-only access, with watermarked previews.",
    offNote: "Guest is hidden for new assignments. People who are already guests stay guests.",
    minRole: "admin",
    keywords: ["guest", "watermark", "preview", "download"],
    module: true,
    defaultValue: true,
  },
  {
    id: "users",
    kind: "panel",
    section: "users",
    label: "Users",
    description: "People, roles, and who can sign in.",
    minRole: "admin",
    keywords: ["role", "deactivate", "last admin"],
    legacyAnchors: ["settings-users"],
  },
  {
    id: "allowed-domains",
    kind: "panel",
    section: "users",
    label: "Allowed domains",
    description: "These email domains can sign in.",
    minRole: "admin",
    keywords: ["sso", "domain", "email"],
    legacyAnchors: ["settings-domains"],
  },
  {
    id: "invites",
    kind: "panel",
    section: "users",
    label: "Pre-approve email",
    description: "Let one exact email sign in.",
    minRole: "admin",
    keywords: ["invite", "email"],
    legacyAnchors: ["settings-invites"],
  },
  {
    id: "core_assets_enabled",
    kind: "flag",
    section: "library",
    group: "Branding",
    label: "Branding",
    description: "Brand kits, logos, and colors.",
    offNote: "Branding is hidden. Files already brought in stay.",
    minRole: "admin",
    keywords: ["brand", "branding", "core", "kits", "logos"],
    module: true,
    defaultValue: true,
  },
  {
    id: "bulk_actions_enabled",
    kind: "flag",
    section: "library",
    group: "Bulk tools",
    label: "Bulk actions",
    description: "Change or download several files at once.",
    offNote: "Checkboxes and the action bar are hidden. Single-asset actions stay.",
    minRole: "admin",
    keywords: ["select", "multi", "zip"],
    module: true,
    defaultValue: true,
  },
  {
    id: "bulk_undo_enabled",
    kind: "flag",
    section: "library",
    group: "Bulk tools",
    label: "Undo for bulk changes",
    description: "Undo right after a bulk change.",
    offNote: "No Undo button.",
    parent: "bulk_actions_enabled",
    minRole: "admin",
    keywords: ["undo", "toast"],
    defaultValue: true,
  },
  {
    id: "download_presets_admin_enabled",
    kind: "flag",
    section: "library",
    group: "Downloads",
    label: "Edit download sizes",
    description: "Add and change shared download sizes.",
    offNote: "The editor is hidden. Current sizes keep working.",
    minRole: "admin",
    keywords: ["presets", "sizes", "crop"],
    module: true,
    defaultValue: true,
  },
  {
    id: "download-presets",
    kind: "panel",
    section: "library",
    group: "Downloads",
    label: "Download sizes",
    description: "Sizes staff pick when they download.",
    parent: "download_presets_admin_enabled",
    minRole: "admin",
    keywords: ["original", "web large", "social square"],
    legacyAnchors: ["settings-presets"],
  },
  {
    id: "regions",
    kind: "panel",
    section: "library",
    group: "Regions",
    label: "Regions",
    description: "Your own list of regions uploads can be given, next to facilities.",
    minRole: "admin",
    keywords: ["region", "regions", "area", "territory", "facility", "upload link"],
  },
  {
    id: "browse_quick_actions_enabled",
    kind: "flag",
    section: "library",
    group: "Browsing & search",
    label: "Card quick actions",
    description: "Quick actions on library cards.",
    offNote: "Hidden on cards; the asset page still has them.",
    minRole: "admin",
    keywords: ["hover", "cards"],
    module: true,
    defaultValue: true,
  },
  {
    id: "keyboard_navigation_enabled",
    kind: "flag",
    section: "library",
    group: "Browsing & search",
    label: "Keyboard shortcuts",
    description: "Move through the library with keys.",
    offNote: "Shortcuts are off. Slash still jumps to search.",
    minRole: "admin",
    keywords: ["shortcuts", "keyboard"],
    module: true,
    defaultValue: true,
  },
  {
    id: "share_links_enabled",
    kind: "flag",
    section: "sharing",
    group: "Share links",
    label: "Share links",
    description: "Links for people outside ALMDAM.",
    offNote: "Every share link shows unavailable until this is on.",
    minRole: "admin",
    keywords: ["watermark", "gallery", "collections"],
    module: true,
    defaultValue: true,
  },
  {
    id: "share_link_password_enabled",
    kind: "flag",
    section: "sharing",
    group: "Share links",
    label: "Password-protected links",
    description: "Ask for a password on a link.",
    offNote: "The option is hidden and existing password links stop opening.",
    parent: "share_links_enabled",
    minRole: "admin",
    keywords: ["password"],
    defaultValue: true,
  },
  {
    id: "share_link_login_enabled",
    kind: "flag",
    section: "sharing",
    group: "Share links",
    label: "Sign-in-required links",
    description: "Ask staff to sign in on a link.",
    offNote: "The option is hidden and existing sign-in links stop opening.",
    parent: "share_links_enabled",
    minRole: "admin",
    keywords: ["login", "sso"],
    defaultValue: true,
  },
  {
    id: "embed_links_enabled",
    kind: "flag",
    section: "sharing",
    group: "Embeds",
    label: "Embed links",
    description: "Show an approved image on a website.",
    offNote: "Embedded images stop showing. Links are kept.",
    minRole: "admin",
    keywords: ["embed", "img", "snippet"],
    module: true,
    defaultValue: true,
  },
  {
    id: "embeds-page",
    kind: "link",
    section: "sharing",
    group: "Embeds",
    label: "Open embeds",
    description: "See embed links and switch one off.",
    parent: "embed_links_enabled",
    minRole: "admin",
    href: "/embeds",
  },
  {
    id: "public_upload_links_enabled",
    kind: "flag",
    section: "sharing",
    group: "Outside upload links",
    label: "Outside upload links",
    description: "Links for people outside the company to upload files.",
    offNote: "The page is hidden and those links stop accepting new files.",
    minRole: "admin",
    keywords: ["drop", "intake", "upload"],
    module: true,
    defaultValue: true,
  },
  {
    id: "upload-links-page",
    kind: "link",
    section: "sharing",
    group: "Outside upload links",
    label: "Open outside upload links",
    description: "Create and manage links for people outside the company.",
    parent: "public_upload_links_enabled",
    minRole: "admin",
    href: "/admin/links",
  },
  {
    id: "notifications_enabled",
    kind: "flag",
    section: "notifications",
    label: "Notifications",
    description: "Alerts in the bell and on the page.",
    offNote: "No new notices are stored, so nothing goes to Slack either.",
    minRole: "admin",
    keywords: ["bell", "inbox"],
    module: true,
    defaultValue: true,
  },
  {
    id: "slack_notifications_enabled",
    kind: "flag",
    section: "notifications",
    label: "Send alerts to Slack",
    description: "Also post each alert to Slack.",
    offNote: "Alerts stay in ALMDAM only.",
    parent: "notifications_enabled",
    minRole: "admin",
    keywords: ["slack", "webhook"],
    defaultValue: true,
  },
  {
    id: "ai_tagging_enabled",
    kind: "flag",
    section: "ai",
    group: "Tagging",
    label: "Automatic tags",
    description: "Add simple keywords to new uploads.",
    offNote: "No new tags. Existing tags stay.",
    minRole: "admin",
    keywords: ["tags", "rekognition", "imagga"],
    module: true,
    defaultValue: true,
  },
  {
    id: "smart_search_enabled",
    kind: "flag",
    section: "ai",
    group: "Search",
    label: "Smart search",
    description: "Search with a plain sentence.",
    offNote: "Search matches exact words only.",
    minRole: "admin",
    keywords: ["semantic", "embeddings", "natural language"],
    module: true,
    defaultValue: true,
  },
  {
    id: "similar_assets_enabled",
    kind: "flag",
    section: "ai",
    group: "Search",
    label: "More like this",
    description: "Similar files on each file page.",
    offNote: "That section is hidden.",
    minRole: "admin",
    keywords: ["similar", "related"],
    module: true,
    defaultValue: true,
  },
  {
    id: "ai-search",
    kind: "panel",
    section: "ai",
    group: "Connection",
    label: "AI connection",
    description: "Connection, models, and existing files.",
    minRole: "admin",
    keywords: ["gateway", "openai", "model", "backfill"],
    legacyAnchors: ["settings-ai"],
  },
  {
    id: "ai_require_zdr",
    kind: "boolean",
    section: "ai",
    group: "Connection",
    label: "Don't let AI providers keep our images",
    description: "Image analysis always uses zero data retention. This switch covers search and file text.",
    offNote: "A provider may keep search and file text for a while. Images are still never kept.",
    parent: "ai-search",
    minRole: "admin",
    keywords: ["zdr", "privacy", "phi"],
  },
  {
    id: "ai_skip_core_variants",
    kind: "boolean",
    section: "ai",
    group: "Connection",
    label: "Leave brand kit files out of AI",
    description: "Skip logos when building smart search.",
    offNote: "Brand kit files are included, which costs more.",
    parent: "ai-search",
    minRole: "admin",
    keywords: ["core", "variants"],
  },
  {
    id: "ai_vision_model",
    kind: "string",
    section: "ai",
    group: "Connection",
    label: "Image reading model",
    description: "Which model describes images.",
    parent: "ai-search",
    minRole: "admin",
    keywords: ["model", "vision", "gpt"],
  },
  {
    id: "ai_embedding_model",
    kind: "string",
    section: "ai",
    group: "Connection",
    label: "Search model",
    description: "Which model powers smart search.",
    parent: "ai-search",
    minRole: "admin",
    keywords: ["embedding", "model"],
  },
  {
    id: "photo_releases_enabled",
    kind: "flag",
    section: "compliance",
    group: "Photo releases",
    label: "Photo releases",
    description: "Signed consent for people in photos.",
    offNote: "Approving does not wait for a release. Stored releases are kept.",
    minRole: "admin",
    keywords: ["consent", "hipaa", "privacy"],
    module: true,
    defaultValue: true,
  },
  {
    id: "photo_releases_require_checklist_on_approve",
    kind: "flag",
    section: "compliance",
    group: "Photo releases",
    label: "Require privacy checklist before approving",
    description: "Checklist must be done before approval.",
    offNote: "Checklist stays visible but doesn't block. Expired or revoked releases still block.",
    parent: "photo_releases_enabled",
    minRole: "admin",
    keywords: ["checklist", "approve"],
    defaultValue: true,
  },
  {
    id: "releases-expiring",
    kind: "link",
    section: "compliance",
    group: "Photo releases",
    label: "Releases expiring soon",
    description: "Releases that end soon.",
    parent: "photo_releases_enabled",
    minRole: "admin",
    href: "/releases/expiring",
    keywords: ["expiry", "expiring"],
  },
  {
    id: "ocr_phi_enabled",
    kind: "flag",
    section: "compliance",
    group: "Private health info",
    label: "Read text and flag private health info",
    description: "Flag names and chart text in images.",
    offNote: "No new checks. The privacy tab and shield are hidden.",
    minRole: "admin",
    keywords: ["phi", "hipaa", "ocr", "privacy"],
    module: true,
    defaultValue: true,
  },
  {
    id: "asset_expiry_enabled",
    kind: "flag",
    section: "compliance",
    group: "Expiry",
    label: "Expiry dates",
    description: "A date when a file stops being usable.",
    offNote: "No new expiries. Files that already expired stay restricted.",
    minRole: "admin",
    keywords: ["expire", "restrict", "archive"],
    module: true,
    defaultValue: true,
  },
  {
    id: "asset_expiry_bypass_role",
    kind: "string",
    section: "compliance",
    group: "Asset expiry",
    label: "Who can still download and share expired assets",
    description: "Who can still use an expired file.",
    parent: "asset_expiry_enabled",
    minRole: "admin",
    keywords: ["bypass", "role", "download"],
  },
  {
    id: "rejected_auto_delete_enabled",
    kind: "flag",
    section: "compliance",
    group: "Rejected files",
    label: "Auto-delete rejected files after 30 days",
    description: "Stored copies are deleted 30 days after a file is sent back. The library record stays.",
    offNote: "Rejected files stay in storage.",
    minRole: "admin",
    keywords: ["reject", "delete", "purge", "30 days", "cleanup"],
    module: true,
    defaultValue: false,
  },
  {
    id: "ai_connector_enabled",
    kind: "flag",
    section: "integrations",
    group: "AI apps",
    label: "AI apps (Claude, ChatGPT, and others)",
    description: "Let people connect an AI app to search, add, review, and manage files. An app can never do more than the person who connected it.",
    offNote: "AI apps are paused: no app can connect or work, but connections and personal keys are kept and carry on when this is back on.",
    minRole: "admin",
    keywords: ["mcp", "claude", "chatgpt", "cursor", "connector", "oauth", "personal key", "token", "ai apps", "assistant", "pause"],
    module: true,
    defaultValue: false,
  },
  {
    id: "ai-disconnect-everyone",
    kind: "panel",
    section: "integrations",
    group: "AI apps",
    label: "Disconnect everyone",
    description: "Disconnect every connected AI app and personal key at once. Permanent: apps connect again and keys are made again.",
    parent: "ai_connector_enabled",
    minRole: "admin",
    keywords: ["mcp", "revoke", "disconnect", "all", "everyone", "personal key", "token", "kill switch"],
  },
  {
    id: "ai-connector-access",
    kind: "panel",
    section: "integrations",
    group: "AI apps",
    label: "What AI apps may do",
    description: "The most an AI app may do for each role, limits for one person, single tools turned off per role, and every connected app with its usage and tools.",
    parent: "ai_connector_enabled",
    minRole: "admin",
    keywords: ["mcp", "levels", "read", "contribute", "review", "admin", "override", "revoke", "connections", "tools", "usage", "switch", "turn off a tool"],
  },
  {
    id: "ai-connections-page",
    kind: "link",
    section: "integrations",
    group: "AI apps",
    label: "Your AI apps",
    description: "Connect an AI app (step-by-step for Cursor, Claude, ChatGPT, and others), make a personal key, see its usage, turn tools off for it, or disconnect it.",
    parent: "ai_connector_enabled",
    minRole: "admin",
    href: "/account/ai",
    keywords: ["mcp", "personal key", "token"],
  },
  {
    id: "dropbox_import_enabled",
    kind: "flag",
    section: "integrations",
    group: "Dropbox",
    label: "Dropbox import",
    description: "Pick files from Dropbox when uploading.",
    offNote: "Upload from a computer only.",
    minRole: "admin",
    keywords: ["dropbox", "chooser", "oauth"],
    module: true,
    defaultValue: true,
  },
  {
    id: "r2_originals",
    kind: "flag",
    section: "integrations",
    group: "Storage",
    label: "Originals in Cloudflare R2",
    description: "Always on since Cloudinary was retired (Nov 2026): every original, up to 100 GB, goes to Cloudflare R2. This switch no longer changes anything.",
    offNote: "Retired: R2 is the only place new files go.",
    minRole: "admin",
    keywords: ["r2", "cloudflare", "storage", "originals", "large", "100 gb", "multipart"],
    module: true,
    defaultValue: true,
    readOnly: true,
  },
  {
    id: "r2_image_engine_enabled",
    kind: "flag",
    section: "integrations",
    group: "Storage",
    label: "Make previews and sizes ourselves (image engine)",
    description: "Always on since Cloudinary was retired (Nov 2026): ALMDAM makes every preview, size, and watermark from the R2 original. This switch changes nothing.",
    offNote: "Retired: there is no other place pictures come from.",
    minRole: "admin",
    keywords: ["image engine", "cloudinary", "r2", "cloudflare", "previews", "thumbnails", "sizes", "sharp", "pdf", "media backend", "MEDIA_BACKEND"],
    module: true,
    defaultValue: false,
    readOnly: true,
  },
  {
    id: "media-backend-status",
    kind: "status",
    section: "integrations",
    group: "Storage",
    label: "Where pictures come from",
    description: "Whether ALMDAM's own image engine can make pictures right now, and why not.",
    minRole: "admin",
    keywords: ["image engine", "cloudinary", "r2", "media backend", "MEDIA_BACKEND"],
  },
  {
    id: "video-previews-status",
    kind: "status",
    section: "integrations",
    group: "Storage",
    label: "Video previews",
    description: "Videos play from R2. Whether ALMDAM's video worker is set up to make each video's 720p preview and poster, and how many are waiting.",
    minRole: "admin",
    keywords: ["video", "videos", "preview", "poster", "ffmpeg", "worker", "transcode", "github actions", "r2"],
  },
  {
    id: "media-warm",
    kind: "panel",
    section: "integrations",
    group: "Storage",
    label: "Make every size ahead of time",
    description: "The image engine makes previews, sizes, and watermarks ahead of time. Start covers what changed since the last run; Re-check every file covers all.",
    minRole: "admin",
    keywords: ["warm", "warm-up", "pre-make", "image engine", "sizes", "previews", "r2", "cache", "backfill", "re-warm", "full re-warm", "re-check"],
  },
  {
    id: "r2-status",
    kind: "status",
    section: "integrations",
    group: "Storage",
    label: "Cloudflare R2",
    description: "Whether big originals can be stored in R2, and how many older ones are still in Supabase.",
    minRole: "admin",
    keywords: ["r2", "cloudflare", "storage", "backfill", "supabase", "originals"],
  },
  {
    id: "dropbox-status",
    kind: "status",
    section: "integrations",
    group: "Connections",
    label: "Dropbox",
    description: "Dropbox is connected for uploads.",
    minRole: "admin",
    keywords: ["dropbox", "connected"],
  },
  {
    id: "slack-status",
    kind: "status",
    section: "integrations",
    group: "Connections",
    label: "Slack",
    description: "Whether Slack can receive alerts.",
    minRole: "admin",
    keywords: ["slack", "webhook", "configured"],
  },
  {
    id: "ai-gateway-status",
    kind: "status",
    section: "integrations",
    group: "Connections",
    label: "AI connection",
    description: "Whether the AI service is connected.",
    minRole: "admin",
    keywords: ["gateway", "vercel", "configured"],
  },
  {
    id: "image-links-status",
    kind: "status",
    section: "integrations",
    group: "Connections",
    label: "Image links",
    description: "Whether ALMDAM's image engine can reach Cloudflare R2 and sign picture and download links.",
    minRole: "admin",
    keywords: ["image engine", "r2", "signed", "signature", "watermark", "images", "cloudinary"],
    legacyAnchors: ["cloudinary-signing-status"],
  },
  {
    id: "asana-status",
    kind: "status",
    section: "integrations",
    group: "Connections",
    label: "Asana",
    description: "Asana is not connected yet.",
    minRole: "admin",
    keywords: ["asana", "tasks", "configured"],
  },
  {
    id: "asset_requests_enabled",
    kind: "flag",
    section: "requests",
    label: "Requests",
    description: "Staff can ask marketing for a file.",
    offNote: "The Requests pages are hidden. Existing requests are kept.",
    minRole: "admin",
    keywords: ["requests", "fulfil"],
    module: true,
    defaultValue: true,
  },
  {
    id: "public_request_links_enabled",
    kind: "flag",
    section: "requests",
    label: "Public request links",
    description: "Outsiders can request files by link.",
    offNote: "Those forms stop accepting requests. Status pages still work.",
    parent: "asset_requests_enabled",
    minRole: "admin",
    keywords: ["public", "links"],
    defaultValue: true,
  },
  {
    id: "request-links-page",
    kind: "link",
    section: "requests",
    label: "Open request links",
    description: "Create and manage request links.",
    parent: "public_request_links_enabled",
    minRole: "admin",
    href: "/requests/links",
  },
  {
    id: "access_requests_enabled",
    kind: "flag",
    section: "requests",
    label: "Request access button",
    description: "Ask to use a restricted file.",
    offNote: "The button is hidden.",
    parent: "asset_requests_enabled",
    minRole: "admin",
    keywords: ["access", "restricted"],
    defaultValue: true,
  },
  {
    id: "asana_request_tasks_enabled",
    kind: "flag",
    hidden: true,
    section: "requests",
    label: "Asana request tasks",
    description: "Not built yet.",
    offNote: "Does nothing until Asana is connected.",
    parent: "asset_requests_enabled",
    minRole: "admin",
    keywords: ["asana", "tasks", "stub"],
    defaultValue: false,
    readOnly: true,
  },
];

const SECTION_IDS = new Set<string>(SETTINGS_SECTIONS.map((section) => section.id));

export function isSettingsSectionId(value: string): value is SettingsSectionId {
  return SECTION_IDS.has(value);
}

export function sectionById(id: SettingsSectionId) {
  const section = SETTINGS_SECTIONS.find((item) => item.id === id);
  if (!section) throw new Error(`Unknown settings section ${id}`);
  return section;
}

export function settingById(id: string): SettingEntry | undefined {
  return SETTINGS.find((entry) => entry.id === id);
}

/** Flags and string settings use #setting-<id>. Panels, links, and status use their own id. */
export function settingAnchor(entry: SettingEntry): string {
  if (entry.kind === "panel" || entry.kind === "link" || entry.kind === "status") return entry.id;
  return `setting-${entry.id}`;
}

export function settingHref(id: string): string {
  const entry = settingById(id);
  if (!entry) return "/settings/general";
  return `${sectionById(entry.section).path}#${settingAnchor(entry)}`;
}

export function settingsFormId(section: SettingsSectionId): string {
  return `settings-form-${section}`;
}

/**
 * A flag, or a string/boolean that is not owned by a custom panel.
 * Panel-owned rows (AI models, ZDR) keep their own form.
 */
export function isSectionControl(entry: SettingEntry): boolean {
  if (entry.kind !== "flag" && entry.kind !== "string" && entry.kind !== "boolean") return false;
  if (!entry.parent) return true;
  const parent = settingById(entry.parent);
  return parent?.kind !== "panel";
}

/** Parents first, then each parent's children, for entries this role can see. */
export function sectionEntries(section: SettingsSectionId, role: AppRole): SettingEntry[] {
  const pool = SETTINGS.filter((entry) => entry.section === section && !entry.hidden && hasRole(role, entry.minRole));
  const ids = new Set(pool.map((entry) => entry.id));
  const roots = pool.filter((entry) => !entry.parent || !ids.has(entry.parent));
  const out: SettingEntry[] = [];
  function walk(entry: SettingEntry) {
    out.push(entry);
    for (const child of pool) {
      if (child.parent === entry.id) walk(child);
    }
  }
  for (const root of roots) walk(root);
  return out;
}

/** Old /settings#… hashes. Returns the section URL when the hash is known. */
export function legacySettingsTarget(hash: string): string | null {
  const raw = hash.replace(/^#/, "").trim();
  if (!raw) return null;
  if (raw.startsWith("setting-")) {
    const id = raw.slice("setting-".length);
    return settingById(id) ? settingHref(id) : null;
  }
  const entry = SETTINGS.find((item) => item.id === raw || item.legacyAnchors?.includes(raw));
  return entry ? settingHref(entry.id) : null;
}

export function helpIdOf(entry: { id: string; helpId?: string }): string {
  return entry.helpId ?? entry.id;
}
