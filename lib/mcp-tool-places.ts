/**
 * Where things live in ALMDAM, for AI apps. Pure: no database, cookies, or network.
 *
 * Every tool's description ends with two lines built here: who can use it (from the tool's rule,
 * so it follows access grants), and where the same thing lives in ALMDAM. The guide
 * (almdam://guide/overview) prints {@link APP_MAP}. lib/mcp-tool-places.test.ts checks that every
 * tool has a place and that every path named here is a real page.
 */

import type { AppRole } from "./auth-rules";
import { CAPABILITY_INFO } from "./access-grant-rules";
import type { AiLevel } from "./ai-levels";
import { ruleCapabilities, type ToolName, type ToolRule } from "./mcp-tool-rules";

export type AppPlace = { name: string; path: string; what: string };

/**
 * The staff tabs and pages an AI app may point a person to, in nav order. "Core" in tool names
 * (list_core_kits, get_core_download, ...) is what ALMDAM now calls Branding.
 */
export const APP_MAP: readonly AppPlace[] = [
  {
    name: "Library",
    path: "/",
    what: "The main tab: search bar, the Type row (All, Images, Videos, Docs, Branding kits), and the filter panel (Facility, Creator, Also show Restricted). Shows approved files; ALMDAM decides the order. A search also shows one card per Branding logo and, for people who can view Collections, matching collections.",
  },
  {
    name: "File page",
    path: "/assets/<id>",
    what: "One file: preview, Download and Other sizes, File details (facilities, tags, Creator, Uploaded by, expiry), AI tags, photo releases, More like this, and versions.",
  },
  {
    name: "Branding",
    path: "/branding",
    what: "Logo kits (called Core in AI tool names). Each kit's brand page picks a logo, a color, a size, and a format; /branding/assets/<id> lists every version of one logo; Brand templates (/branding/templates) make letterhead, email signatures, business cards, envelopes, and name tags.",
  },
  {
    name: "Collections",
    path: "/collections",
    what: "Curated groups of approved files, mostly for sharing outside ALMDAM through share links (/s/<token>) and gallery links (/c/<token>). Needs View Collections; editing a collection (/collections/<id>/edit) is for Admins.",
  },
  {
    name: "Upload",
    path: "/upload",
    what: "Add files from the computer or Dropbox. Needs Upload files. The uploader picks the Creator (who made it) and may add tags; every upload waits as Pending.",
  },
  {
    name: "Review",
    path: "/review",
    what: "The queue of Pending and sent-back files: privacy checklist, photo releases, PHI flags (/review?tab=phi), approve, restrict, or reject. Needs the Review queue; approving also needs Approve uploads.",
  },
  {
    name: "Requests",
    path: "/requests",
    what: "Everyone's requests for files or for access, worked by people with See Requests; request links are at /requests/links. Anyone can ask (/requests/new) and follow their own (/requests/mine).",
  },
  {
    name: "Releases",
    path: "/releases",
    what: "Signed photo releases (Approvers and Admins). Names and signed forms stay inside ALMDAM.",
  },
  {
    name: "Admin",
    path: "/admin",
    what: "Admins only: Access (/admin/access, give or take away single capabilities per person), Facility details, Outside upload links (/admin/links), Import branding logos, Embed links (/embeds), Analytics (/analytics), Activity (/activity), and Settings (/settings/general).",
  },
  {
    name: "Account",
    path: "/account",
    what: "The person's own role, notifications, and password; AI apps and personal keys are at /account/ai.",
  },
  {
    name: "Help",
    path: "/help",
    what: "The in-app guide to every feature, including how to connect an AI app.",
  },
];

/** Plain words for the data an AI app reads about files, so tool descriptions use one vocabulary. */
export const APP_TERMS: readonly { term: string; means: string }[] = [
  {
    term: "Tags",
    means: "Descriptive tags people add. Contributors tag only while uploading their own files; changing tags later needs Edit tags (Approvers and Admins by default).",
  },
  { term: "AI tags", means: "Words ALMDAM's image reading found in the picture. Everyone who can open the file sees them." },
  {
    term: "AI description",
    means: "A short text the image reading wrote about a picture. Only people with See AI descriptions get it (Admins by default); it is still used by search and More like this for everyone.",
  },
  {
    term: "Creator",
    means: "Who made the file (one or more people, app users or typed names). Required at upload, defaults to the uploader; after upload only Admins change it.",
  },
  {
    term: "Access grants",
    means: "An admin can give one person a single capability, or take one away, without changing their role (Admin → Access). Roles are defaults, not a ladder: check almdam://me for what this person can do.",
  },
];

const LEVEL_WORD: Record<AiLevel, string> = { read: "Read", contribute: "Contribute", review: "Review", admin: "Admin" };

const ROLES_FROM: Record<AppRole, string> = {
  guest: "everyone",
  viewer: "Viewers, Contributors, Approvers, and Admins",
  contributor: "Contributors, Approvers, and Admins",
  approver: "Approvers and Admins",
  admin: "Admins",
};

const RANK: Record<AppRole, number> = { guest: 0, viewer: 1, contributor: 2, approver: 3, admin: 4 };

