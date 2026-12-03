import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { STRIP_CLOSED, stripOpen, stripReducer, type StripEvent, type StripState } from "./search-strip-rules";
import { LibrarySearch } from "../app/components/library/LibrarySearch";

/** Runs events in order, tracking the bar's text the way LibrarySearch does. */
function run(events: StripEvent[], start: StripState = STRIP_CLOSED, startText = ""): { state: StripState; text: string } {
  let state = start;
  let text = startText;
  for (const event of events) {
    state = stripReducer(state, event);
    if (event.type === "type") text = event.text;
  }
  return { state, text };
}

function open(events: StripEvent[], recentCount = 0): boolean {
  const { state, text } = run(events);
  return stripOpen(state, text, recentCount);
}

const typedWithSuggestions: StripEvent[] = [
  { type: "focus" },
  { type: "type", text: "gar" },
  { type: "suggestions", count: 3 },
];

test("focus alone opens nothing; suggestions after typing open the strip (S3)", () => {
  assert.equal(open([{ type: "focus" }]), false);
  assert.equal(open([{ type: "suggestions", count: 3 }, { type: "focus" }]), false, "suggestions that land before focus open nothing");
  assert.equal(open([{ type: "focus" }, { type: "type", text: "gar" }]), false, "not before suggestions arrive");
  assert.equal(open(typedWithSuggestions), true);
  assert.equal(open([{ type: "focus" }, { type: "type", text: "zzz" }, { type: "suggestions", count: 0 }]), false, "nothing to show");
});

test("the strip stays open while there is text, even when later suggestions are empty (S5, no bounce)", () => {
  assert.equal(open([...typedWithSuggestions, { type: "type", text: "gard" }]), true);
  assert.equal(open([...typedWithSuggestions, { type: "type", text: "gardx" }, { type: "suggestions", count: 0 }]), true);
});

test("clearing the text closes the strip at once while the bar keeps focus", () => {
  // Backspace to empty, select all and delete, and the search field's clear button all send "".
  const cleared = run([...typedWithSuggestions, { type: "type", text: "" }]);
  assert.equal(cleared.state.focused, true, "the bar still has focus");
  assert.equal(stripOpen(cleared.state, cleared.text), false, "no empty strip left above the gallery");
  // Spaces only count as empty too (the search runs on trimmed words).
  assert.equal(open([...typedWithSuggestions, { type: "type", text: "   " }]), false);
  // With recent searches, those show in its place (items 2 and 3).
  assert.equal(open([...typedWithSuggestions, { type: "type", text: "" }, { type: "suggestions", count: 2 }], 2), true);
});

test("typing again after clearing reopens the strip when its suggestions arrive", () => {
  const cleared: StripEvent[] = [...typedWithSuggestions, { type: "type", text: "" }];
  assert.equal(open([...cleared, { type: "type", text: "s" }]), false, "no stale suggestions before the new ones");
  assert.equal(open([...cleared, { type: "type", text: "s" }, { type: "suggestions", count: 2 }]), true);
});

test("a value cleared from outside the bar also closes it", () => {
  const { state } = run(typedWithSuggestions);
  assert.equal(stripOpen(state, "gar"), true);
  assert.equal(stripOpen(state, ""), false);
});

test("Esc closes it and typing reopens; blur, Enter, and a pick close it (S4)", () => {
  assert.equal(open([...typedWithSuggestions, { type: "escape" }]), false);
  assert.equal(open([...typedWithSuggestions, { type: "escape" }, { type: "type", text: "gard" }]), true);
  assert.equal(open([...typedWithSuggestions, { type: "blur" }]), false);
  assert.equal(open([...typedWithSuggestions, { type: "close" }]), false);
});

test("clicking back into the bar opens the suggestions again once they are there (item 2)", () => {
  const back: StripEvent[] = [...typedWithSuggestions, { type: "blur" }, { type: "focus" }];
  assert.equal(open(back), false, "not before the bar has its suggestions");
  assert.equal(open([...back, { type: "suggestions", count: 3 }]), true, "words in the bar: their suggestions");
  // Nothing typed: the person's recent searches, only when there are some.
  const empty: StripEvent[] = [{ type: "focus" }, { type: "suggestions", count: 2 }];
  assert.equal(open(empty, 2), true, "recent searches");
  assert.equal(open([{ type: "focus" }, { type: "suggestions", count: 0 }], 0), false, "no recent searches: nothing opens");
  assert.equal(open([...typedWithSuggestions, { type: "escape" }, { type: "blur" }, { type: "focus" }, { type: "suggestions", count: 3 }]), true, "a refocus clears an earlier Esc");
});

test("the search bar renders with the strip closed and no suggestion rows", () => {
  for (const value of ["", "garden"]) {
    const html = renderToStaticMarkup(
      createElement(LibrarySearch, { value, smart: true, onType: () => undefined, onSubmit: () => undefined, onPick: () => undefined }),
    );
    assert.match(html, /class="layout-reveal" data-open="false"/, value);
    assert.match(html, /aria-expanded="false"/, value);
    assert.doesNotMatch(html, /role="option"/, value);
  }
});

test("the rotating placeholder: plain instruction first, examples after, paused while focused, typing, hidden, or reduced motion", async () => {
  const rules = await import("./search-placeholder-rules");
  for (const smart of [true, false]) {
    const list = rules.placeholderList(smart);
    assert.ok(list.length >= 4, "a few examples");
    // Quoted examples, without the word "Try" (Oct 27, 2026, item 7).
    assert.ok(list.slice(1).every((text) => /^“[^”]+”$/.test(text)), "examples read as quoted examples");
    assert.ok(list.every((text) => !/\bTry\b/.test(text)), "no example starts with Try");
  }
  assert.equal(rules.placeholderList(true)[0], "Search or describe what you're looking for", "the real placeholder is unchanged");
  assert.equal(rules.placeholderList(false)[0], "Search by name, tag, facility, or creator");
  const base = { empty: true, focused: false, hidden: false, reducedMotion: false };
  assert.equal(rules.placeholderRotates(base), true);
  assert.equal(rules.placeholderRotates({ ...base, focused: true }), false);
  assert.equal(rules.placeholderRotates({ ...base, empty: false }), false);
  assert.equal(rules.placeholderRotates({ ...base, hidden: true }), false);
  assert.equal(rules.placeholderRotates({ ...base, reducedMotion: true }), false);
  assert.equal(rules.nextPlaceholderIndex(5, 6), 0);
  assert.ok(rules.PLACEHOLDER_FADE_MS < rules.PLACEHOLDER_HOLD_MS);
});

test("the empty bar draws the first example over a see-through real placeholder", () => {
  const html = renderToStaticMarkup(
    createElement(LibrarySearch, { value: "", smart: true, onType: () => undefined, onSubmit: () => undefined, onPick: () => undefined }),
  );
  assert.match(html, /placeholder="Search or describe what you&#x27;re looking for"/);
  assert.match(html, /data-search-placeholder="true" data-shown="true"[^>]*>Search or describe what you&#x27;re looking for</);
  const typed = renderToStaticMarkup(
    createElement(LibrarySearch, { value: "garden", smart: true, onType: () => undefined, onSubmit: () => undefined, onPick: () => undefined }),
  );
  assert.doesNotMatch(typed, /data-search-placeholder/, "no example over typed words");
});
