/** One tag list with AI markers (batch 10-28, item 2): the pure rules. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { AI_TAG_LABEL, mergeTagLists, tagAddition, tagKey, tagRemoval } from "./tag-list-rules";

test("people's tags first, then AI tags, each word once", () => {
  assert.deepEqual(mergeTagLists(["garden", "Spring Event"], ["flower", "spring  event", "GARDEN", "person", "flower"]), [
    { name: "garden", ai: false },
    { name: "Spring Event", ai: false },
    { name: "flower", ai: true },
    { name: "person", ai: true },
  ]);
});

test("a word in both shows once, as a person's tag", () => {
  const items = mergeTagLists(["Flower"], ["flower"]);
  assert.deepEqual(items, [{ name: "Flower", ai: false }]);
});

test("empty and blank words are left out", () => {
  assert.deepEqual(mergeTagLists(["", "  "], [" ", "tree"]), [{ name: "tree", ai: true }]);
  assert.deepEqual(mergeTagLists([], []), []);
});

test("removing a word takes it out of every list it is in", () => {
  assert.deepEqual(tagRemoval("flower", ["Flower", "garden"], ["flower", "tree"]), { tags: ["garden"], aiTags: ["flower"] });
  // Only an AI tag: the descriptive tags are not saved again.
  assert.deepEqual(tagRemoval("tree", ["garden"], ["flower", "tree"]), { tags: null, aiTags: ["tree"] });
  // Only a person's tag: no AI tag is removed.
  assert.deepEqual(tagRemoval("garden", ["garden"], ["flower"]), { tags: [], aiTags: [] });
});

test("adding words follows the tag fields: commas split, case-insensitive duplicates skipped", () => {
  assert.deepEqual(tagAddition("new one, Garden , ", ["garden"]), ["garden", "new one"]);
  assert.equal(tagAddition("garden", ["Garden"]), null);
  assert.equal(tagAddition("  ", ["garden"]), null);
});

test("the AI symbol says Added by AI", () => {
  assert.equal(AI_TAG_LABEL, "Added by AI");
  assert.equal(tagKey("  Spring   Event "), "spring event");
});