/** "Who can use it" from the tool's rule: its role, or the capabilities an access grant can change. */
export function toolWhoLine(rule: Pick<ToolRule, "level" | "minRole" | "capability">): string {
  const level = LEVEL_WORD[rule.level];
  const capabilities = ruleCapabilities(rule);
  if (capabilities.length === 0) return `Who can use it: ${ROLES_FROM[rule.minRole]} whose AI app has ${level} access.`;
  const labels = capabilities.map((capability) => `"${CAPABILITY_INFO[capability].label}"`).join(" and ");
  const defaultRole = capabilities
    .map((capability) => CAPABILITY_INFO[capability].defaultMinRole)
    .reduce((top, role) => (RANK[role] > RANK[top] ? role : top));
  // The Review queue and Approve uploads are Approver-and-Admin only: an admin can take them away, never give them.
  const roleOnly = capabilities.some((capability) => CAPABILITY_INFO[capability].defaultRolesOnly);
  const change = roleOnly
    ? "an admin can take it from one person in Admin → Access, but not give it to anyone else"
    : "an admin can give it to or take it from one person in Admin → Access";
  // A collection tool also works for people an admin added to a collection (lib/collection-access-rules.ts).
  const added = capabilities.includes("collections") ? ", or who were added to a collection" : "";
  return `Who can use it: people who have ${labels} in ALMDAM (${ROLES_FROM[defaultRole]} by default; ${change})${added}, whose AI app has ${level} access.`;
}

