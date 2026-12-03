/**
 * Search suggestions (S3). Pure: no database or network. lib/search-suggest.ts gathers the
 * candidates; these rules match, clean, merge, and rank them.
 *
 * A suggestion is a text completion of what was typed (never a thumbnail), at most three, drawn
 * from one mix (decided Oct 25, 2026): this person's own recent searches, searches popular across
 * the team, and the names, tags, and creators of files this person can open. Each one says which it
 * is (SUGGESTION_KIND_LABEL), so the mix is visible in the strip. At most RECENT_IN_MIX_MAX of the
 * three are the person's own recent searches while real matches remain (balanceRecents), and only
 * recent searches worth repeating are used (cleanRecents: no one- or two-letter searches, no
 * gibberish, no half-typed words, no duplicates, nothing that found nothing). With nothing typed,
 * focusing the bar shows up to RECENT_LIMIT of those recent searches on their own.
 * Order: how well it matches the typed words, then this person's own searches, then how many
 * people search it (or how many files carry it), then whether it belongs to this person's
 * facility (their profile facility, else the one they work with most). Someone new has no own
 * searches, so facility and popularity decide.
 *
 * Where candidates come from, and why each is safe to show (privacy):
 *   own     This person's own past searches. Only ever shown back to the same person.
 *   shared  Other people's searches, only when SHARED_QUERY_MIN_PEOPLE different people ran the
 *           exact same words, never counting a search made with Restricted included or one that
 *           found nothing, and only after the server checks the words still find something this
 *           person may open (approved Library files by name, tag, AI tag, or facility; Branding
 *           for Viewers and up; collections for Approvers and up). AI descriptions never count
 *           toward that check. Nothing about who searched is returned, only the words.
 *   vocab   Words already visible to this person: file names (without the extension), tags,
 *           AI tags, and Creator names (as the file page shows them; never an email, never names
 *           ALMDAM writes itself such as Branding import) of approved Library files, facility names
 *           that have approved files, Branding names for Viewers and up, and collection names for
 *           people who can view Collections. Approved Library files open for everyone who can
 *           browse, so a file name never points at something this person cannot open. AI
 *           descriptions are never a source.
 */

export const SUGGESTION_LIMIT = 3;
/** Other people's words are suggested only once this many different people searched them. */
export const SHARED_QUERY_MIN_PEOPLE = 3;
/** Longest text a suggestion request reads or returns. */
export const SUGGEST_QUERY_MAX = 80;
/** Searches closer together than this, where one extends or trims the other, are one typing burst. */
export const TYPING_BURST_MS = 4000;
/** Days of search history used for suggestions. */
export const SUGGEST_HISTORY_DAYS = 180;
/** Recent searches shown on their own when the bar is focused with nothing typed. */
export const RECENT_LIMIT = 3;
/** At most this many of the three suggestions are the person's own recent searches, while other matches remain. */
export const RECENT_IN_MIX_MAX = 2;

export type SuggestionWeights = {
  /** How well it completes what was typed (0..1). */
  match: number;
  /** This person's own past searches of it. */
  own: number;
  /** People searching it, or files carrying it. */
  popularity: number;
  /** It belongs to the facility this person works with most. */
  facility: number;
};

export const DEFAULT_SUGGESTION_WEIGHTS: Readonly<SuggestionWeights> = Object.freeze({
  match: 1,
  own: 0.3,
  popularity: 0.15,
  facility: 0.08,
});

/** Match tiers: the whole suggestion starts with the words; a word in it does; each typed word starts a word in order; it only contains them. */
export const MATCH_TIERS = Object.freeze({ prefix: 1, wordPrefix: 0.75, allWords: 0.6, contains: 0.3 });
/** "contains" matches only count once this much has been typed. */
const CONTAINS_MIN = 3;

export function normalizeSuggestText(value: string): string {
  return value.normalize("NFKC").trim().toLowerCase().replace(/\s+/g, " ").slice(0, SUGGEST_QUERY_MAX);
}

/** Display form: trimmed, single spaces, original letter case. */
export function tidySuggestText(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").slice(0, SUGGEST_QUERY_MAX);
}

function words(value: string): string[] {
  return value.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
}

/**
 * 0 when `candidate` does not complete `typed`; otherwise a MATCH_TIERS value. A candidate equal
 * to what was typed is not a completion (0).
 */
