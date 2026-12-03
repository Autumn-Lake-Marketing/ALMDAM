/**
 * The words of a Library search, for matching one word at a time (decisions of Oct 25, 2026, item 5).
 * Pure: no database or network.
 *
 * Library keyword search first looks for the whole text in a file's name, facilities, tags, AI
 * tags, Branding kit, or Creator (the phrase). A search of several words also finds a file when
 * every word matches one of those on its own, in any order: "flyer Joe made" and "Joe flyer" both
 * find a flyer whose Creator is Joe. Little words that only join the sentence ("made", "by", "the")
 * are left out of that word-by-word match; the phrase match still sees them.
 *
 * A word can also name a kind of file ("photo", "video", "pdf"): it then matches files of that type
 * as well as files whose name or tags contain it.
 */

import { CREATOR_USER_DISPLAY_SQL } from "./creator-sql";

/** Words that only join the sentence. Never searched on their own in the word-by-word match. */
export const FILLER_WORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "by",
  "created",
  "designed",
  "did",
  "done",
  "for",
  "from",
  "made",
  "make",
  "makes",
  "of",
  "shot",
  "the",
  "took",
  "with",
]);

/** At most this many words are matched one by one. */
export const SEARCH_WORDS_MAX = 6;
/** Longest single word matched. */
const WORD_MAX = 40;

export type FileTypeWord = "image" | "video" | "pdf" | "document";

const TYPE_WORDS: Readonly<Record<string, FileTypeWord>> = {
  photo: "image",
  photos: "image",
  picture: "image",
  pictures: "image",
  image: "image",
  images: "image",
  pic: "image",
  pics: "image",
  video: "video",
  videos: "video",
  clip: "video",
  clips: "video",
  pdf: "pdf",
  pdfs: "pdf",
  doc: "document",
  docs: "document",
  document: "document",
  documents: "document",
};

/** The kind of file a word names, or null. */
export function fileTypeWord(word: string): FileTypeWord | null {
  return TYPE_WORDS[word.toLowerCase()] ?? null;
}

/** SQL (alias `a` for assets) for "this file is of the type the word names". */
export function fileTypeSql(type: FileTypeWord): string {
  switch (type) {
    case "image":
      return `split_part(a.mime_type, '/', 1) = 'image'`;
    case "video":
      return `split_part(a.mime_type, '/', 1) = 'video'`;
    case "pdf":
      return `lower(a.mime_type) = 'application/pdf'`;
    case "document":
      return `split_part(a.mime_type, '/', 1) in ('application', 'text')`;
  }
}

/**
 * The words to match one by one: lowercase, split on anything that is not a letter or digit,
 * filler words and one-letter words left out, distinct, at most SEARCH_WORDS_MAX.
 */
export function searchWords(q: string): string[] {
  const out: string[] = [];
  for (const raw of q.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{N}]+/u)) {
    const word = raw.slice(0, WORD_MAX);
    if (word.length < 2 || FILLER_WORDS.has(word) || out.includes(word)) continue;
    out.push(word);
    if (out.length >= SEARCH_WORDS_MAX) break;
  }
  return out;
}

/**
 * The text a word is matched by, one by one: a plain plural loses its final "s" ("flyers" →
 * "flyer"), so "flyers by Joe" finds "spring-flyer.pdf". Matching is "contains", so the shorter
 * form still finds the plural. Words ending in "ss", "us", or "is", and short words, stay as typed.
 */
export function matchStem(word: string): string {
  if (word.length > 3 && word.endsWith("s") && !/(ss|us|is)$/.test(word)) return word.slice(0, -1);
  return word;
}

/**
 * Whether the word-by-word match adds anything to the phrase match: it does when the search has
 * more than one word to match, or its one word differs from the whole text ("made by Joe" → "joe")
 * or is a plural matched by its singular ("flyers").
 */
export function wantsWordMatch(q: string, words: readonly string[]): boolean {
  if (words.length === 0) return false;
  if (words.length > 1) return true;
  return words[0] !== q.trim().toLowerCase() || matchStem(words[0]) !== words[0];
}

/**
 * SQL (alias `cr` for asset_creators) for the text a Creator is found by: the name (only the part
 * before the @ when the name is an email), the email's part before the @, and the linked person's
 * current display name (Review page fixes, item 11). The email's domain is never matched, so
 * "autumnlake" does not find every staff file.
 */
export const CREATOR_SEARCH_TEXT = `lower(
  case when strpos(cr.name, '@') > 0 then split_part(cr.name, '@', 1) else cr.name end
  || ' ' || coalesce(split_part(cr.email, '@', 1), '')
  || ' ' || coalesce(${CREATOR_USER_DISPLAY_SQL}, ''))`;
