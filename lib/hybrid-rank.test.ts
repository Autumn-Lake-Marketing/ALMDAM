import assert from "node:assert/strict";
import test from "node:test";
import {
  EXACT_KEYWORD_BOOST,
  fuseRankings,
  shouldUseSmartSearch,
  SMART_MIN_SIMILARITY,
  vectorOnlyIds,
} from "./hybrid-rank";

test("fuseRankings dedupes, orders by fused score, and drops weak vectors", () => {
  const ids = fuseRankings(["a", "a", "b"], [
    { assetId: "b", similarity: 0.9 },
    { assetId: "c", similarity: 0.2 },
    { assetId: "d", similarity: 0.8 },
  ], { minSimilarity: SMART_MIN_SIMILARITY });
  assert.equal(ids.includes("c"), false);
  assert.equal(ids[0], "b");
  assert.ok(ids.includes("a"));
  assert.ok(ids.includes("d"));
});

test("an empty vector list keeps keyword order", () => {
  assert.deepEqual(fuseRankings(["a", "b", "c"], []), ["a", "b", "c"]);
});

test("an exact keyword hit stays above a dual non-exact hit", () => {
  const exact = fuseRankings(["exact"], [{ assetId: "both", similarity: 0.99 }], {
    exactIds: ["exact"],
    minSimilarity: 0,
  });
  const both = fuseRankings(["both"], [{ assetId: "both", similarity: 0.99 }], { minSimilarity: 0 });
  assert.equal(exact[0], "exact");
  assert.ok(EXACT_KEYWORD_BOOST > 1 / 61 + 1 / 62 - 1 / 61);
  assert.equal(both[0], "both");
});

test("vector-only ids exclude keyword hits", () => {
  assert.deepEqual(
    vectorOnlyIds(["a"], [{ assetId: "a", similarity: 0.9 }, { assetId: "b", similarity: 0.4 }], 0.3),
    ["b"],
  );
});

test("smart search stays off for short queries, a pause, or no embeddings", () => {
  assert.equal(shouldUseSmartSearch({ enabled: true, query: "ab", paused: false, hasEmbeddings: true }), false);
  assert.equal(shouldUseSmartSearch({ enabled: true, query: "ada", paused: true, hasEmbeddings: true }), false);
  assert.equal(shouldUseSmartSearch({ enabled: true, query: "ada", paused: false, hasEmbeddings: false }), false);
  assert.equal(shouldUseSmartSearch({ enabled: false, query: "ada", paused: false, hasEmbeddings: true }), false);
  assert.equal(shouldUseSmartSearch({ enabled: true, query: "ada", paused: false, hasEmbeddings: true }), true);
});
