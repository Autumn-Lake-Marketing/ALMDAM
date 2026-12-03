/**
 * The "understand the site" pages an AI app can read: almdam://guide/<topic>. Built from
 * lib/help-content.ts, so the in-app Help and the AI guide never drift apart. Pure.
 */

import { AI_SETUP_GUIDES, ALMDAM_MCP_URL, HELP_ARTICLES, HELP_SECTIONS, type AiSetupGuide, type HelpArticle, type HelpSectionId } from "./help-content";
import { AI_LEVELS, AI_LEVELS_AVAILABLE, AI_LEVEL_DESCRIPTION, AI_LEVEL_LABEL, AI_LEVEL_MIN_ROLE, type AiLevel } from "./ai-levels";
import { AI_LEVEL_PLAIN } from "./ai-apps-page-rules";
import { AI_RATE_LIMITS } from "./ai-rate-rules";
import { DOWNLOAD_TICKET_TTL_S } from "./ai-download-ticket";
import { CONFIRM_RULES, CONFIRM_TTL_MS } from "./ai-confirm-rules";
import { CLOUDINARY_MAX_BYTES, CLOUDINARY_VIDEO_MAX_BYTES } from "./large-upload";
import { AI_PART_URL_BATCH, AI_UPLOAD_TTL_MS, CONFIRM_ABOVE } from "./mcp-contribute-rules";
import { MAX_ORIGINAL_BYTES, formatBytesShort } from "./originals-config";
import { REJECTED_PURGE_AFTER_DAYS } from "./rejected-purge";
import { appMapMarkdown } from "./mcp-tool-places";
import { VISION_MAX_BYTES, VISION_MAX_EDGE } from "./mcp-vision-rules";

export const GUIDE_URI_PREFIX = "almdam://guide/";

const AI_LEVEL_SHORT: Record<AiLevel, string> = { read: "Read", contribute: "Contribute", review: "Review", admin: "Admin" };

export type GuideTopic = { id: string; title: string; description: string };

export const GUIDE_TOPICS: readonly GuideTopic[] = [
  {
    id: "overview",
    title: "ALMDAM overview",
    description: "What ALMDAM is, where things live (Library, Branding, Collections, Review, Requests, Admin), how files move from upload to approved, roles and access grants, and the rules an AI app must follow.",
  },
  {
    id: "ai-uploads",
    title: "How AI apps add files",
    description: "Uploading (start_upload, PUT, finish_upload), new versions, Dropbox import, duplicates, confirmations, tags, requests, and collections.",
  },
  {
    id: "ai-review",
    title: "How AI apps review",
    description: "The review queue, approve / restrict / reject / lift, privacy and PHI checks, expiry, photo releases, links, the confirm step, and what is never allowed.",
  },
  {
    id: "ai-admin",
    title: "How AI apps do admin work",
    description: "People, invites, roles, AI limits, settings, collections, Branding kits, deleting files, analytics, the confirm step on every change, and what is never allowed.",
  },
  {
    id: "ai-setup",
    title: "Setting up AI apps",
    description: "How a person connects Cursor, Claude, ChatGPT, or another app (Grok Bot and scripts with a personal key) to ALMDAM, which levels to tick, and how to disconnect. The same steps as Help and Account → AI apps.",
  },
  ...HELP_SECTIONS.map((section) => ({
    id: section.id,
    title: `Guide: ${section.label}`,
    description: `Help articles for ${section.label} in ALMDAM.`,
  })),
];

export function guideUri(id: string): string {
  return `${GUIDE_URI_PREFIX}${id}`;
}

function articleMarkdown(article: HelpArticle): string {
  const lines = [`## ${article.title}`, "", article.what, "", `**When:** ${article.when}`];
  if (article.off) lines.push("", `**If it is turned off:** ${article.off}`);
  lines.push("", `**Example:** ${article.example}`);
  return lines.join("\n");
}

