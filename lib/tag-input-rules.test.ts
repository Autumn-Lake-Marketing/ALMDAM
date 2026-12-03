import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  applyPastedTagText,
  applyTypedTagText,
  COMPOSITION_ENTER_WINDOW_MS,
  isComposingKey,
  mergeTags,
  plainListKeyBlocks,
  removeTagLabel,
  restoreTagWords,
  splitTagText,
  tagFieldValue,
  TAG_INPUT_PLACEHOLDER,
  tagKeyAction,
  tagsWithTyped,
} from "./tag-input-rules";

const root = path.resolve(__dirname, "..");
const source = (file: string) => readFileSync(path.join(root, file), "utf8");

test("comma, semicolon, and Enter make a chip (and so never submit); Tab is left alone", () => {
  for (const key of [",", ";", "Enter"]) {
    assert.equal(tagKeyAction({ key }, { input: "lobby", tagCount: 0 }), "commit");
    // Even with nothing typed: the key is still taken, so the form is not sent.
    assert.equal(tagKeyAction({ key }, { input: "", tagCount: 2 }), "commit");
  }
  assert.equal(tagKeyAction({ key: "Tab" }, { input: "lobby", tagCount: 0 }), null);
  assert.equal(tagKeyAction({ key: "a" }, { input: "lobby", tagCount: 0 }), null);
  assert.equal(tagKeyAction({ key: "Backspace" }, { input: "", tagCount: 1 }), "remove_last");
  assert.equal(tagKeyAction({ key: "Backspace" }, { input: "x", tagCount: 1 }), null);
});

test("nothing happens while an input method is really composing", () => {
  assert.equal(tagKeyAction({ key: "Enter", isComposing: true }, { input: "東京", tagCount: 0 }), null);
  // Between compositionstart and compositionend (tracked by the field).
  assert.equal(tagKeyAction({ key: ",", keyCode: 229, composing: true }, { input: "x", tagCount: 0 }), null);
  // A stuck composition flag (missed compositionend) never swallows a real Enter (keyCode 13).
  assert.equal(tagKeyAction({ key: "Enter", keyCode: 13, composing: true }, { input: "x", tagCount: 0 }), "commit");
  // Safari: the Enter that confirms an IME choice comes right after compositionend, keyCode 229.
  // It adds nothing, but it is still blocked so it can never submit the form.
  assert.equal(tagKeyAction({ key: "Enter", keyCode: 229, sinceCompositionEnd: 4 }, { input: "東京", tagCount: 0 }), "block");
  assert.equal(tagKeyAction({ key: "Enter", keyCode: 229, composing: true }, { input: "東京", tagCount: 0 }), "block");
  // Only an Enter the browser itself marks as composing is left to the IME.
  assert.equal(tagKeyAction({ key: "Enter", keyCode: 229, isComposing: true }, { input: "東京", tagCount: 0 }), null);
  assert.deepEqual(applyTypedTagText(["a"], "b,c", true), { tags: ["a"], input: "b,c" });
  assert.equal(plainListKeyBlocks({ key: "Enter", isComposing: true }), false);
});

test("a plain Enter always commits: keyCode 229 with no composition is a normal key", () => {
  // Some Mac keyboards, IMEs left in Latin mode, and extensions report 229 for every key.
  assert.equal(isComposingKey({ key: "Enter", keyCode: 229 }), false);
  assert.equal(tagKeyAction({ key: "Enter", keyCode: 229 }, { input: "logo", tagCount: 0 }), "commit");
  assert.equal(tagKeyAction({ key: "Enter", keyCode: 13 }, { input: "logo", tagCount: 0 }), "commit");
  // Long after a composition ended, 229 is a normal key again.
  assert.equal(
    tagKeyAction({ key: "Enter", keyCode: 229, sinceCompositionEnd: COMPOSITION_ENTER_WINDOW_MS + 1 }, { input: "logo", tagCount: 0 }),
    "commit",
  );
  // A plain Enter right after a composition (keyCode 13) still commits.
  assert.equal(tagKeyAction({ key: "Enter", keyCode: 13, sinceCompositionEnd: 2 }, { input: "logo", tagCount: 0 }), "commit");
  assert.equal(plainListKeyBlocks({ key: "Enter", keyCode: 229 }), true);
});

