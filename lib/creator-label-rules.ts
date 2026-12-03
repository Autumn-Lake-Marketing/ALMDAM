/**
 * What a Creator filter key shows as on the Library's chips and Creator checkboxes. Pure.
 *
 * A key is the person's account email (or a Creator's email, or a typed name in lower case;
 * CREATOR_KEY_SQL in lib/creator-sql.ts), so showing the key would show an email. The Library keeps
 * every display name it has learned (from the server's first render, from each filter-count answer,
 * and from the names the server sends for the picked keys) and keeps showing it when a later search
 * matches none of that person's files. Only if no name was ever learned does it fall back, and then
 * to the part of an email before the @, never the whole email.
 */

export type CreatorNameMap = Readonly<Record<string, string>>;

export function creatorKeyLabel(key: string, names: CreatorNameMap): string {
  const known = names[key]?.trim();
  if (known) return known;
  const at = key.indexOf("@");
  return at > 0 ? key.slice(0, at) : key;
}

/**
 * Adds names from a filter-count answer (its Creator rows and its names for the picked keys) to the
 * names already known. Returns `known` itself when nothing new was learned, so React state does not
 * change for nothing.
 */
export function learnCreatorNames(
  known: CreatorNameMap,
  counts: { creator?: readonly { key: string; name: string }[] | null; creatorNames?: CreatorNameMap | null } | null,
): CreatorNameMap {
  if (!counts) return known;
  let next: Record<string, string> | null = null;
  const add = (key: string, name: string) => {
    const clean = name.trim();
    if (!key || !clean || known[key] === clean || next?.[key] === clean) return;
    next ??= { ...known };
    next[key] = clean;
  };
  for (const row of counts.creator ?? []) add(row.key, row.name);
  for (const [key, name] of Object.entries(counts.creatorNames ?? {})) add(key, name);
  return next ?? known;
}