export function matchScore(typed: string, candidate: string): number {
  const t = normalizeSuggestText(typed);
  const c = normalizeSuggestText(candidate);
  if (!t || !c || c === t) return 0;
  if (c.startsWith(t)) return MATCH_TIERS.prefix;
  const cWords = words(c);
  const tWords = words(t);
  if (tWords.length === 0) return 0;
  if (tWords.length === 1 && cWords.some((word) => word.startsWith(tWords[0]))) return MATCH_TIERS.wordPrefix;
  if (tWords.length > 1) {
    let at = 0;
    let ok = true;
    for (const tw of tWords) {
      const index = cWords.findIndex((word, i) => i >= at && word.startsWith(tw));
      if (index < 0) {
        ok = false;
        break;
      }
      at = index + 1;
    }
    if (ok) return MATCH_TIERS.allWords;
  }
  if (t.length >= CONTAINS_MIN && c.includes(t)) return MATCH_TIERS.contains;
  return 0;
}

export type HistoryEvent = { query: string; at: number };

/**
 * The Library searches as you type, so history holds every pause: "sun", "sunfl", "sunflower".
 * Keep only the searches someone settled on: drop one when the next search in the same burst
 * (within TYPING_BURST_MS) extends it or trims it. Events must be one person's, oldest first.
 * The SQL in lib/search-suggest.ts applies the same rule to everyone's history.
 */
export function settledQueries<T extends HistoryEvent>(events: readonly T[]): T[] {
  const out: T[] = [];
  for (let i = 0; i < events.length; i += 1) {
    const current = events[i];
    const q = normalizeSuggestText(current.query);
    if (!q) continue;
    const next = events[i + 1];
    if (next) {
      const n = normalizeSuggestText(next.query);
      const quick = next.at - current.at < TYPING_BURST_MS;
      if (quick && n && n !== q && (n.startsWith(q) || q.startsWith(n))) continue;
    }
    out.push(current);
  }
  return out;
}

export type CandidateSource = "own" | "shared" | "vocab";

/** What a vocabulary word is: a file name, a tag (or AI tag), a Creator, a facility, a Branding name, or a collection. */
export type VocabKind = "name" | "tag" | "creator" | "facility" | "branding" | "collection";

/** What a suggestion is, as shown beside it: this person's own search, a popular one, or a visible word. */
export type SuggestionKind = "recent" | "popular" | VocabKind;

export const SUGGESTION_KIND_LABEL: Record<SuggestionKind, string> = {
  recent: "Your recent search",
  popular: "Popular search",
  name: "File name",
  tag: "Tag",
  creator: "Creator",
  facility: "Facility",
  branding: "Branding",
  collection: "Collection",
};

export function isSuggestionKind(value: unknown): value is SuggestionKind {
  return typeof value === "string" && value in SUGGESTION_KIND_LABEL;
}

/**
 * A file name as a suggestion: the name without its extension, underscores and dashes read as
 * spaces ("west_hartford-lobby.JPG" → "west hartford lobby"). Null when nothing is left or it has
 * no letter (a camera number such as "IMG_0042" stays, "0042.jpg" does not).
 */
export function fileNameSuggestion(filename: string): string | null {
  const stem = filename.replace(/\.[A-Za-z0-9]{1,5}$/, "");
  const text = tidySuggestText(stem.replace(/[_-]+/g, " "));
  if (text.length < 2 || !/\p{L}/u.test(text)) return null;
  return text;
}

export type SuggestCandidate = {
  text: string;
  source: CandidateSource;
  /** For vocabulary words: what it is. */
  kind?: VocabKind;
  /** Times this person settled on it (own). */
  own?: number;
  /** Different people who searched it (shared), or files that carry it (vocab). */
  popularity?: number;
  /** 0..1: how much it belongs to the facility this person works with most. */
  facility?: number;
};

export type RankedSuggestion = {
  text: string;
  score: number;
  /** Own search first, then popular, then what the visible word is. */
  kind: SuggestionKind;
  /** Only other people's words: the server must check they still find something for this person. */
  needsCheck: boolean;
};

/** A word that is several things at once is labelled by the first of these it is. */
const VOCAB_KIND_ORDER: Record<VocabKind, number> = { facility: 0, branding: 1, collection: 2, creator: 3, tag: 4, name: 5 };

/** Own searches: half-way to full weight at this many. */
const OWN_HALF = 2;
/** People searching the same words: half-way at this many. */
const PEOPLE_HALF = 5;
/** Files carrying a tag or facility: half-way at this many. */
const FILES_HALF = 20;

/**
 * Merges candidates with the same words (a tag someone also searched counts both ways), keeps
 * completions only, and ranks them. The result is longer than SUGGESTION_LIMIT on purpose: the
 * server drops `needsCheck` ones that find nothing for this person, then takes the first three.
 */
