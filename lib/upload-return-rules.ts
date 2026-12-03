/**
 * Where Upload sends someone once their files are handed to the upload rail (batch 10-28, item 1).
 * Pure: no database, cookies, or network.
 *
 * The header's Upload button (and the Library's "Upload an asset") opens `/upload?from=<the page
 * they were on>`, query string included, so a Library search or a collection page comes back as it
 * was. The upload page checks that address on the server (`uploadReturnPath`) and the form returns
 * there as soon as the upload is under way; the rail keeps showing progress on that page. Unknown,
 * unsafe, or unopenable addresses fall back to the Library. Nobody is ever sent to a page their role
 * and access grants would refuse (Review for a Contributor was the old bug: "You do not have access
 * to that."). Approvers still reach Review from the rail's "Go to Review" link or the bell.
 */

import { hasRole, type AppRole } from "./auth-rules";
import { can, type Access, type Capability } from "./access-grant-rules";
import { sanitizeNextPath } from "./safe-next";

/** The query parameter that carries the page Upload was opened from. */
export const UPLOAD_FROM_PARAM = "from";

/** Where everyone can always go back to. */
export const UPLOAD_RETURN_FALLBACK = "/";

/** Who is uploading, as far as these rules care. */
export type UploadReturnAccessor = Access & {
  /** Collections tab: View Collections, or added to at least one collection (`reachesCollections`). */
  collections: boolean;
};

type Need = { role: AppRole } | { capability: Capability } | "collections" | "never";

/** First path segment → what opening it needs (the same checks the pages run). Unlisted: Guest. */
const SECTION_NEEDS: Record<string, Need> = {
  upload: "never",
  api: "never",
  auth: "never",
  login: "never",
  connect: "never",
  // Public link pages, not staff pages.
  u: "never",
  c: "never",
  s: "never",
  r: "never",
  e: "never",
  review: { capability: "review_queue" },
  collections: "collections",
  libraries: "collections",
  releases: { role: "approver" },
  admin: { role: "admin" },
  settings: { role: "admin" },
  analytics: { role: "admin" },
  activity: { role: "admin" },
  embeds: { role: "admin" },
  branding: { role: "viewer" },
  core: { role: "viewer" },
  help: { role: "viewer" },
  dropbox: { capability: "upload" },
};

function meets(need: Need, who: UploadReturnAccessor): boolean {
  if (need === "never") return false;
  if (need === "collections") return who.collections;
  if ("role" in need) return hasRole(who.role, need.role);
  return can(who, need.capability);
}

/** Whether this person may open this in-app path, by its section (the file's own rules still apply there). */
export function mayOpenSection(path: string, who: UploadReturnAccessor): boolean {
  const pathname = path.split(/[?#]/, 1)[0] ?? "";
  const [first = "", second = ""] = pathname.split("/").filter(Boolean);
  if (first === "requests") {
    // Everyone from Viewer up asks for files and reads their own requests; the queue needs See Requests.
    if (second === "new" || second === "mine") return hasRole(who.role, "viewer");
    return can(who, "requests");
  }
  const need = SECTION_NEEDS[first];
  return need ? meets(need, who) : true;
}

/**
 * The page to return to after an upload: the sanitized `from` address when this person may open
 * it, else the Library. Never Upload itself, a public link page, an API route, or a sign-in page.
 */
export function uploadReturnPath(from: string | null | undefined, who: UploadReturnAccessor): string {
  const safe = sanitizeNextPath(from);
  if (!safe || !mayOpenSection(safe, who)) return UPLOAD_RETURN_FALLBACK;
  return safe;
}

/** `/upload?from=…` for the page someone is on now (pathname plus query string, no hash). */
export function uploadHrefFrom(location: { pathname: string; search: string }): string {
  const here = `${location.pathname}${location.search}`;
  const safe = sanitizeNextPath(here);
  if (!safe || location.pathname === "/upload" || location.pathname.startsWith("/upload/")) return "/upload";
  return `/upload?${UPLOAD_FROM_PARAM}=${encodeURIComponent(safe)}`;
}

/** The back link's words on the upload page. */
export function uploadReturnLabel(path: string): string {
  const pathname = path.split(/[?#]/, 1)[0] ?? "/";
  if (pathname === "/") return "Back to Library";
  const first = pathname.split("/").filter(Boolean)[0] ?? "";
  const names: Record<string, string> = {
    assets: "Back to the file",
    collections: "Back to Collections",
    branding: "Back to Branding",
    review: "Back to Review",
    requests: "Back to Requests",
    notifications: "Back to Notifications",
    account: "Back to Account",
    help: "Back to Help",
  };
  if (first === "collections" && pathname.split("/").filter(Boolean).length > 1) return "Back to the collection";
  return names[first] ?? "Back";
}

/**
 * After a Dropbox import the server suggests a page: a new version opens its file, big files still
 * copying stay on Upload. Everything else (new files waiting for review, nothing imported) goes back
 * to where the person started, never to Review.
 */
export function dropboxReturnPath(serverRedirect: string | null | undefined, returnTo: string): string {
  const safe = sanitizeNextPath(serverRedirect);
  if (safe && (safe.startsWith("/assets/") || safe === "/upload")) return safe;
  return returnTo;
}
