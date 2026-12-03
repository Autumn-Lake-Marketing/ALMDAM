import assert from "node:assert/strict";
import test from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FileContext, FileFacts, PreviewMeasures } from "../app/components/AssetPageParts";
import { CreatorPicker, creatorPayload } from "../app/components/CreatorPicker";

const facts = {
  facilities: [],
  tags: ["garden"],
  mime_type: "image/jpeg",
  file_size_bytes: 2048,
  uploaded_by: "jane@autumnlakemarketing.com",
  created_at: "2026-10-20T10:00:00.000Z",
};

test("File details show who made the file; Edit appears only where the page passes it (admins)", () => {
  const one = renderToStaticMarkup(createElement(FileFacts, { asset: { ...facts, creators: [{ name: "Jane Doe" }] } }));
  assert.match(one, />Creator</);
  assert.match(one, /Jane Doe/);
  assert.doesNotMatch(one, />Edit</);

  const several = renderToStaticMarkup(
    createElement(FileFacts, {
      asset: { ...facts, creators: [{ name: "Jane Doe" }, { name: "Studio North" }] },
      editCreators: createElement("button", { type: "button" }, "Edit"),
    }),
  );
  assert.match(several, />Creators</);
  // Each Creator is its own pill (initials and display name) that opens a small card.
  assert.equal(several.match(/data-creator-pill=""/g)?.length, 2);
  assert.match(several, />JD<\/span><span class="min-w-0 truncate">Jane Doe</);
  assert.match(several, />SN<\/span><span class="min-w-0 truncate">Studio North</);
  assert.match(several, /aria-haspopup="dialog"/);
  assert.match(several, />Edit</);

  // Still loading (no creators yet): the row keeps its place.
  const loading = renderToStaticMarkup(createElement(FileFacts, { asset: facts }));
  assert.match(loading, />Creator</);
  assert.match(loading, /asset-skeleton/);
});

test("a Creator pill shows the display name, never the email the page has for people who may edit", () => {
  const html = renderToStaticMarkup(
    createElement(FileFacts, {
      asset: { ...facts, creators: [{ name: "Jane Doe", email: "jane@autumnlakemarketing.com", user_id: "u1" }] } as never,
      simple: true,
    }),
  );
  assert.match(html, /Jane Doe/);
  assert.doesNotMatch(html, /jane@autumnlakemarketing\.com/);
});

test("the preview line is plain W × H and hides when a side is missing", () => {
  const shown = renderToStaticMarkup(
    createElement(PreviewMeasures, { width: 2000, height: 1545, fileSizeBytes: 1292288 }),
  );
  assert.match(shown, /2000 × 1545/);
  assert.match(shown, /1\.2 MB/);
  assert.doesNotMatch(shown, /rounded-full|badge/);
  assert.equal(renderToStaticMarkup(createElement(PreviewMeasures, { width: null, height: 100, fileSizeBytes: 10 })), "");
  assert.equal(renderToStaticMarkup(createElement(PreviewMeasures, { width: 100, height: null })), "");
});

test("AI tags are in the one tag list with the AI symbol; the description stays for people who may see it (batch 10-28, item 2)", () => {
  const list = renderToStaticMarkup(createElement(FileFacts, { asset: { ...facts, tags: ["garden", "Flower"] }, aiTags: ["flower", "person"] }));
  assert.match(list, /garden/);
  assert.match(list, /person/);
  // "flower" is a person's tag too: it shows once, without the AI symbol.
  assert.equal(list.match(/>flower</gi)?.length, 1);
  assert.equal(list.match(/aria-label="Added by AI"/g)?.length, 1);

  const base = { releaseLine: null, showExpiry: false, expiresAt: null, expired: false };
  const nonAdmin = renderToStaticMarkup(createElement(FileContext, { ...base, description: null }));
  assert.doesNotMatch(nonAdmin, /AI tags/);
  assert.doesNotMatch(nonAdmin, /AI description/);

  const admin = renderToStaticMarkup(createElement(FileContext, { ...base, description: "A nurse hands a resident a sunflower." }));
  assert.match(admin, /AI description/);
  assert.match(admin, /sunflower/);
});

test("'Who made this?' shows each person and sends users by id, everyone else by name", () => {
  const value = [
    { user_id: "8f1c2b4e-7a1d-4c3e-9b2a-1d2e3f4a5b6c", name: "jane@autumnlakemarketing.com", email: "jane@autumnlakemarketing.com" },
    { user_id: null, name: "Studio North", email: null },
  ];
  const html = renderToStaticMarkup(createElement(CreatorPicker, { value, onChange: () => undefined }));
  assert.match(html, /jane@autumnlakemarketing\.com/);
  assert.match(html, /Remove Studio North/);
  assert.match(html, /role="combobox"/);
  assert.deepEqual(creatorPayload(value), [
    { user_id: "8f1c2b4e-7a1d-4c3e-9b2a-1d2e3f4a5b6c", name: "jane@autumnlakemarketing.com" },
    { name: "Studio North", email: null },
  ]);
});
