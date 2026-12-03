import assert from "node:assert/strict";
import test from "node:test";
import {
  MATCH_TIERS,
  RECENT_IN_MIX_MAX,
  RECENT_LIMIT,
  SUGGESTION_KIND_LABEL,
  SUGGESTION_LIMIT,
  TYPING_BURST_MS,
  balanceRecents,
  cleanRecents,
  isUsefulRecent,
  looksLikeGibberish,
  matchScore,
  parseSuggestQuery,
  rankSuggestions,
  searchTokens,
  settledQueries,
} from "./search-suggest-rules";

test("S3: suggestions complete what was typed", () => {
  assert.equal(matchScore("gar", "Garden party"), MATCH_TIERS.prefix);
  assert.equal(matchScore("par", "Garden party"), MATCH_TIERS.wordPrefix);
  assert.equal(matchScore("ga pa", "Garden party"), MATCH_TIERS.allWords);
  assert.equal(matchScore("rden", "Garden party"), MATCH_TIERS.contains);
  assert.equal(matchScore("rd", "Garden party"), 0, "two letters mid-word are not a completion");
  assert.equal(matchScore("garden party", "Garden Party"), 0, "the same words are not a suggestion");
  assert.equal(matchScore("pool", "Garden party"), 0);
  assert.equal(matchScore("  GAR  ", "garden"), MATCH_TIERS.prefix);
});

test("S3: rank by match, then own searches, then popularity, then facility", () => {
  const typed = "gar";
  const ranked = rankSuggestions(typed, [
    { text: "Garden", source: "vocab", popularity: 5 },
    { text: "Garden party", source: "own", own: 4 },
    { text: "Spring garden", source: "vocab", popularity: 500 },
    { text: "garage", source: "shared", popularity: 9 },
  ]);
  assert.deepEqual(
    ranked.map((row) => row.text),
    ["Garden party", "garage", "Garden", "Spring garden"],
  );
  // A word prefix (tier 2) with huge popularity stays behind full-prefix matches.
  assert.equal(ranked.at(-1)?.text, "Spring garden");
});

test("S3: a new person (no own searches) falls back to popularity and facility", () => {
  const ranked = rankSuggestions("be", [
    { text: "Beach day", source: "vocab", popularity: 3, facility: 0 },
    { text: "Bedford", source: "vocab", popularity: 3, facility: 1 },
    { text: "Bench", source: "vocab", popularity: 40, facility: 0 },
  ]);
  assert.deepEqual(ranked.map((row) => row.text), ["Bench", "Bedford", "Beach day"]);
});

test("S3 privacy: only other people's words need the access check", () => {
  const ranked = rankSuggestions("sun", [
    { text: "sunflower", source: "shared", popularity: 4 },
    { text: "Sunset", source: "vocab", popularity: 2 },
    { text: "sunroom", source: "own", own: 1 },
    { text: "Sunroom", source: "shared", popularity: 6 },
  ]);
  const byText = new Map(ranked.map((row) => [row.text, row.needsCheck]));
  assert.equal(byText.get("sunflower"), true, "someone else's words are checked");
  assert.equal(byText.get("Sunset"), false, "a tag this person can see is not");
  assert.equal(byText.get("sunroom"), false, "words this person searched are theirs");
  assert.equal(ranked.length, 3, "same words from two sources merge");
});

test("S3: vocabulary keeps its own letter case when searches typed it in lowercase", () => {
  const ranked = rankSuggestions("ali", [
    { text: "alice manor", source: "shared", popularity: 5 },
    { text: "Alice Manor", source: "vocab", popularity: 12 },
  ]);
  assert.deepEqual(ranked.map((row) => row.text), ["Alice Manor"]);
});

test("typing bursts collapse to the search someone settled on", () => {
  const t0 = 1_000_000;
  const events = [
    { query: "s", at: t0 },
    { query: "sun", at: t0 + 300 },
    { query: "sunflo", at: t0 + 700 },
    { query: "sunflower", at: t0 + 1100 },
    { query: "garden", at: t0 + 30_000 },
    { query: "garde", at: t0 + 30_400 },
    { query: "gard", at: t0 + 30_800 },
    { query: "lobby", at: t0 + 31_200 },
    { query: "lobby piano", at: t0 + 31_200 + TYPING_BURST_MS + 1 },
  ];
  assert.deepEqual(
    settledQueries(events).map((event) => event.query),
    ["sunflower", "gard", "lobby", "lobby piano"],
  );
});

