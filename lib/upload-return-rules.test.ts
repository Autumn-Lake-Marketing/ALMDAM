/**
 * Upload returns you where you started (batch 10-28, item 1): the pure rules for where the upload
 * page sends someone once their files are on their way.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { accessFor, roleAccess } from "./access-grant-rules";
import type { AppRole } from "./auth-rules";
import {
  dropboxReturnPath,
  mayOpenSection,
  uploadHrefFrom,
  uploadReturnLabel,
  uploadReturnPath,
  type UploadReturnAccessor,
} from "./upload-return-rules";

function who(role: AppRole, collections = role === "approver" || role === "admin"): UploadReturnAccessor {
  return { ...roleAccess(role), collections };
}

test("a Library search comes back with its words and filters", () => {
  assert.equal(uploadReturnPath("/?q=flyer&facility=abc", who("contributor")), "/?q=flyer&facility=abc");
  assert.equal(uploadReturnPath("/", who("contributor")), "/");
});

test("a Contributor is never sent to Review; an Approver can be", () => {
  assert.equal(uploadReturnPath("/review", who("contributor")), "/");
  assert.equal(uploadReturnPath("/review?tab=phi", who("contributor")), "/");
  assert.equal(uploadReturnPath("/review", who("approver")), "/review");
  // An Approver whose Review queue was taken away is refused like anyone else.
  const noQueue = { ...accessFor("approver", [{ capability: "review_queue", effect: "remove" }]), collections: true };
  assert.equal(uploadReturnPath("/review", noQueue), "/");
});

test("a collection page comes back for people who reach Collections", () => {
  assert.equal(uploadReturnPath("/collections/123", who("contributor", true)), "/collections/123");
  assert.equal(uploadReturnPath("/collections/123", who("contributor", false)), "/");
  assert.equal(uploadReturnPath("/collections", who("approver")), "/collections");
});

test("sections follow the role or capability their pages check", () => {
  assert.equal(uploadReturnPath("/branding/brand/corporate?layout=stacked", who("contributor")), "/branding/brand/corporate?layout=stacked");
  assert.equal(uploadReturnPath("/settings/general", who("approver")), "/");
  assert.equal(uploadReturnPath("/settings/general", who("admin")), "/settings/general");
  assert.equal(uploadReturnPath("/releases", who("contributor")), "/");
  assert.equal(uploadReturnPath("/requests/mine", who("contributor")), "/requests/mine");
  assert.equal(uploadReturnPath("/requests/new?asset=1", who("contributor")), "/requests/new?asset=1");
  assert.equal(uploadReturnPath("/requests", who("contributor")), "/");
  assert.equal(uploadReturnPath("/requests", who("approver")), "/requests");
  assert.equal(uploadReturnPath("/assets/abc", who("contributor")), "/assets/abc");
  assert.equal(uploadReturnPath("/account", who("contributor")), "/account");
  assert.ok(mayOpenSection("/dropbox/extension", who("contributor")));
  assert.ok(!mayOpenSection("/dropbox/extension", who("viewer")));
});

test("unsafe, missing, or looping addresses fall back to the Library", () => {
  for (const bad of [null, undefined, "", "https://evil.example/", "//evil.example", "/\\evil", "/upload", "/upload?from=%2F", "/api/assets", "/login", "/auth/confirm", "/s/token", "/u/token", "/connect"]) {
    assert.equal(uploadReturnPath(bad, who("admin")), "/", String(bad));
  }
});

test("the Upload button carries the current page, query string included", () => {
  assert.equal(uploadHrefFrom({ pathname: "/", search: "?q=flyer" }), "/upload?from=%2F%3Fq%3Dflyer");
  assert.equal(uploadHrefFrom({ pathname: "/collections/9", search: "" }), "/upload?from=%2Fcollections%2F9");
  assert.equal(uploadHrefFrom({ pathname: "/upload", search: "?from=%2F" }), "/upload");
  // Round trip: what the page reads back is what the button sent.
  const href = uploadHrefFrom({ pathname: "/", search: "?q=a%20b&type=images" });
  const from = new URL(href, "http://x.invalid").searchParams.get("from");
  assert.equal(uploadReturnPath(from, who("contributor")), "/?q=a%20b&type=images");
});

test("back link words", () => {
  assert.equal(uploadReturnLabel("/?q=x"), "Back to Library");
  assert.equal(uploadReturnLabel("/collections/1"), "Back to the collection");
  assert.equal(uploadReturnLabel("/collections"), "Back to Collections");
  assert.equal(uploadReturnLabel("/assets/1"), "Back to the file");
  assert.equal(uploadReturnLabel("/somewhere"), "Back");
});

test("Dropbox imports go back where the person started, never to Review", () => {
  assert.equal(dropboxReturnPath("/review", "/?q=x"), "/?q=x");
  assert.equal(dropboxReturnPath("/", "/collections/1"), "/collections/1");
  assert.equal(dropboxReturnPath("/assets/abc", "/"), "/assets/abc");
  assert.equal(dropboxReturnPath("/upload", "/"), "/upload");
  assert.equal(dropboxReturnPath("https://evil.example", "/"), "/");
  assert.equal(dropboxReturnPath(undefined, "/"), "/");
});
