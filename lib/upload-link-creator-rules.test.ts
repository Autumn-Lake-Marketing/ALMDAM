/**
 * Outside upload links: per-link "Require who made this" (correction to PR #120). Pure rules only;
 * the routes, pages, AI tools, and migration are in lib/upload-link-creator-routes.test.ts.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { CREATOR_BAD_ENTRY, CREATOR_USER_NOT_ALLOWED, CREATORS_REQUIRED, creatorsForLinkUpload } from "./creator-rules";
import { completeUploadLinkInput, parseUploadLinkBody, requireCreatorAudit } from "./upload-links";

test("required: a blank Who made this? is refused however it is sent", () => {
  for (const blank of [undefined, null, "", [], [""], ["  "]]) {
    const out = creatorsForLinkUpload(blank, true);
    assert.equal(out.ok, false, JSON.stringify(blank));
    if (!out.ok) assert.ok([CREATORS_REQUIRED, CREATOR_BAD_ENTRY].includes(out.error));
  }
  assert.deepEqual(creatorsForLinkUpload(undefined, true), { ok: false, error: CREATORS_REQUIRED });
});

test("optional: blank gives no Creators (the database credits the submitter)", () => {
  for (const blank of [undefined, null, "", [], [""], ["  ", ""]]) {
    assert.deepEqual(creatorsForLinkUpload(blank, false), { ok: true, creators: [] }, JSON.stringify(blank));
  }
});

test("typed names are kept whether or not the link requires them; accounts never", () => {
  for (const required of [true, false]) {
    assert.deepEqual(creatorsForLinkUpload(["Jane Doe", "Studio <hi@studio.example>"], required), {
      ok: true,
      creators: [
        { userId: null, name: "Jane Doe", email: null },
        { userId: null, name: "Studio", email: "hi@studio.example" },
      ],
    });
    assert.deepEqual(creatorsForLinkUpload([{ user_id: "8f1c2b4e-7a1d-4c3e-9b2a-1d2e3f4a5b6c" }], required), {
      ok: false,
      error: CREATOR_USER_NOT_ALLOWED,
    });
  }
});

test("the link setting parses like the other options and defaults off", () => {
  const created = parseUploadLinkBody({ name: "Spring" }, false);
  assert.ok("input" in created);
  if ("input" in created) {
    assert.equal(created.input.require_creator, false);
    assert.equal(completeUploadLinkInput(created.input).require_creator, false);
  }
  const on = parseUploadLinkBody({ name: "Spring", require_creator: true }, false);
  assert.ok("input" in on && on.input.require_creator === true);
  // A pause-only edit leaves it alone.
  const pause = parseUploadLinkBody({ active: false }, true);
  assert.ok("input" in pause && !("require_creator" in pause.input));
  const off = parseUploadLinkBody({ require_creator: "false" }, true);
  assert.ok("input" in off && off.input.require_creator === false);
  assert.equal(completeUploadLinkInput({}).require_creator, false);
});

test("Activity detail only when the setting changes", () => {
  assert.equal(requireCreatorAudit(null, false), null);
  assert.equal(requireCreatorAudit(true, true), null);
  assert.equal(requireCreatorAudit(false, false), null);
  assert.deepEqual(requireCreatorAudit(null, true), {
    detail: "Require who made this: on",
    before: null,
    after: { require_creator: true },
  });
  assert.deepEqual(requireCreatorAudit(true, false), {
    detail: "Require who made this: off",
    before: { require_creator: true },
    after: { require_creator: false },
  });
});
