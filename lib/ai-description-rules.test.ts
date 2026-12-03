import assert from "node:assert/strict";
import test from "node:test";
import { aiNoteForRole, canSeeAiDescription } from "./ai-description-rules";
import { accessFor, can } from "./access-grant-rules";
import { buildEmbeddingText } from "./embedding-text";

test("Approvers and Admins see the AI description by default; nobody below them does (item 3)", () => {
  assert.equal(canSeeAiDescription("admin"), true);
  assert.equal(canSeeAiDescription("approver"), true);
  for (const role of ["contributor", "viewer", "guest"] as const) assert.equal(canSeeAiDescription(role), false, role);
});

test("an Approver with the Review queue sees it without a grant; a removal still takes it away", () => {
  const approver = accessFor("approver", []);
  assert.ok(can(approver, "review_queue"));
  assert.equal(canSeeAiDescription(approver), true);
  assert.equal(canSeeAiDescription(accessFor("admin", [{ capability: "ai_description", effect: "remove" }])), false);
  assert.equal(canSeeAiDescription(accessFor("approver", [{ capability: "ai_description", effect: "remove" }])), false);
  assert.equal(canSeeAiDescription(accessFor("viewer", [])), false);
  assert.equal(canSeeAiDescription(accessFor("viewer", [{ capability: "ai_description", effect: "add" }])), true);
  // Being asked to review one file does not show descriptions (it is not the Review queue).
  assert.equal(canSeeAiDescription({ ...accessFor("contributor", []), reviewFiles: ["a1"] }), false);
});

test("everyone below Approver gets the note without the description", () => {
  const note = { taggedBy: "Tagged by ALMDAM (Claude Haiku)", description: "A nurse hands a resident a sunflower." };
  assert.deepEqual(aiNoteForRole(note, "admin"), note);
  assert.deepEqual(aiNoteForRole(note, "approver"), note);
  for (const role of ["contributor", "viewer", "guest"] as const) {
    assert.deepEqual(aiNoteForRole(note, role), { taggedBy: note.taggedBy, description: null }, role);
  }
});

test("the description still feeds search: it is part of every file's embedding text", () => {
  const text = buildEmbeddingText({
    filename: "garden.jpg",
    mimeType: "image/jpeg",
    description: "A nurse hands a resident a sunflower in the courtyard.",
  });
  assert.match(text, /sunflower in the courtyard/);
});

// Nov 10, 2026: somewhat longer, more concrete descriptions so search covers more.

test("the reading asks for 2 to 4 concrete sentences with the details people search for", async () => {
  const { ANALYSIS_PROMPT } = await import("./ai-analysis-rules");
  const line = ANALYSIS_PROMPT.split("\n").find((l) => l.startsWith("description:")) ?? "";
  assert.match(line, /^description: 2 to 4 sentences \(about 50 to 110 words\) for search/);
  for (const detail of [
    "how many people",
    "what they are doing",
    "type of place",
    "indoor or outdoor",
    "event or occasion",
    "notable objects",
    "clothing",
    "brand colors",
    "signs, banners, logos",
    "the mood",
    "the shot (wide, group shot, close-up",
  ]) {
    assert.ok(line.includes(detail), detail);
  }
  // Never names, identity, or sensitive attributes; visible text never quotes a name, number, or date.
  assert.match(line, /No names\./);
  assert.match(line, /Never guess who someone is, or anyone's age, ethnicity, religion, health, diagnosis, or disability/);
  assert.match(line, /never a name, number, or date/);
  assert.doesNotMatch(ANALYSIS_PROMPT, /1 to 3 sentences/);
});

test("the longer prompt does not re-read existing files: the prompt version (in every fingerprint) is unchanged", async () => {
  const { ANALYSIS_PROMPT_VERSION } = await import("./ai-analysis-rules");
  assert.equal(ANALYSIS_PROMPT_VERSION, "1");
});

test("stored descriptions keep up to 1,000 characters, ending on a whole sentence or word", async () => {
  const { AI_DESCRIPTION_MAX_CHARS, clampAiDescription } = await import("./ai-description-rules");
  assert.equal(AI_DESCRIPTION_MAX_CHARS, 1000);
  const short = "Three residents play cards at a round table in a bright dining room. A wide shot.";
  assert.equal(clampAiDescription(`  ${short} `), short);
  // A 4-sentence description longer than the old 600-character cut is kept whole.
  const four = Array.from({ length: 4 }, (_, i) => `Sentence ${i + 1} ${"describes the scene in concrete words ".repeat(5).trim()}.`).join(" ");
  assert.ok(four.length > 600 && four.length <= 1000, String(four.length));
  assert.equal(clampAiDescription(four), four);
  // Over the cap: cut back to the last whole sentence.
  const long = Array.from({ length: 12 }, (_, i) => `Sentence ${i + 1} ${"has plenty of searchable detail ".repeat(3).trim()}.`).join(" ");
  const cut = clampAiDescription(long);
  assert.ok(cut.length <= 1000 && cut.length >= 500, String(cut.length));
  assert.match(cut, /\.$/);
  assert.ok(long.startsWith(cut));
  // One run-on sentence: cut on a whole word.
  const runOn = "word ".repeat(400).trim();
  const words = clampAiDescription(runOn);
  assert.ok(words.length <= 1000);
  assert.match(words, /word$/);
});

test("the reading stores the clamped description (no more 600-character cut)", async () => {
  const { readFileSync } = await import("node:fs");
  const { join } = await import("node:path");
  const source = readFileSync(join(__dirname, "ai-analysis.ts"), "utf8");
  assert.match(source, /clampAiDescription\(collapseVisibleText\(vision\.value\.description \?\? ""\)\)/);
  assert.doesNotMatch(source, /description \?\? ""\)\.slice\(0, 600\)/);
});

test("a longer description is still searched: it is in the embedding text in full", () => {
  const description = "Twelve residents and two staff members in red and orange shirts dance in a garden courtyard decorated with balloons. ".repeat(6).trim();
  assert.ok(description.length > 600);
  const text = buildEmbeddingText({ filename: "party.jpg", mimeType: "image/jpeg", description });
  assert.ok(text.includes(description));
});
