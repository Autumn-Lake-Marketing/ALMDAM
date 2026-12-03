import assert from "node:assert/strict";
import test from "node:test";
import { buildEmbeddingText, embeddingContentHash, takenLine } from "./embedding-text";

const base = {
  filename: "summer_picnic.jpg",
  mimeType: "image/jpeg",
  facilityNames: ["Autumn Lake"],
  descriptiveTags: ["picnic"],
  aiTags: ["outdoor"],
  description: "A picnic",
  keywords: ["grass"],
  visibleText: "Welcome Ada",
  capturedAt: "2025-07-04T15:00:00.000Z",
};

test("embedding text is stable and labels the fields", () => {
  const text = buildEmbeddingText(base);
  assert.match(text, /^Title: summer picnic/);
  assert.match(text, /Type: image \(jpeg\)/);
  assert.match(text, /Facilities: Autumn Lake/);
  assert.match(text, /Text in image: Welcome Ada/);
  assert.match(text, /Taken: July 2025 \(summer\)/);
  assert.equal(buildEmbeddingText(base), text);
});

test("review severity omits visible text", () => {
  const text = buildEmbeddingText({ ...base, phiSeverity: "review" });
  assert.equal(text.includes("Text in image"), false);
  assert.match(text, /Description: A picnic/);
});

test("hash changes with model or text and stays stable", () => {
  const text = buildEmbeddingText(base);
  const hash = embeddingContentHash("openai/text-embedding-3-small", text);
  assert.equal(embeddingContentHash("openai/text-embedding-3-small", text), hash);
  assert.notEqual(embeddingContentHash("other/model", text), hash);
});

test("taken line uses UTC northern seasons and skips a missing date", () => {
  assert.equal(takenLine("2025-01-15T00:00:00.000Z"), "Taken: January 2025 (winter)");
  assert.equal(takenLine("2025-04-01T00:00:00.000Z"), "Taken: April 2025 (spring)");
  assert.equal(takenLine("2025-10-01T00:00:00.000Z"), "Taken: October 2025 (fall)");
  assert.equal(takenLine(null), null);
  assert.equal(takenLine("not-a-date"), null);
});
