/**
 * AI tags from the image reading (Review page fixes, items 3 and 12). Pure: no database or network.
 *
 * Cloudinary auto-tagging stopped on Oct 11, 2026 (PR #69), so nothing wrote AI tags any more. The
 * app's own image reading (lib/ai-analysis.ts) still stores 10–15 keywords per file. When a reading
 * finishes, those keywords become the file's AI tags: the previous AI-tag set is replaced, minus
 * any tag a person removed from that file (asset_ai_tag_removals), so a removed chip stays removed.
 * Running it twice with the same reading changes nothing.
 */

import { isDeniedAiTag } from "./ai-tag-rules";

/** The reading stores at most 15 keywords; every one can be an AI tag. */
export const AI_READING_TAG_MAX = 15;
/** Longer than this is not a tag (the removals table allows 200). */
export const AI_TAG_NAME_MAX = 60;

/** The comparison key for an AI tag name: trimmed, single spaces, lower case. */
export function aiTagKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * The AI tags a reading's keywords give a file: cleaned, one per key, in the reading's order,
 * without the words the old tagger never showed (lib/ai-tag-rules.ts) and without the ones a person
 * removed from this file.
 */
export function aiTagsFromKeywords(keywords: readonly unknown[], removedKeys: ReadonlySet<string> = new Set()): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of keywords) {
    if (typeof raw !== "string") continue;
    const name = raw.trim().replace(/\s+/g, " ");
    const key = aiTagKey(name);
    if (!key || key.length > AI_TAG_NAME_MAX) continue;
    if (seen.has(key) || removedKeys.has(key) || isDeniedAiTag(key)) continue;
    seen.add(key);
    out.push(name.toLowerCase());
    if (out.length >= AI_READING_TAG_MAX) break;
  }
  return out;
}

/** What to delete and add so a file's AI tags become `next` (compared by key). */
export function planAiTagSync(current: readonly string[], next: readonly string[]): { remove: string[]; add: string[] } {
  const nextKeys = new Set(next.map(aiTagKey));
  const currentKeys = new Set(current.map(aiTagKey));
  return {
    remove: current.filter((name) => !nextKeys.has(aiTagKey(name))),
    add: next.filter((name) => !currentKeys.has(aiTagKey(name))),
  };
}

/**
 * The AI tags the PHI rules look at (lib/ai-analysis-rules.ts computeRulePhiFlags). They have always
 * read the stored AI tags, which were Cloudinary's; tags that came from an earlier reading's own
 * keywords are left out, so turning keywords into AI tags does not change which files get a PHI flag.
 */
export function phiRuleTagNames(stored: readonly string[], earlierKeywords: readonly string[] | null | undefined): string[] {
  const fromReading = new Set((earlierKeywords ?? []).map((word) => aiTagKey(String(word))));
  return stored.filter((name) => !fromReading.has(aiTagKey(name)));
}

/**
 * Review rows and the file page: whether the AI is still reading the file. A reading that is queued
 * counts, and so does a file with no reading yet that was uploaded in the last 15 minutes (the
 * reading starts after the upload answers). Older files with no reading, and readings that were
 * skipped or failed, are not "still reading".
 */
export const AI_READING_GRACE_MS = 15 * 60_000;

export type AiReadingStatus = "reading" | "done" | "none";

export function aiReadingStatus(input: {
  readable: boolean;
  analysisStatus: string | null | undefined;
  createdAt: string;
  now: number;
}): AiReadingStatus {
  if (!input.readable) return "none";
  if (input.analysisStatus === "done") return "done";
  if (input.analysisStatus === "queued") return "reading";
  if (input.analysisStatus) return "none";
  const created = Date.parse(input.createdAt);
  return Number.isFinite(created) && input.now - created < AI_READING_GRACE_MS ? "reading" : "none";
}

/** One Review row's AI note (lib/ai-analysis.ts reviewAiNotes). */
export type ReviewAiNote = {
  /** reading: the AI is still reading the file; done; none (not read, or the reading failed). */
  reading: AiReadingStatus;
  /** The AI description, only for people with "See AI descriptions" (never sent to anyone else). */
  description: string | null;
};
