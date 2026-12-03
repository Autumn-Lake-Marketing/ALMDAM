/**
 * Rules for the AI connector's Contribute tools (phase 2). Pure: no database, cookies, or network.
 *
 * - Upload plans: the same size and type thresholds as the Upload page (`uploadRoute`). Files the
 *   page sends in one request get one presigned PUT; anything bigger gets R2 multipart
 *   part URLs with the same part sizes the browser uses.
 * - Duplicate decisions: a match by content or filename (any status, rejected included) stops
 *   the upload until the AI says upload anyway, add as a new version, or skip.
 * - Two-step confirmation thresholds for bulk tag and collection changes and for fulfilling a
 *   request (it creates a share link).
 * - Which files a role may tag or add to a collection, Dropbox source parsing, and the request
 *   and share-link records the existing parsers take.
 */

import { hasRole, type AppRole } from "./auth-rules";
import { can, roleAccess, type Access } from "./access-grant-rules";
import { CONFIRM_RULES, needsConfirmation } from "./ai-confirm-rules";
import { isAllowedDropboxDirectLink, normalizeDropboxPath } from "./dropbox";
import { REDUCED_MAX_PIXELS, REDUCED_TARGET_BYTES, uploadRoute, type UploadRoute } from "./large-upload";
import { fileTooBigMessage } from "./originals-config";
import { mergeResume, partSizeFor, planParts, type UploadedPart } from "./r2-plan";

// ---------------------------------------------------------------------------
// Upload plans
// ---------------------------------------------------------------------------

/** An unfinished AI upload is cleaned up after this long. */
export const AI_UPLOAD_TTL_MS = 48 * 60 * 60 * 1000;
/** Part URLs returned per call (start_upload, get_upload_status). */
export const AI_PART_URL_BATCH = 100;
/** Unfinished uploads one connection may hold at once. */
export const AI_MAX_OPEN_UPLOADS = 20;
/** Optional reduced copy of a big photo: same target as the browser's copy. */
export const AI_PREVIEW_MAX_BYTES = REDUCED_TARGET_BYTES;
export const AI_PREVIEW_MAX_PIXELS = REDUCED_MAX_PIXELS;

export type AiUploadMethod = "single_put" | "multipart";

export type AiUploadPlan = {
  route: UploadRoute;
  method: AiUploadMethod;
  /** Bytes per part (multipart only). */
  partSize: number | null;
  partCount: number;
  /** A big JPEG/PNG/WebP/AVIF/BMP may also send a reduced copy for previews. */
  previewAllowed: boolean;
};

export function planAiUpload(input: {
  filename: string;
  size: number;
  mime: string;
  maxBytes: number;
}): { ok: true; plan: AiUploadPlan } | { ok: false; error: string } {
  const size = input.size;
  if (!Number.isInteger(size) || size < 1) return { ok: false, error: "The file is empty, or its size is not a whole number of bytes." };
  if (size > input.maxBytes) return { ok: false, error: fileTooBigMessage(input.filename, input.maxBytes) };
  const route = uploadRoute(size, input.mime);
  if (route === "direct") {
    return { ok: true, plan: { route, method: "single_put", partSize: null, partCount: 1, previewAllowed: false } };
  }
  const partSize = partSizeFor(size);
  const partCount = planParts(size, partSize).length;
  return { ok: true, plan: { route, method: "multipart", partSize, partCount, previewAllowed: route === "reduce" } };
}

/** Parts R2 already holds with the planned size count as done; the rest are still needed. */
export function uploadProgress(
  size: number,
  partSize: number,
  listed: readonly UploadedPart[],
): { partsDone: number; partCount: number; bytesDone: number; missing: number[] } {
  const plan = planParts(size, partSize);
  const { done, todo } = mergeResume(plan, listed);
  return {
    partsDone: done.length,
    partCount: plan.length,
    bytesDone: done.reduce((sum, part) => sum + part.size, 0),
    missing: todo.map((part) => part.partNumber),
  };
}

/** Which missing parts to sign now: from `fromPart` on, at most `max`. */
export function partNumbersToSign(missing: readonly number[], fromPart = 1, max = AI_PART_URL_BATCH): number[] {
  return missing.filter((n) => n >= fromPart).slice(0, Math.max(0, max));
}

