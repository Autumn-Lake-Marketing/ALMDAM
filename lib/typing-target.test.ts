import assert from "node:assert/strict";
import test from "node:test";
import { isTypingTarget } from "./typing-target";

test("text fields, textareas, selects, and editable areas count as typing", () => {
  assert.equal(isTypingTarget({ tagName: "INPUT", type: "text" }), true);
  assert.equal(isTypingTarget({ tagName: "INPUT", type: "search" }), true);
  assert.equal(isTypingTarget({ tagName: "input", type: "" }), true);
  assert.equal(isTypingTarget({ tagName: "INPUT", type: "email" }), true);
  assert.equal(isTypingTarget({ tagName: "TEXTAREA" }), true);
  assert.equal(isTypingTarget({ tagName: "SELECT" }), true);
  assert.equal(isTypingTarget({ tagName: "DIV", isContentEditable: true }), true);
  assert.equal(isTypingTarget({ tagName: "DIV", role: "textbox" }), true);
});

test("buttons, checkboxes, sliders, links, and the page do not", () => {
  assert.equal(isTypingTarget({ tagName: "INPUT", type: "checkbox" }), false);
  assert.equal(isTypingTarget({ tagName: "INPUT", type: "range" }), false);
  assert.equal(isTypingTarget({ tagName: "BUTTON" }), false);
  assert.equal(isTypingTarget({ tagName: "A" }), false);
  assert.equal(isTypingTarget({ tagName: "BODY", isContentEditable: false }), false);
  assert.equal(isTypingTarget(null), false);
});