export function rankSuggestions(
  typed: string,
  candidates: readonly SuggestCandidate[],
  weights: SuggestionWeights = DEFAULT_SUGGESTION_WEIGHTS,
): RankedSuggestion[] {
  type Merged = {
    text: string;
    textFrom: CandidateSource;
    match: number;
    own: number;
    people: number;
    files: number;
    facility: number;
    sources: Set<CandidateSource>;
    vocabKind: VocabKind | null;
  };
  const merged = new Map<string, Merged>();
  const rankOf: Record<CandidateSource, number> = { vocab: 0, own: 1, shared: 2 };
  for (const candidate of candidates) {
    const text = tidySuggestText(candidate.text);
    const key = normalizeSuggestText(text);
    if (!key) continue;
    const match = matchScore(typed, key);
    if (match <= 0) continue;
    const row =
      merged.get(key) ??
      ({ text, textFrom: candidate.source, match, own: 0, people: 0, files: 0, facility: 0, sources: new Set(), vocabKind: null } as Merged);
    // A vocabulary word keeps its own letter case ("Alice Manor"); searches are often lowercase.
    if (rankOf[candidate.source] < rankOf[row.textFrom]) {
      row.text = text;
      row.textFrom = candidate.source;
    }
    row.sources.add(candidate.source);
    if (candidate.source === "vocab" && candidate.kind && (!row.vocabKind || VOCAB_KIND_ORDER[candidate.kind] < VOCAB_KIND_ORDER[row.vocabKind])) {
      row.vocabKind = candidate.kind;
    }
    const amount = Math.max(0, candidate.popularity ?? 0);
    if (candidate.source === "own") row.own += Math.max(0, candidate.own ?? 0);
    else if (candidate.source === "shared") row.people = Math.max(row.people, amount);
    else row.files = Math.max(row.files, amount);
    row.facility = Math.max(row.facility, Math.min(1, Math.max(0, candidate.facility ?? 0)));
    merged.set(key, row);
  }
  return [...merged.values()]
    .map((row) => {
      const own = row.own / (row.own + OWN_HALF);
      const popularity = Math.max(row.people / (row.people + PEOPLE_HALF), row.files / (row.files + FILES_HALF));
      const score =
        weights.match * row.match + weights.own * own + weights.popularity * popularity + weights.facility * row.facility;
      const needsCheck = !row.sources.has("own") && !row.sources.has("vocab");
      const kind: SuggestionKind = row.sources.has("own")
        ? "recent"
        : row.sources.has("shared")
          ? "popular"
          : (row.vocabKind ?? "tag");
      return { text: row.text, score: Math.round(score * 1e6) / 1e6, kind, needsCheck };
    })
    .sort((a, b) => b.score - a.score || a.text.length - b.text.length || a.text.localeCompare(b.text));
}

// ---------------------------------------------------------------------------------------------
// Recent searches worth showing again (item 3, Oct 26, 2026)
// ---------------------------------------------------------------------------------------------

/** Keyboard rows, so mashed keys ("asdfg", "lkjhg") read as gibberish. */
const KEY_ROWS = ["qwertyuiop", "asdfghjkl", "zxcvbnm", "1234567890"];
const VOWELS = /[aeiouy\u00e0-\u00ff]/;

function keyboardRun(word: string, length: number): boolean {
  for (let i = 0; i + length <= word.length; i += 1) {
    const piece = word.slice(i, i + length);
    const reversed = [...piece].reverse().join("");
    if (KEY_ROWS.some((row) => row.includes(piece) || row.includes(reversed))) return true;
  }
  return false;
}

/**
 * Whether one word looks like mashed keys rather than something to search for: the same letter
 * four times running ("aaaa"), a run of keys along one keyboard row (the whole word for four or five
 * letters, such as "asdf"; five in a row anywhere in a longer one, such as "dfghjk"), five or more
 * letters with no vowel ("sdfgh"), or six consonants in a row. Real words such as "property" or
 * "strengths" pass.
 */
export function looksLikeGibberishWord(raw: string): boolean {
  const word = raw.toLowerCase();
  if (!/\p{L}/u.test(word)) return false;
  if (/(.)\1{3,}/u.test(word)) return true;
  if (word.length >= 4 && word.length <= 5 && /^[a-z0-9]+$/.test(word) && keyboardRun(word, word.length)) return true;
  if (word.length >= 6 && keyboardRun(word, 5)) return true;
  if (word.length >= 5 && /^[a-z]+$/.test(word) && !VOWELS.test(word)) return true;
  if (/[b-df-hj-np-tv-xz]{6,}/.test(word)) return true;
  return false;
}

/** Whether a whole search looks like mashed keys: any of its words does. */
export function looksLikeGibberish(text: string): boolean {
  return words(normalizeSuggestText(text)).some(looksLikeGibberishWord);
}