test("Enter-only and the owner's case: logo, red, 2026 then Enter is three tags", () => {
  // Typed with commas: each comma makes a chip, Enter makes the last one.
  let state = { tags: [] as string[], input: "" };
  for (const ch of "logo, red, 2026") {
    const action = tagKeyAction({ key: ch }, { input: state.input, tagCount: state.tags.length });
    state = action === "commit" ? { tags: tagsWithTyped(state.tags, state.input), input: "" } : applyTypedTagText(state.tags, state.input + ch);
  }
  assert.equal(tagKeyAction({ key: "Enter" }, { input: state.input, tagCount: state.tags.length }), "commit");
  assert.deepEqual(tagsWithTyped(state.tags, state.input), ["logo", "red", "2026"]);
  // Enter alone between words: no commas needed.
  let tags: string[] = [];
  for (const word of ["one", "two", "One"]) {
    assert.equal(tagKeyAction({ key: "Enter" }, { input: word, tagCount: tags.length }), "commit");
    tags = tagsWithTyped(tags, word);
  }
  assert.deepEqual(tags, ["one", "two"]);
  // Enter on an empty box is still taken (no submit) and adds nothing.
  assert.equal(tagKeyAction({ key: "Enter" }, { input: "", tagCount: 0 }), "commit");
  assert.deepEqual(tagsWithTyped(tags, "   "), ["one", "two"]);
});

test("words whose save failed go back into the box ahead of new typing, ending in a separator", () => {
  assert.equal(restoreTagWords(["a", "b"], ""), "a, b, ");
  assert.equal(restoreTagWords(["a"], "c"), "a, c");
  assert.equal(restoreTagWords([], "c"), "c");
  // The next keystroke splits them off as tags again instead of joining "b" and "c".
  assert.deepEqual(applyTypedTagText([], restoreTagWords(["a", "b"], "") + "c"), { tags: ["a", "b"], input: "c" });
});

test("comma-joined value, remove labels, placeholder", () => {
  assert.equal(tagFieldValue(["logo", "red"], " 2026 "), "logo, red, 2026");
  assert.equal(tagFieldValue(["logo"], "LOGO"), "logo");
  assert.equal(tagFieldValue([], ""), "");
  assert.equal(removeTagLabel("logo"), "Remove tag logo");
  assert.equal(TAG_INPUT_PLACEHOLDER, "Type a tag and press Enter");
  // Backspace removes the last chip only from an empty box.
  assert.equal(tagKeyAction({ key: "Backspace" }, { input: "", tagCount: 3 }), "remove_last");
  assert.equal(tagKeyAction({ key: "Backspace" }, { input: "", tagCount: 0 }), null);
});

test("plain comma lists: Enter is blocked, commas type as usual", () => {
  assert.equal(plainListKeyBlocks({ key: "Enter" }), true);
  assert.equal(plainListKeyBlocks({ key: "," }), false);
  assert.equal(plainListKeyBlocks({ key: "Tab" }), false);
});

test("typed text: a comma that reached the field (phone keyboards) still becomes a chip", () => {
  assert.deepEqual(applyTypedTagText([], "lobby,"), { tags: ["lobby"], input: "" });
  assert.deepEqual(applyTypedTagText(["Lobby"], "lobby, ext"), { tags: ["Lobby"], input: "ext" });
  assert.deepEqual(applyTypedTagText([], " , ,"), { tags: [], input: "" });
  assert.deepEqual(applyTypedTagText(["a"], "no separator"), { tags: ["a"], input: "no separator" });
});

test("pasting a, b, c makes three tags (trimmed, once each, ignoring case)", () => {
  assert.deepEqual(applyPastedTagText([], "", "a, b, c"), { tags: ["a", "b", "c"], input: "" });
  assert.deepEqual(applyPastedTagText(["B"], "", "a, b; c\nd"), { tags: ["B", "a", "c", "d"], input: "" });
  // Pasted in the middle of what was typed.
  assert.deepEqual(applyPastedTagText([], "xz", "1,2", { start: 1, end: 1 }), { tags: ["x1", "2z"], input: "" });
  // No separator: the browser pastes normally.
  assert.equal(applyPastedTagText([], "", "lobby"), null);
});

