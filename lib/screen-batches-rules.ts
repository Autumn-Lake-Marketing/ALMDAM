/**
 * A screen at a time for Collections, public gallery links, and one Review upload or person
 * (Nov 12, 2026), the Library's infinite-scroll pattern (lib/library-batches-rules.ts) reused:
 * 100 files a batch, the next batch asked for about two screens ahead, each later batch starting a
 * few files early and merged by id. Pure, so the rules are tested without a browser or database.
 */
import { hasRole } from "./auth-rules";
import { can, type Access } from "./access-grant-rules";
import { LIBRARY_BATCH_SIZE } from "./library-batches-rules";

export const SCREEN_BATCH_SIZE = LIBRARY_BATCH_SIZE;
/** Most files one batch request may ask for. */
export const SCREEN_BATCH_MAX = 500;

/** `offset` and `limit` from a batch request (`limit` 1–500, default 100; `offset` from 0). */
export function screenWindowFrom(input: { offset?: string | null; limit?: string | null }): { offset: number; limit: number } {
  const whole = (raw: string | null | undefined): number | null => {
    if (raw == null || !/^\d+$/.test(raw.trim())) return null;
    const n = Number(raw.trim());
    return Number.isSafeInteger(n) ? n : null;
  };
  const offset = Math.min(whole(input.offset) ?? 0, 100_000);
  const asked = whole(input.limit);
  const limit = asked == null || asked < 1 ? SCREEN_BATCH_SIZE : Math.min(asked, SCREEN_BATCH_MAX);
  return { offset, limit };
}

/**
 * Which files of a collection a person may open on the file page, as statuses plus file ids, so a
 * batch can be cut in SQL. The same rule as `canOpenFile` (lib/mcp-vision-rules.ts; a test keeps
 * them together): pending and rejected need the Review queue or a review request for that file,
 * archived needs Approver, everything else is listed (restricted files stay masked).
 */
export function openableFileScope(access: Access): { statuses: string[]; reviewIds: string[] } {
  const statuses = ["approved", "restricted"];
  if (can(access, "review_queue")) statuses.push("pending", "rejected");
  if (hasRole(access.role, "approver")) statuses.push("archived");
  const reviewIds = can(access, "review_queue") ? [] : [...new Set(access.reviewFiles ?? [])];
  return { statuses, reviewIds };
}

/**
 * The filter a Review group key stands for, so one upload or one person's files are read on their
 * own instead of the whole queue (lib/review-groups.ts makes the keys):
 *   batch:<upload batch id>                     one upload with a batch id
 *   gap:<uploader>|<source>|<link id>:<n>       older uploads grouped by time (the cluster is read)
 *   link:<link id>                              one outside upload link (person mode)
 *   person:<uploader>                           one person's own uploads (person mode)
 * null for a key this does not recognise (the whole queue is read, as before).
 */
export type ReviewGroupScope =
  | { kind: "batch"; batchId: string }
  | { kind: "cluster"; uploader: string; source: string; linkId: string | null }
  | { kind: "link"; linkId: string }
  | { kind: "person"; uploader: string };

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function reviewGroupScope(key: string): ReviewGroupScope | null {
  if (key.startsWith("batch:")) {
    const batchId = key.slice("batch:".length);
    return UUID_RE.test(batchId) ? { kind: "batch", batchId } : null;
  }
  if (key.startsWith("link:")) {
    const linkId = key.slice("link:".length);
    return UUID_RE.test(linkId) ? { kind: "link", linkId } : null;
  }
  if (key.startsWith("person:")) {
    const uploader = key.slice("person:".length);
    return uploader ? { kind: "person", uploader } : null;
  }
  if (key.startsWith("gap:")) {
    const body = key.slice("gap:".length).replace(/:\d+$/, "");
    const parts = body.split("|");
    if (parts.length < 3) return null;
    const linkId = parts.pop() ?? "";
    const source = parts.pop() ?? "";
    const uploader = parts.join("|");
    if (!uploader || !source || (linkId && !UUID_RE.test(linkId))) return null;
    return { kind: "cluster", uploader, source, linkId: linkId || null };
  }
  return null;
}

/**
 * The offset the next Review batch starts from. Files decided on the page and gone from the queue
 * (approved or restricted; a sent-back file stays in it) moved every later file up by one, so they
 * are taken off the count of rows the server has sent.
 */
export function reviewNextOffset(serverRows: number, leftQueue: number): number {
  return Math.max(0, serverRows - Math.max(0, leftQueue));
}