/**
 * Type of an optional preview copy from its first bytes: JPEG, PNG, or WebP only (what the
 * browser makes for a big photo). Anything else is ignored and the file stays storage-only.
 */
export function sniffPreviewMime(head: Uint8Array): "image/jpeg" | "image/png" | "image/webp" | null {
  if (head.length >= 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return "image/jpeg";
  if (head.length >= 8 && [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => head[i] === b)) return "image/png";
  const ascii = (from: number, to: number) => String.fromCharCode(...head.slice(from, to));
  if (head.length >= 12 && ascii(0, 4) === "RIFF" && ascii(8, 12) === "WEBP") return "image/webp";
  return null;
}

export function uploadExpired(createdAt: string | Date, now: number = Date.now()): boolean {
  const t = new Date(createdAt).getTime();
  return !Number.isFinite(t) || now - t >= AI_UPLOAD_TTL_MS;
}

// ---------------------------------------------------------------------------
// Duplicates
// ---------------------------------------------------------------------------

export const DUPLICATE_CHOICES = ["upload_anyway", "add_version", "skip"] as const;
export type DuplicateChoice = (typeof DUPLICATE_CHOICES)[number];

export type DuplicateMatchLite = {
  id: string;
  filename: string;
  status: string;
  kind: "hash" | "filename";
};

export type DuplicateOutcome =
  | { action: "upload" }
  | { action: "ask"; match: DuplicateMatchLite }
  | { action: "skip"; match: DuplicateMatchLite }
  | { action: "version"; assetId: string; match: DuplicateMatchLite };

/**
 * What to do with one incoming file. No match: upload (a choice only matters for a duplicate).
 * A match with no choice: stop and ask. Otherwise follow the choice.
 */
export function duplicateDecision(match: DuplicateMatchLite | null | undefined, choice: DuplicateChoice | null | undefined): DuplicateOutcome {
  if (!match) return { action: "upload" };
  if (!choice) return { action: "ask", match };
  if (choice === "skip") return { action: "skip", match };
  if (choice === "add_version") return { action: "version", assetId: match.id, match };
  return { action: "upload" };
}

const STATUS_WORDS: Record<string, string> = {
  pending: "Pending review",
  approved: "Approved",
  restricted: "Restricted",
  rejected: "Rejected",
  archived: "Archived",
};

/** Plain description of a match, for the AI to relay before it chooses. */
export function describeDuplicate(match: DuplicateMatchLite): string {
  const status = STATUS_WORDS[match.status] ?? match.status;
  const base =
    match.kind === "hash"
      ? `This exact file is already in ALMDAM as “${match.filename}” (${status}).`
      : `A file with the same name is already in ALMDAM: “${match.filename}” (${status}). It may be a different picture.`;
  if (match.status === "rejected") {
    return `${base} It was rejected before. Uploading it again puts it back in front of an approver, so check why it was rejected first.`;
  }
  if (match.status === "archived") return `${base} It is archived.`;
  return base;
}

/** The record an AI sees for one duplicate: no image links, only what it needs to choose. */
export function duplicateView(match: DuplicateMatchLite) {
  return {
    asset_id: match.id,
    filename: match.filename,
    status: STATUS_WORDS[match.status] ?? match.status,
    matched_by: match.kind === "hash" ? "same file content" : "same filename",
    ...(match.status === "rejected" ? { previously_rejected: true } : {}),
    message: describeDuplicate(match),
    choices: {
      upload_anyway: "Upload it as a separate new file.",
      add_version: "Make it the new version of the existing file (the old file stays in its version history).",
      skip: "Do not upload it.",
    },
  };
}

// ---------------------------------------------------------------------------
// Two-step confirmation
// ---------------------------------------------------------------------------

/** Above these counts, the change needs a confirm_token (from the table in lib/ai-confirm-rules.ts). */
export const CONFIRM_ABOVE: Record<"add_tags" | "remove_tags" | "add_to_collection", number> = {
  add_tags: CONFIRM_RULES.add_tags.above,
  remove_tags: CONFIRM_RULES.remove_tags.above,
  add_to_collection: CONFIRM_RULES.add_to_collection.above,
};

/**
 * Whether a call must be confirmed first. Adding tags to many files, removing tags from more
 * than one file, adding many files (or any file to a collection with live share links), and
 * fulfilling a request (it creates a share link and tells the requester) all need it.
 */
export function confirmationNeeded(input: { tool: string; count: number; liveLinks?: number }): boolean {
  return needsConfirmation(input.tool, { count: input.count, liveLinks: input.liveLinks });
}

// ---------------------------------------------------------------------------
// Which files a role may change
// ---------------------------------------------------------------------------

/** Statuses the Library shows to Viewers and Contributors (restricted behind its filter). */
const LIBRARY_STATUSES = new Set(["approved", "restricted"]);

function accessOf(who: AppRole | Access): Access {
  return typeof who === "string" ? roleAccess(who) : who;
}

/**
 * Tags after upload: people with Edit tags (Approvers and Admins by default, or an access grant),
 * on any file. Everyone else adds tags only while uploading their own files, never afterwards, own
 * files included (data model phase 2, M2). A role alone means that role's defaults.
 */
export function canEditAssetTags(who: AppRole | Access, status: string): boolean {
  void status;
  return can(accessOf(who), "edit_tags");
}

/**
 * Tag suggestions (read-only): people with Edit tags on any file; Contributors on files they can
 * see in the Library (approved and restricted). Suggestions change nothing.
 */
export function canSuggestAssetTags(who: AppRole | Access, status: string): boolean {
  const access = accessOf(who);
  if (can(access, "edit_tags")) return true;
  return hasRole(access.role, "contributor") && LIBRARY_STATUSES.has(status);
}

/** Facilities and the full tag list (the file page's Save, Edit labels): people with Edit tags. */
export function canEditAssetDetails(who: AppRole | Access): boolean {
  return can(accessOf(who), "edit_tags");
}

/** Collections hold library files; pending, rejected, and archived files stay out. */
export function collectionAddAllowed(status: string): boolean {
  return LIBRARY_STATUSES.has(status);
}

// ---------------------------------------------------------------------------
// Dropbox sources
// ---------------------------------------------------------------------------

export type DropboxSource =
  | { ok: true; kind: "path"; id: string; name: string }
  | { ok: true; kind: "link"; link: string; name: string }
  | { ok: false; error: string };

function lastSegment(path: string): string {
  const parts = path.split("/").filter(Boolean);
  const raw = parts[parts.length - 1] ?? "";
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/**
 * A Dropbox shared file link as a direct download link (`dl.dropboxusercontent.com`), which the
 * import fetches with a plain GET and no token. Folder links and other hosts are refused.
 */
export function sharedLinkToDirect(raw: string): { link: string; name: string } | { error: string } {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return { error: "That is not a Dropbox link." };
  }
  if (isAllowedDropboxDirectLink(url.href)) {
    const name = lastSegment(url.pathname);
    return name ? { link: url.href, name } : { error: "That Dropbox link does not name a file." };
  }
  const host = url.hostname.toLowerCase();
  if (url.protocol !== "https:" || (host !== "www.dropbox.com" && host !== "dropbox.com") || url.username || url.password) {
    return { error: "That is not a Dropbox link. Use a link that starts with https://www.dropbox.com/." };
  }
  const path = url.pathname;
  if (path.startsWith("/scl/fo/") || path.startsWith("/sh/")) {
    return { error: "That is a link to a folder. Share each file's own link instead." };
  }
  if (!path.startsWith("/scl/fi/") && !path.startsWith("/s/")) {
    return { error: "That Dropbox link is not a shared file link." };
  }
  const name = lastSegment(path);
  if (!name) return { error: "That Dropbox link does not name a file." };
  const params = new URLSearchParams(url.search);
  params.delete("dl");
  params.delete("raw");
  params.set("dl", "1");
  return { link: `https://dl.dropboxusercontent.com${path}?${params.toString()}`, name };
}

/** One file to import: a Dropbox path (or id) or a shared link, never both. */
export function parseDropboxSource(input: { path?: string | null; shared_link?: string | null }): DropboxSource {
  const path = (input.path ?? "").trim();
  const link = (input.shared_link ?? "").trim();
  if (path && link) return { ok: false, error: "Give either a Dropbox path or a shared link for each file, not both." };
  if (!path && !link) return { ok: false, error: "Give a Dropbox path or a shared link for each file." };
  if (link) {
    const direct = sharedLinkToDirect(link);
    if ("error" in direct) return { ok: false, error: direct.error };
    return { ok: true, kind: "link", link: direct.link, name: direct.name };
  }
  if (path.split("/").some((part) => part === "..")) return { ok: false, error: "That Dropbox path is not valid." };
  const id = normalizeDropboxPath(path.startsWith("/") || path.startsWith("id:") ? path : `/${path}`);
  if (!id || id === "/") return { ok: false, error: "That Dropbox path is not valid." };
  const name = id.startsWith("id:") ? id : lastSegment(id);
  return { ok: true, kind: "path", id, name };
}

// ---------------------------------------------------------------------------
// Requests
// ---------------------------------------------------------------------------

export const REQUEST_PEOPLE_ANSWERS = ["yes", "no", "unsure"] as const;

/** Arguments of create_request → the body the staff request parsers take. */
export function requestRecordFromArgs(args: {
  type?: "file" | "access";
  title?: string;
  details?: string;
  facility_id?: string | null;
  due_on?: string;
  identifiable_people?: (typeof REQUEST_PEOPLE_ANSWERS)[number];
  intended_uses?: readonly string[];
  kinds?: readonly string[];
  asset_id?: string;
  reason?: string;
}): Record<string, unknown> {
  if (args.type === "access") {
    return {
      request_type: "access",
      target_asset_id: args.asset_id ?? "",
      reason: args.reason ?? args.details ?? "",
      ...(args.due_on ? { due_on: args.due_on } : {}),
    };
  }
  return {
    request_type: "asset",
    title: args.title ?? "",
    details: args.details ?? "",
    facility_id: args.facility_id ?? "",
    ...(args.due_on ? { due_on: args.due_on } : {}),
    identifiable_residents: args.identifiable_people ?? "no",
    intended_uses: [...(args.intended_uses ?? [])],
    deliverable_kinds: [...(args.kinds ?? [])],
  };
}

export const SHARE_OPENERS = ["anyone_with_link", "password", "signed_in"] as const;
export type ShareOpener = (typeof SHARE_OPENERS)[number];

const DAY_MS = 24 * 60 * 60 * 1000;

/** fulfill_request's share options → the body parseLibraryShareBody and parseShareAccessBody take. */
export function fulfilShareRecord(
  args: {
    delivery?: "full" | "watermarked";
    watermark_text?: string;
    watermark_position?: "ne" | "nw" | "se" | "sw";
    watermark_style?: "corner" | "cover" | "tiled";
    who_can_open?: ShareOpener;
    password?: string;
    allowed_emails?: readonly string[];
    allowed_min_role?: "viewer" | "contributor" | "approver" | "admin";
    expires_in_days?: number;
  },
  now: number = Date.now(),
): Record<string, unknown> {
  const gate = args.who_can_open === "password" ? "password" : args.who_can_open === "signed_in" ? "login" : "link";
  return {
    access_mode: args.delivery === "watermarked" ? "watermarked" : "full",
    viewer_access: gate,
    ...(args.delivery === "watermarked"
      ? {
          watermark_text: args.watermark_text ?? "",
          watermark_position: args.watermark_position ?? "se",
          watermark_style: args.watermark_style ?? "corner",
        }
      : {}),
    ...(gate === "password" && args.password ? { password: args.password } : {}),
    ...(gate === "login" ? { allowed_emails: [...(args.allowed_emails ?? [])], allowed_min_role: args.allowed_min_role ?? "" } : {}),
    ...(args.expires_in_days ? { expires_at: new Date(now + args.expires_in_days * DAY_MS).toISOString() } : {}),
  };
}

/** Plain sentence for who can open a new share link. */
export function shareOpenerLabel(args: { who_can_open?: ShareOpener; allowed_emails?: readonly string[]; allowed_min_role?: string }): string {
  if (args.who_can_open === "password") return "Anyone with the link and the password";
  if (args.who_can_open === "signed_in") {
    const emails = args.allowed_emails ?? [];
    if (emails.length > 0 && args.allowed_min_role) return `Signed-in ALMDAM people: ${emails.join(", ")}, or anyone ${args.allowed_min_role} or higher`;
    if (emails.length > 0) return `Signed-in ALMDAM people: ${emails.join(", ")}`;
    if (args.allowed_min_role) return `Signed-in ALMDAM people who are ${args.allowed_min_role} or higher`;
    return "Any signed-in ALMDAM person";
  }
  return "Anyone who has the link";
}
