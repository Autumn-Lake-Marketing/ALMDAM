/**
 * One tag list with AI markers (batch 10-28, item 2). Pure: no database or network.
 *
 * The file page shows a file's descriptive tags and its AI tags (from the image reading, see "AI
 * tags" in CLAUDE.md) as one list. Tags a person added come first, in their order; AI tags follow,
 * each marked with the AI symbol ("Added by AI"). A word that is in both shows once, as a person's
 * tag (case and spaces ignored). Search is unchanged: keyword search still reads both lists.
 *
 * Whoever may edit tags (Edit tags: Approvers and Admins by default, or an access grant) adds and
 * removes from this list. Removing a word removes it from every list it is in, so a word that was
 * in both does not come back as an AI tag; a removed AI tag stays removed (asset_ai_tag_removals).
 */

export type TagListItem = {
  name: string;
  /** Only the AI added it (not also a person). */
  ai: boolean;
};

/** Words the AI symbol is called by: its tooltip and its accessible name. */
export const AI_TAG_LABEL = "Added by AI";

/** Comparison key: case and runs of spaces ignored. */
export function tagKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/** People's tags in their order, then AI tags not already there, each word once. */
export function mergeTagLists(tags: readonly string[], aiTags: readonly string[]): TagListItem[] {
  const seen = new Set<string>();
  const out: TagListItem[] = [];
  for (const [list, ai] of [
    [tags, false],
    [aiTags, true],
  ] as const) {
    for (const raw of list) {
      const name = raw.trim().replace(/\s+/g, " ");
      const key = tagKey(name);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({ name, ai });
    }
  }
  return out;
}

/**
 * What removing one word from the combined list changes: the descriptive tags without it (null when
 * it was not there) and the AI tag names to remove (by their stored spelling).
 */
export function tagRemoval(
  name: string,
  tags: readonly string[],
  aiTags: readonly string[],
): { tags: string[] | null; aiTags: string[] } {
  const key = tagKey(name);
  const kept = tags.filter((tag) => tagKey(tag) !== key);
  return {
    tags: kept.length === tags.length ? null : kept,
    aiTags: aiTags.filter((tag) => tagKey(tag) === key),
  };
}

/**
 * Adding words (comma-separated, like the tag fields elsewhere): the new descriptive tag list, or
 * null when nothing new is left (empty, or already a person's tag).
 */
export function tagAddition(raw: string, tags: readonly string[]): string[] | null {
  const next = [...tags];
  for (const part of raw.split(",")) {
    const clean = part.trim().replace(/\s+/g, " ").slice(0, 80);
    if (!clean || next.some((tag) => tagKey(tag) === tagKey(clean))) continue;
    next.push(clean);
  }
  return next.length === tags.length ? null : next;
}

/** AI tags the file page shows before "+N" (Oct 29, 2026, item 4). People's tags are always all shown. */
export const AI_TAGS_SHOWN = 4;

/**
 * What the tag list draws: every person's tag, then the first `limit` AI tags unless `expanded`.
 * `hidden` is how many AI tags the "+N" chip stands for (0: no chip). `collapsible` is true when the
 * list is expanded and has more AI tags than the limit, so a "Show less" chip belongs at its end.
 */
export function visibleTagItems(
  items: readonly TagListItem[],
  expanded: boolean,
  limit: number = AI_TAGS_SHOWN,
): { shown: TagListItem[]; hidden: number; collapsible: boolean } {
  const aiCount = items.filter((item) => item.ai).length;
  const over = Math.max(0, aiCount - Math.max(0, limit));
  if (expanded || over === 0) return { shown: [...items], hidden: 0, collapsible: expanded && over > 0 };
  let aiSeen = 0;
  const shown = items.filter((item) => {
    if (!item.ai) return true;
    aiSeen += 1;
    return aiSeen <= limit;
  });
  return { shown, hidden: over, collapsible: false };
}

/** The "+N" chip's accessible name. */
export function moreAiTagsLabel(hidden: number): string {
  return `Show ${hidden} more AI ${hidden === 1 ? "tag" : "tags"}`;
}
