/**
 * Who sees the AI description. Pure: no database.
 *
 * ALMDAM's image reading writes a short description of each picture (asset_ai_analysis
 * .description). It is still generated, stored, and used for search and "More like this" for
 * everyone. Only people with "See AI descriptions" see the text itself (Approvers and Admins by
 * default since Oct 27, 2026, item 3, so whoever reviews files reads it on Review and the file page;
 * an admin can grant it to one person, or take it away, in Admin → Access): everyone else gets the
 * AI tags in its place, and the server never sends them the description (pages, API routes, AI app
 * tools, exports).
 */

import type { AppRole } from "./auth-rules";
import { can, roleAccess, type Access } from "./access-grant-rules";

/** A role alone means that role's defaults (no access grants). */
export function canSeeAiDescription(who: AppRole | Access): boolean {
  return can(typeof who === "string" ? roleAccess(who) : who, "ai_description");
}

/** The AI tab's note: which model read the file, and the description only for people who may see it. */
export type AiNote = { taggedBy: string | null; description: string | null };

export function aiNoteForRole(note: AiNote, who: AppRole | Access): AiNote {
  return canSeeAiDescription(who) ? note : { taggedBy: note.taggedBy, description: null };
}

/**
 * How long the reading's description is (the owner, Nov 10, 2026: "somewhat more detailed and a bit
 * longer so search covers more"). Was 1 to 3 sentences, cut at 600 characters; now 2 to 4 concrete
 * sentences, kept up to 1,000 characters. Only new readings and Re-run AI tags write the longer
 * text: `ANALYSIS_PROMPT_VERSION` is unchanged, so nothing already read is read again because of it.
 */
export const AI_DESCRIPTION_SENTENCES = "2 to 4";
export const AI_DESCRIPTION_WORDS = "about 50 to 110";
export const AI_DESCRIPTION_MAX_CHARS = 1_000;

/**
 * The stored description: at most AI_DESCRIPTION_MAX_CHARS, ending on a whole sentence when one
 * ends in the second half of that room, else on a whole word. Expects collapsed whitespace.
 */
export function clampAiDescription(text: string, max = AI_DESCRIPTION_MAX_CHARS): string {
  const value = text.trim();
  if (value.length <= max) return value;
  const head = value.slice(0, max + 1);
  let sentenceEnd = -1;
  for (const match of head.matchAll(/[.!?](?=\s|$)/g)) if (match.index < max) sentenceEnd = match.index;
  if (sentenceEnd >= max / 2) return value.slice(0, sentenceEnd + 1);
  const space = head.lastIndexOf(" ", max);
  return (space >= max / 2 ? value.slice(0, space) : value.slice(0, max)).trim();
}