test("nothing typed is lost: the half-typed tag is sent with the chips", () => {
  assert.deepEqual(tagsWithTyped(["lobby"], "  exterior "), ["lobby", "exterior"]);
  assert.deepEqual(tagsWithTyped(["lobby"], "LOBBY"), ["lobby"]);
  assert.deepEqual(tagsWithTyped([], ""), []);
  assert.deepEqual(splitTagText("a,,b ; ;c"), ["a", "b", "c"]);
  assert.deepEqual(mergeTags(["A"], ["a", " b ", ""]), ["A", "b"]);
});

test("one shared TagInput: it uses these rules and never lets the key reach the form", () => {
  const input = source("app/components/TagInput.tsx");
  assert.match(input, /tagKeyAction\(/);
  assert.match(input, /applyTypedTagText\(/);
  assert.match(input, /applyPastedTagText\(/);
  assert.match(input, /onCompositionStart=/);
  assert.match(input, /sinceCompositionEnd:/);
  assert.match(input, /action === "commit" \|\| action === "block"\) \{[\s\S]{0,160}e\.preventDefault\(\);\s*e\.stopPropagation\(\);\s*if \(action === "commit"\) commit\(\);/);
  assert.match(input, /onBlur=\{\(\) => \{\s*composing\.current = false;\s*commit\(\);/);
  assert.match(input, /type="button"\s*aria-label=\{removeTagLabel\(t\)\}/);
});

test("every tag field uses the shared TagInput; no plain comma box or private chip input is left", () => {
  const uses = [
    "app/components/EnrichmentFields.tsx", // Review rows, Review Bulk labels, file page Edit labels
    "app/components/PublicDropForm.tsx",
    "app/components/UploadForm.tsx",
    "app/components/CoreUploadForm.tsx",
    "app/components/DropboxExtensionForm.tsx",
    "app/components/LinkForm.tsx", // Auto tags and Preset tags
    "app/components/library/BulkActionBar.tsx",
    "app/components/TagList.tsx", // file page Add tag
  ];
  for (const file of uses) assert.match(source(file), /<TagInput\b/, file);
  const linkForm = source("app/components/LinkForm.tsx");
  assert.equal(linkForm.match(/<TagInput\b/g)?.length, 2);
  assert.match(linkForm, /auto_tags: tagFieldValue\(autoTags, autoInput\)/);
  assert.match(linkForm, /preset_tags: tagsWithTyped\(presetTags, presetInput\)/);
  assert.match(source("app/components/library/BulkActionBar.tsx"), /const tags = tagFieldValue\(tagChips, tagText\)/);
  for (const file of uses) {
    const text = source(file);
    assert.doesNotMatch(text, /TagChipInput/, file);
    assert.doesNotMatch(text, /Tags, comma separated|Auto tags, comma-separated|Type a tag, Enter/, file);
  }
  const publicForm = source("app/components/PublicDropForm.tsx");
  // "Who made this?" stays a plain comma list of names (not tags): Enter is still blocked there.
  assert.match(publicForm, /name="creators"[\s\S]{0,700}plainListKeyBlocks/);
  assert.match(publicForm, /committedTags\(draft\)/);
  assert.match(source("app/components/reviewEnrichment.ts"), /return tagsWithTyped\(draft\.tags, draft\.tagInput\)/);
  // The file page's Add tag: one save at a time, failed words go back into the box.
  const tagList = source("app/components/TagList.tsx");
  assert.match(tagList, /chips=\{false\}/);
  assert.match(tagList, /queue\.current\.push\(\.\.\.words\)/);
  assert.match(tagList, /if \(!saved\) setDraft\(\(cur\) => restoreTagWords\(words, cur\)\)/);
  // A rejected save settles like a failed one (queue continues), and × keeps focus in Add tag.
  assert.match(tagList, /\.then\(settle, \(\) => settle\(false\)\)/);
  assert.match(tagList, /onMouseDown=\{\(event\) => event\.preventDefault\(\)\}/);
  const detail = source("app/components/AssetDetailClient.tsx");
  assert.match(detail, /await saveTags\(next\)\.catch\(\(\) => false\)/);
  // Removing a tag on a dropped connection fails cleanly too (busy clears, the list rolls back).
  assert.match(detail, /await saveTags\(plan\.tags\)\.catch\(\(\) => false\)/);
  assert.match(detail, /await removeAiTag\(name\)\.catch\(/);
  assert.doesNotMatch(tagList, /<form/);
});
