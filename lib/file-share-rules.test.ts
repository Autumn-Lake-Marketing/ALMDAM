/**
 * The file page's Share dialog (batch 10-28, item 5): the pure rules. The routes, the link, and the
 * database are covered by lib/batch-oct28-routes.test.ts.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  addPersonNote,
  fileLinkRefusal,
  isFileLinkMode,
  linkModeOf,
  planFileLinkChange,
  shareDialogParts,
} from "./file-share-rules";

test("link mode comes from the live link's delivery", () => {
  assert.equal(linkModeOf(null), "off");
  assert.equal(linkModeOf({ access_mode: "full", active: false }), "off");
  assert.equal(linkModeOf({ access_mode: "full", active: true }), "full");
  assert.equal(linkModeOf({ access_mode: "watermarked", active: true }), "watermarked");
  assert.ok(isFileLinkMode("off") && isFileLinkMode("full") && isFileLinkMode("watermarked"));
  assert.ok(!isFileLinkMode("anyone"));
});

test("changing the link: a new delivery makes a new link and turns the old one off", () => {
  assert.deepEqual(planFileLinkChange("off", "full"), { revoke: false, create: "full" });
  assert.deepEqual(planFileLinkChange("full", "watermarked"), { revoke: true, create: "watermarked" });
  assert.deepEqual(planFileLinkChange("watermarked", "off"), { revoke: true, create: null });
  assert.deepEqual(planFileLinkChange("full", "full"), { revoke: false, create: null });
  assert.deepEqual(planFileLinkChange("off", "off"), { revoke: false, create: null });
});

test("a link only for approved files with share links on; turning off always works", () => {
  const base = { status: "approved", expired: false, purged: false, linksOn: true };
  assert.equal(fileLinkRefusal({ ...base, next: "full" }), null);
  assert.match(fileLinkRefusal({ ...base, next: "full", linksOn: false }) ?? "", /turned off/);
  assert.match(fileLinkRefusal({ ...base, next: "watermarked", status: "restricted" }) ?? "", /Restricted/);
  assert.match(fileLinkRefusal({ ...base, next: "watermarked", expired: true }) ?? "", /Restricted and expired/);
  assert.match(fileLinkRefusal({ ...base, next: "full", status: "pending" }) ?? "", /approved/);
  assert.match(fileLinkRefusal({ ...base, next: "full", purged: true }) ?? "", /deleted/);
  assert.equal(fileLinkRefusal({ ...base, next: "off", status: "restricted", linksOn: false }), null);
});

test("who sees which parts: people and the link for Approvers and Admins", () => {
  assert.deepEqual(shareDialogParts({ role: "viewer", mayShare: false, linksOn: true }), { people: false, link: false });
  assert.deepEqual(shareDialogParts({ role: "contributor", mayShare: false, linksOn: true }), { people: false, link: false });
  assert.deepEqual(shareDialogParts({ role: "approver", mayShare: true, linksOn: true }), { people: true, link: true });
  assert.deepEqual(shareDialogParts({ role: "admin", mayShare: true, linksOn: false }), { people: true, link: false });
});

test("Add people: guests get a choice; everyone else already has access and is told so", () => {
  const guest = addPersonNote({ name: "Pat", role: "guest", fileLimited: false });
  assert.equal(guest.canAdd, true);
  const viewer = addPersonNote({ name: "Sam", role: "viewer", fileLimited: false });
  assert.equal(viewer.canAdd, false);
  assert.match(viewer.note, /already sees this file clean and can download it/);
  const restrictedViewer = addPersonNote({ name: "Sam", role: "viewer", fileLimited: true });
  assert.equal(restrictedViewer.canAdd, false);
  assert.match(restrictedViewer.note, /restricted/);
  assert.match(addPersonNote({ name: "Pat", role: "guest", fileLimited: true }).note, /stays watermarked/);
  assert.match(addPersonNote({ name: "Ann", role: "admin", fileLimited: false }).note, /an Admin/);
});