/** "a", "a and b", "a, b, and c". */
function listWords(items: readonly string[]): string {
  if (items.length <= 2) return items.join(" and ");
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

function overviewMarkdown(): string {
  const levels = AI_LEVELS.map(
    (level) =>
      `- **${AI_LEVEL_LABEL[level]}** (people see it as “${AI_LEVEL_PLAIN[level].name}”; needs ${AI_LEVEL_MIN_ROLE[level]} or higher): ${AI_LEVEL_DESCRIPTION[level]}`,
  ).join("\n");
  const limits = Object.values(AI_RATE_LIMITS)
    .map((row) => `- ${row.label}`)
    .join("\n");
  return `# ALMDAM

ALMDAM is Autumn Lake Healthcare's digital asset library: photos, videos, logos, and documents for
marketing and the facilities. Staff sign in with their work email.

## How a file moves through ALMDAM

1. Someone uploads a file (or brings it in from Dropbox, or an outside upload link). It is **Pending**.
2. An approver reviews it. Files with identifiable people need a signed **photo release** linked
   to them, and a privacy check for private health information (PHI) before they can be approved.
3. **Approved** files show in the Library and can be downloaded and shared.
4. A file can be **Restricted** (no downloads or new shares) by an approver, because its photo
   release expired or was withdrawn, or because it passed its expiry date. **Archived** files are
   out of the library. **Rejected** files were sent back.

## Roles and access grants

Guest, Viewer, Contributor, Approver, Admin. A role sets what a person can do by default, and each
role has the defaults of the ones before it. Roles are not a ladder, though: an admin can give one
person a single capability (Upload files, View Collections, See Requests, Edit tags, See AI
descriptions), or take one away, without changing their role (Admin → Access). So a Viewer may
view Collections, or an Approver may not upload. The Review queue and Approve uploads are for
Approvers and Admins only (they can be taken away, never given): an Approver can instead ask one
person to review one file, and that person can open, approve, send back, or comment on only that
file while the request is open. Read almdam://me for what the person you act for can do right now;
every tool checks it again.
Guests only see watermarked previews, cannot download, and cannot connect AI apps.

## Preview links

\`preview_url\` in answers is a link through ALMDAM that works for 5 minutes. Each time it is opened
ALMDAM checks again that AI apps are on, that this connection is live, and that the person you act
for would see the picture without a watermark; then it sends the same small JPEG as view_asset (at
most 768 pixels, never the original). Files the person only sees with a watermark (restricted,
expired, or not approved yet, below Approver) have no preview_url. Previews follow the "Show me
this image" tool: when an admin turns it off, there are no preview links. Each opened preview counts
toward the 500 pictures and download links a day. Ask again for a fresh link rather than keeping one.

## When ALMDAM is paused

When an admin turns AI apps off, every call answers 503 with Retry-After: AI apps are paused, your
connection is kept, and nothing needs to connect again. When a person's role is not allowed an AI
app right now, calls answer 403 without asking to sign in again. Only a disconnected, expired, or
deactivated connection answers 401 and needs a new connection.

${appMapMarkdown()}

## AI app levels

An AI app always acts as one person and can never do more than that person can do in ALMDAM
(their role and access grants), the levels they ticked when they connected, or the limit an admin
set.

${levels}

Every level has tools today (${listWords(AI_LEVELS_AVAILABLE.map((level) => AI_LEVEL_SHORT[level]))}). With Contribute, read
almdam://guide/ai-uploads before adding files. With Review, read almdam://guide/ai-review before
deciding on files or changing links. With Admin, read almdam://guide/ai-admin before changing
people, settings, collections, or Branding kits, or deleting files.

## Rules for AI apps

- **view_asset** shows you one file's picture as a small JPEG (at most ${VISION_MAX_EDGE} pixels on the
  longest side and ${VISION_MAX_BYTES / 1024} KB), never the original and never a link to it. You get it only when the
  person would see that picture without a watermark in ALMDAM, and never for a file with an open
  privacy flag. The picture goes to your AI app and its model.
- Download links work for ${DOWNLOAD_TICKET_TTL_S / 60} minutes, check access again when opened,
  and are tied to the person who connected. Do not post them anywhere public.
- Restricted, archived, and expired files cannot be downloaded (except by the role an admin chose
  for expired files). Pending and rejected files are for people with the Review queue (Approvers
  and Admins), and for someone asked to review that one file while the request is open.
- Never guess what is in a photo release. Names of people in releases and signed forms are never
  sent to an AI app.
- A PHI flag means a person must check the file. Do not describe or repeat private health
  information you see in a file.
- Every call is recorded in ALMDAM's Activity log with an AI badge.
- Single tools can be turned off for a role or for one connection. almdam://me lists the ones
  that are off; a call to one is refused with the reason. Never try to get around it.

## Limits

${limits}

## More

Read almdam://guide/<topic> for: ${HELP_SECTIONS.map((section) => section.id).join(", ")}.
Read almdam://me for who you are acting as and what you may do.
`;
}

function uploadsMarkdown(): string {
  const hours = AI_UPLOAD_TTL_MS / (60 * 60 * 1000);
  const minutes = CONFIRM_TTL_MS / 60_000;
  return `# How AI apps add files

These tools need the **Contribute** level and the ALMDAM role Contributor or higher. Everything
you add is recorded in Activity as done by your AI app for the person who connected it.

## Never send file bytes through a tool call

ALMDAM gives you private upload URLs. You send the bytes there with plain HTTP PUT requests
(for example \`curl -X PUT --upload-file photo.jpg "<url>"\`). Do not post these URLs anywhere.

## Upload one new file

1. Work out the file's exact size in bytes and its SHA-256 (\`sha256sum photo.jpg\`).
2. Call **start_upload** with filename, size_bytes, content_sha256, and optional facilities,
   tags, expires_on, and uploaded_by_name.
3. ALMDAM checks for duplicates first (same content, then same filename, any status, rejected
   files included). On a match nothing starts: you get \`status: "needs_choice"\` and the match.
   Ask the person, then call start_upload again with the same details plus **on_duplicate**:
   - \`upload_anyway\`: add it as a separate new file.
   - \`add_version\`: make it the new version of the existing file.
   - \`skip\`: do nothing.
4. Send the bytes, the same way the Upload page does:
   - Photos and documents up to ${formatBytesShort(CLOUDINARY_MAX_BYTES)}, and videos up to ${formatBytesShort(CLOUDINARY_VIDEO_MAX_BYTES)}:
     **one PUT** of the whole file to \`put_url\`.
   - Anything bigger (up to ${formatBytesShort(MAX_ORIGINAL_BYTES)}): **parts**. Cut the file into \`part_size\`-byte
     pieces (the last one is shorter). Part N starts at byte (N-1) × part_size. PUT each piece to
     its URL in \`part_urls\`. You get up to ${AI_PART_URL_BATCH} part URLs at a time; call **get_upload_status**
     (with from_part) for more, or for fresh URLs after an hour. It also lists missing parts, so a
     dropped connection only resends what is missing.
   - No preview copy is needed: ALMDAM makes every preview and size from the original (images and
     PDFs up to 150 MB). Other files show a file card with their type and download as Original.
5. Call **finish_upload** with the upload_id. ALMDAM checks the size and SHA-256 and adds the file.
   If parts are missing, nothing is added and you get the missing parts with fresh URLs.
6. The new file is **Pending** until an approver reviews it. Photo releases and privacy (PHI)
   checks happen in Review. You cannot approve files.

Unfinished uploads are removed after ${hours} hours. **cancel_upload** removes one sooner.

## New version of an existing file

Call **add_version** with the file id and the new file's details, send the bytes the same way,
then **finish_upload**. The new file replaces the one shown in the library and the old one stays
in Versions. An Approved or Restricted file goes back to Pending for review.

## From Dropbox

**import_from_dropbox** copies files server to server. Give each file as a shared file link
(https://www.dropbox.com/scl/fi/...) or, when ALMDAM's server Dropbox connection is set up, a
Dropbox path. Small files are added at once; big ones copy in the background (follow them with
**get_import_status**). Duplicates come back as needs_choice, as above.

## Tags and details

- **suggest_ai_tags** lists tag ideas from what ALMDAM already read in the file. It changes nothing.
- **add_tags** / **remove_tags** work on up to 50 files, for Approvers and Admins. Contributors add
  tags only while uploading their own files (start_upload, import_from_dropbox), not afterwards.
- **update_asset_details** (Approvers and Admins) replaces a file's facilities or full tag list.

## Confirmations

Bigger changes ask first. The first call returns \`status: "needs_confirmation"\`, a preview, and a
\`confirm_token\`. Show the preview to the person. If they agree, call the same tool again with
exactly the same arguments plus confirm_token. A code works once, for ${minutes} minutes. This applies to:

- add_tags on more than ${CONFIRM_ABOVE.add_tags} files, remove_tags on more than ${CONFIRM_ABOVE.remove_tags} file,
- add_to_collection with more than ${CONFIRM_ABOVE.add_to_collection} files, or into a collection that has live share links,
- fulfill_request (always: it creates a share link and tells the requester).

## Requests and collections

- **create_request** asks the marketing team for a file, or for access to a restricted file.
- **fulfill_request** (Approvers and Admins) delivers approved files for an open file request
  behind a new share link.
- **list_my_collections** and **add_to_collection** work only on collections the person made.
`;
}

function reviewMarkdown(): string {
  const minutes = CONFIRM_TTL_MS / 60_000;
  return `# How AI apps review

These tools need the **Review** level and the ALMDAM role Approver or higher: the same people who
can review in ALMDAM. Every check the Review page and the file page make applies here too. An AI
app can never do more than the person who connected it, and every call shows in Activity with an
AI badge.

## Work the queue

1. **list_review_queue** shows what is waiting, grouped by upload (or by person with
   group_by: "person"), newest first, with the same counts and flags as the Review page. Each file
   says whether it is ready to approve and, if not, why. tab: "phi" lists open PHI flags.
2. **get_review_item** shows everything about one file: who sent it, the privacy checklist and its
   history, possible PHI flags, linked photo releases (counts and dates, never names or forms),
   other files with the same content or name, the reject reason and deletion countdown, what
   changed in the newest version, and past decisions.
3. Decide:
   - **approve_assets**: Pending or sent-back files become Approved and show in the Library.
   - **restrict_assets**: keeps files out of downloads and new share links.
   - **reject_assets**: sends files back to the uploader with a **reason** they will see (required).
   - **lift_restriction**: Restricted files become Approved again.
   A sent-back file can be approved or restricted straight from the queue, or rejected again with a
   new reason. To resubmit a file with changes, upload a new version (add_version, Contribute): it
   goes back to Pending and stops the deletion countdown. Decisions have no Undo in ALMDAM; make the
   opposite decision instead.

## What blocks Approve

The server checks each file, in this order, and a file that fails keeps its status:

- An expired file needs an admin (approving or lifting it clears the expiry).
- A linked photo release that expired or was withdrawn: detach it first (it stays Restricted).
- The privacy checklist, while it is required: answer "Contains identifiable people". If yes, link
  an active release with its signed form (**link_release**), and tick "Release on file and linked",
  "No PHI visible", and "Scope of use matches intended use" with intended uses the releases cover
  (**set_privacy_check**).
- An open PHI flag: a person must look at the flagged areas in ALMDAM. Then approve with
  phi_checked: true (it asks to confirm), or **clear_phi_flag** if there is nothing private.

## Rejected files

While rejected-file cleanup is on, a rejected file's stored copies are deleted ${REJECTED_PURGE_AFTER_DAYS} days after it was
rejected. **keep_rejected_file** keeps them (keep: true) or undoes that (keep: false). A file whose
copies are gone cannot be approved or restricted; ask for it to be uploaded again.

## Expiry, links, and releases

- **set_expiry** sets or clears when files expire and whether they are restricted or archived then.
- **list_upload_links**, **create_upload_link**, **update_upload_link** (pause with paused: true).
- **list_request_links**, **create_request_link**, **close_request_link**. Request links cannot be
  edited, the same as in ALMDAM.
- **list_share_links**, **create_share_link** (share links /s or gallery links /c),
  **update_share_link** (who can open it, passwords), **revoke_share_link**. Expiry, delivery, and
  downloads are set when a link is made; to change them, revoke it and make a new one.
- **link_release** and **unlink_release** attach and detach photo releases.
- **fulfill_request** also handles access requests: a private link to the one restricted file, or
  lifting its restriction.

## The confirm step

Some calls change nothing at first. They return \`status: "needs_confirmation"\`, a preview,
\`why_confirm\`, and a \`confirm_token\`. Show the preview to the person. Only if they agree, call
the same tool again with exactly the same arguments plus confirm_token. A code works once, for
${minutes} minutes, and only for that call. This happens for:

- every reject, revoke, request-link close, photo-release detach, and PHI flag clear,
- creating any upload, request, or share link,
- restrict or lift on more than ${CONFIRM_RULES.restrict_assets.above} file, approve on more than ${CONFIRM_RULES.approve_assets.above} files, expiry on more than ${CONFIRM_RULES.set_expiry.above} files,
- approving with phi_checked when a file has a PHI flag,
- every privacy checklist answer except Yes to "Contains identifiable people" (a tick says a person
  checked the file; unticking or No removes a requirement),
- removing an expiry, moving it earlier, a date today or earlier, or switching to archive,
- widening a link: reopening it, removing a password or sign-in, more people or roles, a later or
  no expiry, downloads, full files instead of watermarked, auto-approve, or higher upload limits,
- stopping keeping a rejected file.

## Never allowed

- Answering the privacy checklist, setting phi_checked, or clearing a PHI flag on your own
  judgment. Only record what the person tells you they checked in ALMDAM.
- Guessing which photo release covers someone. Names in releases and signed forms are never sent
  to AI apps; ask the person which release to link.
- Sharing a file whose photo release expired or was withdrawn. No tool can.
- Posting share, upload, or request link addresses, or link passwords, anywhere public.
- Repeating private health information you see in a file.
- Anything only an admin does: settings, people and roles, and deleting files need the Admin level
  and the Admin role (almdam://guide/ai-admin).
`;
}

function adminMarkdown(): string {
  const minutes = CONFIRM_TTL_MS / 60_000;
  return `# How AI apps do admin work

These tools need the **Admin** level and the ALMDAM role Admin: exactly the people who can do this
in ALMDAM (Settings, Admin → Access and the other Admin tiles, Collections → Edit, Import
branding logos, and Analytics). The person must tick
Admin when they connect the app (connections made before Admin existed must connect again). An
AI app can never do more than the person who connected it, every call is checked again, and every
call shows in Activity with an AI badge.

## Every change asks first

Every admin tool that changes anything returns \`status: "needs_confirmation"\` first, even for one
person, one setting, or one file. Nothing changes on that first call. The preview says exactly what
will change, who it affects, and whether it can be undone. Show it to the person. Only if they
agree, call the same tool again with exactly the same arguments plus \`confirm_token\`. A code works
once, for ${minutes} minutes, and only for that call. Never confirm on your own.

## People and sign-in

- **list_users** and **get_user**: everyone with an account (role, active, last sign-in, AI limit),
  pre-approved emails, and allowed sign-in domains.
- **invite_user** and **cancel_invite**: pre-approve an email with a role (only for someone without
  an account; Guest only while the Guest role is on).
- **change_user_role**, **deactivate_user**, **reactivate_user**: the same rules as Settings, Users.
  The last active admin can never be demoted or deactivated. Deactivating stops every AI app that
  person connected.
- **set_person_ai_limit**: the most one person's AI apps may do, or "role" to follow their role.
  Never more than their role can do.
- **add_sign_in_domain** and **remove_sign_in_domain**: who can sign in as a Viewer by email domain.

## Roles and AI limits

- **list_role_limits**: what each role can do, the most an AI app may do for each role, and who can
  still use expired files.
- **set_ai_role_limit**: the most an AI app may do for one role, from the same choices Settings
  offers. Never for your own role (that would change this connection).

## Settings and feature switches

- **list_settings**: every setting grouped like Settings, with plain labels, current values, and
  defaults. Secrets (webhooks, API keys, tokens) are never shown: only whether each one is set.
- **get_setting**: one setting, what it does, and who changed it last.
- **update_setting**: a switch (true or false), who can still use expired files, or an AI model or
  zero-data-retention setting. A switch under another switch cannot change while its parent is off.
  Secrets and keys cannot be set by an AI app.
- Turning **ai_connector_enabled** off stops every AI app at once, including this one, and only an
  admin in ALMDAM can turn it back on. The preview says so; make sure the person means it.

## Collections (any collection)

- **create_collection**, **update_collection** (name, description, cover, featured).
- **add_files_to_collection** (Undo works for 15 minutes), **remove_files_from_collection**,
  **reorder_collection**, **change_collection_owner**.
- **archive_collection** hides a collection and turns off its live share and gallery links;
  archived: false brings it back (turned-off links stay off).
- **delete_collection** removes it for good; its links stop working and the files stay.
- A collection that holds the files sent for a request is managed from the request, not here.

## Branding kits (called Core in tool names)

- **create_core_kit**, **update_core_kit** (name, section, description, files, cover, colors),
  **add_core_kit_file**, **remove_core_kit_file**, **delete_core_kit** (the files stay).
  Files added to a kit must be approved, unexpired, and have no ended photo release.
- **import_core_kits** copies logos from a Dropbox folder into kits in the background and returns a
  job id. Follow it with **get_core_import_status**; checking also restarts a stalled import. Do not
  wait in one call. Files already imported are skipped, so running the import again picks up new or
  changed files. Branding logos in other colors and sizes are made fresh at download, so there is
  nothing else to regenerate.

## Files

- **archive_assets** takes files out of the library, downloads, and share links. It returns an
  undo id; **undo_bulk_change** reverses it within 15 minutes (it also undoes bulk tag and
  collection changes).
- **delete_assets** deletes every stored copy of a file for good: the originals in Cloudflare R2
  (with every preview and size ALMDAM made from them) or Supabase Storage, for every version. The library record,
  its history, and its content fingerprint stay (so the same file uploaded again is flagged as a
  duplicate). It cannot be undone. A rejected file an approver chose to keep, Branding kit files, and
  files already deleted are left alone. A file that is not rejected is archived first.

## Analytics and Activity

- **get_analytics**: the Analytics page's numbers for the last 30 or 90 days or all time.
- **export_analytics**: a CSV of one report as a 10-minute download link. Never paste the rows into
  the chat; give the person the link.
- **get_activity** (Read): the Activity log, with ai_only and connection_id to see what AI apps did.
- **almdam://settings/summary**: switches, AI limits, and which secrets are set, at a glance.

## AI apps: usage and tool switches

- **get_ai_usage**: how much each AI connection is used (calls today, 7 and 30 days, reads and
  changes, refusals, errors, top tools, last call, limits right now). With connection_id, also its
  latest calls. Tool arguments are never shown.
- **list_ai_tool_switches**: which tools are turned off for a role or a connection, and every tool
  by level with its plain name.
- **set_ai_tool_switch**: turns tools off or back on for everyone with a role, or for one
  connection. Turning a tool on never gives an AI app more than its level and the person's role
  allow. Your switch on someone else's connection is locked, so its owner cannot undo it. You can
  never turn a tool back on for this connection, another connection of the person you act for, or
  their role.

## Download sizes

- **list_download_sizes**: the shared sizes in menu order, and whether each is on.
- **create_download_size**, **update_download_size** (fields, or active: false to turn it off;
  sizes are never deleted), **move_download_size** (up or down). The same as Settings, Library.

## Maintenance

- **get_maintenance_status**: whether R2 is set up, how many older originals are still in
  Supabase Storage, the last copy batch, and Dropbox copies that failed or stalled.
- **copy_older_originals**: one background batch of the Supabase Storage → R2 copy. Nothing is
  deleted; run it again until none are left.
- **warm_engine_sizes**: makes every preview, download size, watermarked and restricted copy,
  share-link and embed picture, PDF page, and Branding size of every live file ahead of time with
  the image engine and keeps it in R2, so nobody waits for a first view. It runs in the background
  (action start; lanes default 2). Start lists only files and Branding kits that changed since
  the last finished run (everything when no run has finished for the current engine version);
  full: true lists everything on purpose. Call it again with action status (or continue, which also
  restarts stopped lanes and warms a little itself) to see files done of total and sizes written,
  already there, and failed. Sizes already in R2 are skipped, so running it again is safe. It
  changes no file and asks for no confirmation.
- **retry_dropbox_copy**: restarts someone's failed or stalled Dropbox copy with ALMDAM's server
  Dropbox connection.

## Never allowed

- Changing the role, sign-in, or AI limit of the person who connected you, or the AI limit of
  their role.
- Turning a tool back on for this connection, another connection of the person you act for, or
  their role.
- Demoting or deactivating the last active admin.
- Reading or setting secrets, keys, tokens, or webhooks.
- Raising an AI limit above what a role can do.
- Deleting a kept rejected file, a Branding kit file, or a request's delivery collection.
- Confirming a change the person has not agreed to.
- Posting export or download links anywhere public.
`;
}

/** One setup guide as markdown. Help and Account → AI apps render the same AI_SETUP_GUIDES entries. */
export function setupGuideMarkdown(guide: AiSetupGuide): string {
  const lines = [`## ${guide.app}`, "", guide.how, ""];
  guide.steps.forEach((step, index) => lines.push(`${index + 1}. ${step}`));
  if (guide.snippet) lines.push("", "```", guide.snippet, "```");
  lines.push("", `**What to tick:** ${guide.levels}`, "", "**To disconnect:**", "");
  for (const step of guide.revoke) lines.push(`- ${step}`);
  lines.push("", `_${guide.note}_`);
  if (guide.technical) {
    lines.push("", `### ${guide.technical.title}`, "");
    guide.technical.steps.forEach((step, index) => lines.push(`${index + 1}. ${step}`));
    if (guide.technical.snippet) lines.push("", "```", guide.technical.snippet, "```");
    if (guide.technical.note) lines.push("", `_${guide.technical.note}_`);
  }
  return lines.join("\n");
}

function setupMarkdown(): string {
  const intro = [
    `Every AI app connects to ALMDAM at ${ALMDAM_MCP_URL}. Apps that can sign in (Cursor, Claude, ChatGPT, and most`,
    "others) send the person to ALMDAM to sign in and choose what the app may do. Apps that cannot (Grok Bot,",
    "scripts) use a personal key. Either way the app acts as that person and never does more than their role.",
    "People see the levels in plain words: " +
      listWords(AI_LEVELS.map((level) => `“${AI_LEVEL_PLAIN[level].name}” is ${AI_LEVEL_SHORT[level]}`)) +
      ".",
    "If a person asks how to connect another app, point them to these steps or to Account, then AI apps;",
    "never ask for their password or key in the chat.",
  ].join("\n");
  return ["# Setting up AI apps", intro, ...AI_SETUP_GUIDES.map(setupGuideMarkdown)].join("\n\n");
}

/** Markdown for one topic, or null when the topic does not exist. */
export function guideMarkdown(id: string): string | null {
  if (id === "overview") return overviewMarkdown();
  if (id === "ai-uploads") return uploadsMarkdown();
  if (id === "ai-review") return reviewMarkdown();
  if (id === "ai-admin") return adminMarkdown();
  if (id === "ai-setup") return setupMarkdown();
  const section = HELP_SECTIONS.find((item) => item.id === id);
  if (!section) return null;
  const articles = HELP_ARTICLES.filter((article) => article.section === (section.id as HelpSectionId));
  return [`# ${section.label}`, "", ...articles.map(articleMarkdown)].join("\n\n");
}
