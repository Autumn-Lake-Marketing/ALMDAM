import assert from "node:assert/strict";
import test from "node:test";
import { cardDownloadAllowed } from "./card-download";

test("cardDownloadAllowed offers approved and pending files to people who can download", () => {
  assert.equal(cardDownloadAllowed({ status: "approved" }, true, false), true);
  assert.equal(cardDownloadAllowed({ status: "pending" }, true, false), true);
});

test("cardDownloadAllowed never offers Download to guests or on archived files", () => {
  assert.equal(cardDownloadAllowed({ status: "approved" }, false, true), false);
  assert.equal(cardDownloadAllowed({ status: "archived" }, true, true), false);
});

test("cardDownloadAllowed offers a restricted file only when it is expired and the role may use expired files", () => {
  assert.equal(cardDownloadAllowed({ status: "restricted", restriction_reason: "manual" }, true, true), false);
  assert.equal(cardDownloadAllowed({ status: "restricted", restriction_reason: "asset_expired" }, true, false), false);
  assert.equal(cardDownloadAllowed({ status: "restricted", restriction_reason: "asset_expired" }, true, true), true);
});
