/**
 * SQL for Library keyword matching (alias `a` for assets). Pure: builds text and pushes parameters,
 * never runs anything. lib/assets.ts (which files match), lib/search-ranking-rules.ts (how well),
 * and lib/smart-search.ts (keyword candidates for smart search) all use it, so the three agree.
 *
 * A file matches the words when the whole text is found in its name, a facility, a tag, an AI tag,
 * its Branding kit, or a Creator (the phrase), or when every word (lib/search-words.ts) is found in
 * one of those on its own, or names the file's type ("photo", "pdf"). AI descriptions are never
 * part of this match.
 */

import { CREATOR_SEARCH_TEXT, fileTypeSql, fileTypeWord, matchStem, searchWords, wantsWordMatch } from "./search-words";

/** One word pushed as a parameter, with the SQL for "the file is of the type it names" (or null). */
export type WordParam = { sql: string; type: string | null };

/**
 * `field` (lowercase text) contains `t` (lowercase text). The same test as `position(t in field) > 0`
 * (the empty text is in every field), written as LIKE with `t`'s own %, _, and \\ escaped, so the
 * trigram indexes (20261113120000_search_trigram_indexes.sql) can find the rows instead of reading
 * every one.
 */
export function containsSql(field: string, t: string): string {
  return `${field} like ('%' || replace(replace(replace(${t}, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%')`;
}

function push(params: unknown[], value: unknown): string {
  params.push(value);
  return `$${params.length}`;
}

/** The words of `q` as parameters (lowercase already; plain plurals matched by their singular, matchStem). */
export function pushWords(q: string, params: unknown[]): WordParam[] {
  return searchWords(q).map((word) => {
    const type = fileTypeWord(word);
    return { sql: push(params, matchStem(word)), type: type ? fileTypeSql(type) : null };
  });
}

/** A Creator of the file is found by `t` (lowercase text). */
export function creatorMatchSql(t: string): string {
  return `exists (
        select 1 from asset_library.asset_creators cr
         where cr.asset_id = a.id and ${containsSql(CREATOR_SEARCH_TEXT, t)}
      )`;
}

/** A tag (not an AI tag) of the file contains `t` (lowercase text). */
function tagContainsSql(t: string): string {
  return `exists (
        select 1 from asset_library.asset_descriptive_tags adt
          join asset_library.descriptive_tags t on t.id = adt.descriptive_tag_id
         where adt.asset_id = a.id and ${containsSql("lower(t.name)", t)}
      )`;
}

/** `t` (lowercase text) is found in any field the Library searches. */
export function anyFieldSql(t: string): string {
  return `(
      ${containsSql("lower(a.filename)", t)}
      or exists (
        select 1
          from asset_library.asset_facilities af
          join asset_library.facilities f on f.id = af.facility_id
         where af.asset_id = a.id
           and ${containsSql("lower(f.name)", t)}
      )
      or ${tagContainsSql(t)}
      or exists (
        select 1
          from asset_library.asset_ai_tags aat
          join asset_library.ai_tags t on t.id = aat.ai_tag_id
         where aat.asset_id = a.id
           and ${containsSql("lower(t.name)", t)}
      )
      or exists (
        select 1
          from asset_library.core_kit_variants v
          join asset_library.core_kits k on k.id = v.kit_id
         where v.asset_id = a.id
           and (
             ${containsSql("lower(k.name)", t)}
             or ${containsSql("lower(coalesce(k.description, ''))", t)}
           )
      )
      or ${creatorMatchSql(t)}
    )`;
}

/** The word names what the file is: its name or a tag contains it, or it names the file's type. */
function typeWordSql(word: WordParam): string {
  return `(${containsSql("lower(a.filename)", word.sql)} or ${tagContainsSql(word.sql)}${word.type ? ` or ${word.type}` : ""})`;
}

/**
 * Which files the words find: the phrase anywhere, or (for several words) every word somewhere.
 * Pushes the phrase and the words onto `params`. Empty text matches nothing extra (returns null).
 */
export function keywordMatchSql(q: string, params: unknown[]): string | null {
  const text = q.trim();
  if (!text) return null;
  const phrase = `lower(${push(params, text)})`;
  const conditions = [anyFieldSql(phrase)];
  if (wantsWordMatch(text, searchWords(text))) {
    const words = pushWords(text, params);
    conditions.push(`(${words.map((word) => `(${anyFieldSql(word.sql)}${word.type ? ` or ${word.type}` : ""})`).join(" and ")})`);
  }
  return conditions.length === 1 ? conditions[0] : `(${conditions.join(" or ")})`;
}

/**
 * Creator plus type (item 5): the search has at least two words, every word is either a Creator's
 * name or something the file is (its name, a tag, or its type), and at least one of each. "flyer
 * Joe made" finds Joe's flyers this way. Null when the words cannot make that match.
 */
export function creatorTypeSql(words: readonly WordParam[]): string | null {
  if (words.length < 2) return null;
  const each = words.map((word) => `(${creatorMatchSql(word.sql)} or ${typeWordSql(word)})`).join(" and ");
  const someCreator = words.map((word) => creatorMatchSql(word.sql)).join(" or ");
  const someType = words.map((word) => typeWordSql(word)).join(" or ");
  return `(${each} and (${someCreator}) and (${someType}))`;
}

/** Every word is found in the file's name or tags (or names its type). Null for fewer than two words. */
export function allWordsNameTagSql(words: readonly WordParam[]): string | null {
  if (words.length < 2) return null;
  return `(${words.map((word) => typeWordSql(word)).join(" and ")})`;
}