test("search words: lowercase, distinct, at most six", () => {
  assert.deepEqual(searchTokens("  Alice  MANOR alice logo "), ["alice", "manor", "logo"]);
  assert.equal(searchTokens("a b c d e f g h").length, 6);
  assert.deepEqual(searchTokens("   "), []);
});

test("suggestion requests need a letter or digit and are capped", () => {
  assert.equal(parseSuggestQuery("  "), null);
  assert.equal(parseSuggestQuery("!!"), null);
  assert.equal(parseSuggestQuery(" Garden   party "), "Garden party");
  assert.equal(parseSuggestQuery("x".repeat(200))?.length, 80);
  assert.equal(SUGGESTION_LIMIT, 3);
});

test("recent searches: one- and two-letter searches and gibberish are not worth showing again", () => {
  for (const junk of ["a", "tv", "ab", "a b", "asdf", "qwerty", "lkjhg", "sdfgh", "aaaa", "zzzzzz", "dfghjk", "1234", "!!!", "garden asdfgh", "xcvbnm"]) {
    assert.equal(isUsefulRecent(junk), false, junk);
  }
  for (const real of ["garden", "flyer Joe made", "Alice Manor logo", "property", "strengths", "HVAC", "BBQ party", "rhythm", "2025 gala", "St. Mary's"]) {
    assert.equal(isUsefulRecent(real), true, real);
    assert.equal(looksLikeGibberish(real), false, real);
  }
});

test("recent searches: typing pauses, half-typed words, duplicates, and searches that found nothing go; newest first", () => {
  const at = (s: number) => Date.UTC(2026, 9, 20) + s * 1000;
  const recents = cleanRecents([
    { query: "sun", at: at(0), results: 4 },
    { query: "sunfl", at: at(1), results: 2 },
    { query: "sunflower", at: at(2), results: 2 }, // the burst settles here
    { query: "garden", at: at(100), results: 12 },
    { query: "Garden", at: at(200), results: 12 },
    { query: "flyers", at: at(300), results: 3 },
    { query: "flyer", at: at(400), results: 3 }, // same search as "flyers"
    { query: "zebra crossing", at: at(500), results: 0 }, // found nothing
    { query: "asdfg", at: at(600), results: 7 },
    { query: "tv", at: at(700), results: 9 },
    { query: "lobb", at: at(800), results: 1 }, // half-typed: they also searched "lobby"
    { query: "lobby", at: at(900), results: 5 },
    { query: "holiday", at: at(1000), results: 0 },
    { query: "holiday party", at: at(1100), results: 8 },
  ]);
  assert.deepEqual(
    recents.map((row) => row.text),
    ["holiday party", "lobby", "flyer", "Garden", "sunflower"],
  );
  assert.equal(recents.find((row) => row.text === "Garden")?.count, 2, "the same search twice counts twice");
  assert.equal(recents.find((row) => row.text === "flyer")?.count, 2);
});

test("a search whose latest run found something is kept even if an older run found nothing", () => {
  const recents = cleanRecents([
    { query: "spring gala", at: 1, results: 0 },
    { query: "spring gala", at: 1_000_000, results: 6 },
  ]);
  assert.deepEqual(recents.map((row) => row.text), ["spring gala"]);
});

test("suggestions keep at most two recent searches while real matches remain; recents fill an empty mix", () => {
  assert.equal(RECENT_IN_MIX_MAX, 2);
  assert.equal(RECENT_LIMIT, 3);
  type Row = { text: string; kind: "recent" | "name" | "tag" | "creator" | "popular" };
  const ranked: Row[] = [
    { text: "garden party", kind: "recent" },
    { text: "garden tour", kind: "recent" },
    { text: "garden club", kind: "recent" },
    { text: "garden beds", kind: "name" },
    { text: "gardening", kind: "tag" },
  ];
  assert.deepEqual(balanceRecents(ranked).map((row) => row.text), ["garden party", "garden tour", "garden beds"]);
  assert.deepEqual(balanceRecents(ranked.slice(0, 3)).map((row) => row.text), ["garden party", "garden tour", "garden club"]);
  assert.deepEqual(balanceRecents(ranked.slice(3)).map((row) => row.text), ["garden beds", "gardening"]);
  assert.equal(balanceRecents(ranked).length, SUGGESTION_LIMIT);
});

test("creators are a labelled suggestion source", () => {
  assert.equal(SUGGESTION_KIND_LABEL.creator, "Creator");
});