/** Where the same thing lives in ALMDAM, for each tool. Paths are checked against the app's pages. */
export const TOOL_PLACES: Record<ToolName, string> = {
  // Read
  search_library: "the Library tab (/): search bar, Type row, and filter panel.",
  get_asset: "the file page (/assets/<id>), File details.",
  view_asset: "the preview at the top of the file page (/assets/<id>).",
  get_download_link: "Download and Other sizes on the file page (/assets/<id>).",
  find_similar: "More like this on the file page (/assets/<id>).",
  list_collections: "the Collections tab (/collections).",
  get_collection: "one collection (/collections/<id>).",
  list_core_kits: "the Branding tab (/branding).",
  get_core_kit: "a kit's brand page under Branding (/branding/<id> opens it).",
  get_core_download: "the download tray on a kit's brand page under Branding (/branding/<id>).",
  list_releases: "the Releases tab (/releases).",
  get_release: "one release (/releases/<id>).",
  list_requests: "My requests (/requests/mine).",
  list_notifications: "the bell and /notifications.",
  get_activity: "Admin → Activity (/activity).",
  // Contribute
  check_duplicates: "the duplicate check on the Upload page (/upload).",
  start_upload: "the Upload page (/upload).",
  add_version: "Upload new version on the file page (/assets/<id>).",
  get_upload_status: "the upload progress list (the column at the right edge while files upload).",
  finish_upload: "the Upload page (/upload).",
  cancel_upload: "the upload progress list (the column at the right edge while files upload).",
  import_from_dropbox: "Dropbox on the Upload page (/upload).",
  get_import_status: "the Dropbox copies list on the Upload page (/upload).",
  update_asset_details: "Edit labels on the file page (/assets/<id>).",
  add_tags: "the Library's bulk bar (select files on /, then Add tags).",
  remove_tags: "the Library's bulk bar (select files on /, then Remove tags).",
  suggest_ai_tags: "the AI tags on the file page (/assets/<id>).",
  create_request: "Request an asset (/requests/new), or Request access on a restricted file's page.",
  fulfill_request: "Fulfil on a request (/requests/<id>).",
  list_my_collections: "the Collections tab (/collections).",
  add_to_collection: "Add to collection in the Library's bulk bar or on the file page.",
  // Review
  list_review_queue: "the Review tab (/review; PHI flags at /review?tab=phi).",
  get_review_item: "a file in Review (/review), and its file page (/assets/<id>).",
  approve_assets: "Approve in Review (/review).",
  restrict_assets: "Restrict in Review (/review) or on the file page (/assets/<id>).",
  reject_assets: "Reject in Review (/review).",
  lift_restriction: "Lift restriction on the file page (/assets/<id>).",
  keep_rejected_file: "Keep (and Undo keep) on a rejected file in Review (/review) or its file page (/assets/<id>).",
  set_privacy_check: "the privacy checklist in Review (/review).",
  clear_phi_flag: "PHI flags in Review (/review?tab=phi).",
  set_expiry: "Expiry on the file page (/assets/<id>), or Set expiry in the Library's bulk bar.",
  list_upload_links: "Admin → Outside upload links (/admin/links).",
  create_upload_link: "New link in Admin → Outside upload links (/admin/links/new).",
  update_upload_link: "one link in Admin → Outside upload links (/admin/links/<id>).",
  list_request_links: "Request links (/requests/links).",
  create_request_link: "Request links (/requests/links).",
  close_request_link: "Revoke in Request links (/requests/links).",
  link_release: "Link a photo release on the file page (/assets/<id>) or in Review (/review).",
  unlink_release: "Unlink on the file page (/assets/<id>).",
  list_share_links: "share and gallery links on a collection (/collections/<id>).",
  create_share_link: "Share on a collection (/collections/<id>).",
  update_share_link: "share and gallery links on a collection (/collections/<id>).",
  revoke_share_link: "Revoke on a collection (/collections/<id>) or a request (/requests/<id>).",
  // Admin
  list_users: "Settings → Users (/settings/users).",
  get_user: "Settings → Users (/settings/users), and the person's Access page (/admin/access/<id>).",
  invite_user: "Pre-approve email in Settings → Users (/settings/users).",
  cancel_invite: "Settings → Users (/settings/users).",
  change_user_role: "Settings → Users (/settings/users).",
  deactivate_user: "the Active switch in Settings → Users (/settings/users).",
  reactivate_user: "the Active switch in Settings → Users (/settings/users).",
  set_person_ai_limit: "Settings → Integrations → AI apps (/settings/integrations).",
  add_sign_in_domain: "Allowed domains in Settings → Users (/settings/users).",
  remove_sign_in_domain: "Allowed domains in Settings → Users (/settings/users).",
  list_role_limits: "Settings → Users (/settings/users) and Settings → Integrations → AI apps (/settings/integrations).",
  set_ai_role_limit: "Settings → Integrations → AI apps (/settings/integrations).",
  list_settings: "the Settings pages (/settings/general and the sections beside it).",
  get_setting: "the Settings pages (/settings/general and the sections beside it).",
  update_setting: "the Settings pages (/settings/general and the sections beside it).",
  create_collection: "New collection (/collections/new).",
  update_collection: "Edit on a collection (/collections/<id>/edit).",
  add_files_to_collection: "Add to collection in the Library's bulk bar.",
  remove_files_from_collection: "Edit on a collection (/collections/<id>/edit).",
  reorder_collection: "Edit on a collection (/collections/<id>/edit).",
  change_collection_owner: "Edit on a collection (/collections/<id>/edit).",
  archive_collection: "the bottom of a collection's Edit page (/collections/<id>/edit).",
  delete_collection: "the bottom of a collection's Edit page (/collections/<id>/edit).",
  create_core_kit: "the Branding box on a file's page (/assets/<id>) or in Review (/review): Kit name makes a new kit.",
  update_core_kit: "Kit settings on the kit's brand page under Branding (/branding/<id>).",
  add_core_kit_file: "Or attach to kit in the Branding box on a file's page (/assets/<id>) or in Review (/review).",
  remove_core_kit_file: "Kit settings on the kit's brand page under Branding (/branding/<id>).",
  delete_core_kit: "Kit settings on the kit's brand page under Branding (/branding/<id>).",
  import_core_kits: "Admin → Import branding logos (/admin/branding-import).",
  get_core_import_status: "Admin → Import branding logos (/admin/branding-import).",
  archive_assets: "Archive in the Library's bulk bar (/).",
  delete_assets: "no page: only this tool and the rejected-file cleanup delete stored copies.",
  undo_bulk_change: "Undo on the bulk toast in the Library (/).",
  get_analytics: "Admin → Analytics (/analytics).",
  export_analytics: "Export on Admin → Analytics (/analytics).",
  get_ai_usage: "Settings → Integrations → AI apps (/settings/integrations) and one connection (/settings/integrations/ai/<id>).",
  list_ai_tool_switches: "Tools AI apps may use, in Settings → Integrations → AI apps (/settings/integrations).",
  set_ai_tool_switch: "Settings → Integrations → AI apps (/settings/integrations), or one connection (/settings/integrations/ai/<id>).",
  list_download_sizes: "Download sizes in Settings → Library (/settings/library).",
  create_download_size: "Add size in Settings → Library (/settings/library).",
  update_download_size: "Download sizes in Settings → Library (/settings/library).",
  move_download_size: "the arrows in Settings → Library (/settings/library).",
  get_maintenance_status: "Settings → Integrations (/settings/integrations).",
  copy_older_originals: "Copy older originals in Settings → Integrations → Cloudflare R2 (/settings/integrations).",
  warm_engine_sizes: "Settings → Integrations → Make every size ahead of time (/settings/integrations).",
  retry_dropbox_copy: "Retry on the Upload page's Dropbox copies list (/upload).",
};

/** The tool's description as AI apps see it: what it does, then who can use it, then where it lives. */
export function describeTool(name: string, description: string, rule: Pick<ToolRule, "level" | "minRole" | "capability">): string {
  const place = (TOOL_PLACES as Record<string, string | undefined>)[name];
  return [description, toolWhoLine(rule), ...(place ? [`Where in ALMDAM: ${place}`] : [])].join("\n");
}

/** The app map and terms as markdown, for almdam://guide/overview. */
export function appMapMarkdown(): string {
  const places = APP_MAP.map((place) => `- **${place.name}** (${place.path}): ${place.what}`).join("\n");
  const terms = APP_TERMS.map((row) => `- **${row.term}**: ${row.means}`).join("\n");
  return `## Where things live\n\n${places}\n\n## Words ALMDAM uses\n\n${terms}`;
}
