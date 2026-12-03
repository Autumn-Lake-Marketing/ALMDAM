import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TagInput } from "../app/components/TagInput";

const noop = () => {};

test("TagInput draws each chip with its own remove button; the box is first in the DOM, drawn last", () => {
  const html = renderToStaticMarkup(createElement(TagInput, { tags: ["logo", "red"], input: "", onChange: noop, ariaLabel: "Tags" }));
  assert.equal(html.match(/<button type="button" aria-label="Remove tag (logo|red)"/g)?.length, 2);
  // The × is decoration; the button's name says what it removes.
  assert.match(html, /<span aria-hidden="true">×<\/span>/);
  assert.match(html, /<input type="text" aria-label="Tags"[^>]*enterKeyHint="done"/);
  // A <label> around the field targets its first labelable child: that must be the text box, not
  // a chip's remove button (else clicking the caption removes a tag).
  assert.ok(html.indexOf("<input") < html.indexOf("<button"), "the text box comes before the chips");
  assert.match(html, /<input [^>]*class="order-last /);
  // With chips the placeholder is empty; without, it says how to add one.
  assert.match(html, /placeholder=""/);
  const empty = renderToStaticMarkup(createElement(TagInput, { tags: [], input: "", onChange: noop }));
  assert.match(empty, /placeholder="Type a tag and press Enter"/);
  assert.doesNotMatch(empty, /<button/);
});

test("chips={false} draws only the box (the file page's Add tag, where the saved list is the chips)", () => {
  const html = renderToStaticMarkup(
    createElement(TagInput, { tags: [], input: "", onChange: noop, chips: false, id: "add-tag-field", placeholder: "Add tag" }),
  );
  assert.match(html, /^<input type="text" id="add-tag-field"/);
  assert.match(html, /placeholder="Add tag"/);
  assert.doesNotMatch(html, /<button|<div/);
});

test("disabled: the box and every remove button are disabled", () => {
  const html = renderToStaticMarkup(createElement(TagInput, { tags: ["logo"], input: "", onChange: noop, disabled: true }));
  assert.match(html, /aria-label="Remove tag logo" disabled=""/);
  assert.match(html, /<input type="text"[^>]*disabled=""/);
});
