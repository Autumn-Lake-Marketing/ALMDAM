import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { BulkActionBar } from "../app/components/library/BulkActionBar";

const presets = [{ name: "Original", slug: "original", format: "original" as const }];
const collections = [{ id: "col-1", name: "Spring" }];
const noop = () => undefined;

function bar(
  role: "viewer" | "contributor" | "approver",
  result?: { ok: string[]; failed: { id: string; reason: string }[] },
) {
  return renderToStaticMarkup(
    createElement(BulkActionBar, {
      count: 2,
      role,
      presets,
      collections,
      busy: false,
      error: null,
      result: result ?? null,
      names: new Map([["asset-9", "lobby.jpg"]]),
      onClear: noop,
      onAddTags: noop,
      onRemoveTags: noop,
      onCollection: noop,
      onApprove: noop,
      onArchive: noop,
      onAiTags: noop,
      onDownload: noop,
    }),
  );
}

test("viewer bulk bar is download only", () => {
  const html = bar("viewer");
  assert.match(html, /Download ZIP/);
  assert.doesNotMatch(html, /Add tags/);
  assert.doesNotMatch(html, /Approve/);
  assert.doesNotMatch(html, /Archive/);
  assert.doesNotMatch(html, /Re-run AI tags/);
});

test("contributor sees collection, not tags, AI tags, or approve", () => {
  const html = bar("contributor");
  // Contributors add tags only while uploading their own files (data model phase 2, M2).
  assert.doesNotMatch(html, /Add tags/);
  assert.doesNotMatch(html, /Remove tags/);
  assert.match(html, /Add to collection/);
  assert.match(html, /Spring/);
  // Re-run AI tags is Approver and up, like the file page's button (Nov 10, 2026).
  assert.doesNotMatch(html, /Re-run AI tags/);
  assert.doesNotMatch(html, />Approve</);
  assert.doesNotMatch(html, />Archive</);
});

test("approver sees approve and archive", () => {
  const html = bar("approver");
  assert.match(html, /Add tags/);
  assert.match(html, /Remove tags/);
  assert.match(html, />Approve</);
  assert.match(html, />Archive</);
  assert.match(html, /Re-run AI tags/);
});

test("partial failure reasons render", () => {
  const html = bar("approver", {
    ok: ["asset-1"],
    failed: [{ id: "asset-9", reason: "Privacy checklist incomplete: Link an active photo release." }],
  });
  assert.match(html, /succeeded/);
  assert.match(html, /failed/);
  assert.match(html, /lobby\.jpg/);
  assert.match(html, /Privacy checklist incomplete: Link an active photo release\./);
});