/**
 * Whether a recent search is worth showing again: at least three characters, a word of at least
 * three letters or digits, a letter somewhere, and not gibberish.
 */
export function isUsefulRecent(text: string): boolean {
  const t = normalizeSuggestText(text);
  if (t.length < 3 || !/\p{L}/u.test(t)) return false;
  if (!words(t).some((word) => word.length >= 3)) return false;
  return !looksLikeGibberish(t);
}

/** Two searches that differ only in case, spacing, punctuation, or a plain plural are one search. */
export function recentKey(text: string): string {
  return words(normalizeSuggestText(text))
    .map((word) => (word.length > 3 && word.endsWith("s") && !word.endsWith("ss") ? word.slice(0, -1) : word))
    .join(" ");
}

export type RecentEvent = HistoryEvent & {
  /** How many results the search found (search_events.result_count); null when not recorded. */
  results?: number | null;
};

export type CleanRecent = { text: string; count: number; at: number };

/**
 * One person's recent searches worth showing again, newest first. Events are that person's, oldest
 * first. In order: typing pauses go (settledQueries); searches that are the same search (recentKey)
 * merge, keeping the newest wording; one- and two-letter searches and gibberish go
 * (isUsefulRecent); a search whose latest run found nothing goes; and a search that is the start of
 * another of theirs, cut mid-word ("sunfl" when they also searched "sunflower"), goes as half-typed.
 */
export function cleanRecents(events: readonly RecentEvent[]): CleanRecent[] {
  const merged = new Map<string, CleanRecent & { results: number | null }>();
  for (const event of settledQueries(events)) {
    const key = recentKey(event.query);
    if (!key) continue;
    const entry = merged.get(key) ?? { text: "", count: 0, at: 0, results: null };
    entry.count += 1;
    if (event.at >= entry.at) {
      entry.at = event.at;
      entry.text = tidySuggestText(event.query);
      entry.results = event.results ?? null;
    }
    merged.set(key, entry);
  }
  const useful = [...merged.values()].filter((entry) => isUsefulRecent(entry.text) && entry.results !== 0);
  const norms = useful.map((entry) => normalizeSuggestText(entry.text));
  return useful
    .filter((entry, index) => {
      const mine = norms[index];
      return !norms.some((other, j) => j !== index && other.length > mine.length && other.startsWith(mine) && /[\p{L}\p{N}]/u.test(other[mine.length]));
    })
    .sort((a, b) => b.at - a.at || a.text.localeCompare(b.text))
    .map(({ text, count, at }) => ({ text, count, at }));
}

/**
 * The final pick from ranked suggestions: at most `limit`, of which at most `maxRecent` are the
 * person's own recent searches, as long as other matches (file names, tags, creators, facilities,
 * popular searches) are left to fill the rest. When nothing else matches, recent searches fill it.
 * Keeps the ranked order.
 */
export function balanceRecents<T extends { kind: SuggestionKind }>(
  ranked: readonly T[],
  limit: number = SUGGESTION_LIMIT,
  maxRecent: number = RECENT_IN_MIX_MAX,
): T[] {
  const others = ranked.filter((row) => row.kind !== "recent");
  const recents = ranked.filter((row) => row.kind === "recent");
  const recentTake = Math.max(Math.min(maxRecent, recents.length), limit - others.length);
  const keep = new Set<T>([...recents.slice(0, recentTake), ...others.slice(0, limit - Math.min(recentTake, recents.length))]);
  return ranked.filter((row) => keep.has(row)).slice(0, limit);
}

/** What a suggestion request may ask about: trimmed, at most SUGGEST_QUERY_MAX, at least one letter or digit. */
export function parseSuggestQuery(value: string | null | undefined): string | null {
  const text = tidySuggestText(value ?? "");
  if (!text || !/[\p{L}\p{N}]/u.test(text)) return null;
  return text;
}

/** Words that mean "Branding" in a search (S9): "logo" finds every Branding logo. */
export const BRANDING_WORDS = Object.freeze(["logo", "logos", "branding", "brand"]);
/** A typed word counts as one of BRANDING_WORDS from this many letters ("log", "bran"). */
export const BRANDING_WORD_MIN = 3;

/**
 * The words of a search for Branding and collection matching: lowercase, distinct, at most six,
 * each at most 40 characters. Every word must match for a card to show.
 */
export function searchTokens(q: string): string[] {
  const out: string[] = [];
  for (const word of normalizeSuggestText(q).split(" ")) {
    const token = word.slice(0, 40);
    if (token && !out.includes(token)) out.push(token);
    if (out.length >= 6) break;
  }
  return out;
}
