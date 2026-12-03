/**
 * Sharing chosen files and collections with a Guest (batch 10-27b, item 3): the pure rules.
 * The routes, pages, and database are covered by lib/guest-share-routes.test.ts.
 */

import assert from "node:assert/strict";
import { test } from "node:test";
import { accessStampSource, pictureRoleFor, roleAccess, type Access } from "./access-grant-rules";
import { presentMediaForRole } from "./guest-preview";
import { cardDownloadAllowed } from "./card-download";
import { fileActions } from "./file-action-rules";
import { canOpenFile, seesCleanPicture } from "./mcp-vision-rules";
import { mediaAccess } from "./media-access";
import { preferencesForRole } from "./notification-rules";
import {
  canDownloadFile,
  guestDownloadFlag,
  guestFileLevel,
  guestFileStamp,
  guestShareRefusal,
  guestShareWords,
  isSharedWithGuest,
  mayShareWithGuests,
  mergeGuestFiles,
  type GuestFileGrant,
} from "./guest-share-rules";

const SHARED_VIEW = "11111111-1111-4111-8111-111111111111";
const SHARED_FULL = "22222222-2222-4222-8222-222222222222";
const OTHER = "33333333-3333-4333-8333-333333333333";
const URL = "https://res.cloudinary.com/demo/image/upload/v1/asset-library/x/photo.jpg";

function guest(files: GuestFileGrant[] = []): Access {
  return { ...roleAccess("guest"), guestFiles: files };
}

const GRANTED = guest([
  { assetId: SHARED_VIEW, level: "viewer" },
  { assetId: SHARED_FULL, level: "full" },
]);

const FLAGS = { aiTagging: true, expiry: true, photoReleases: true, embeds: true, bulk: true, branding: true };

function actions(access: Access, assetId: string, status = "approved") {
  return fileActions({ access, assetId, status, purged: false, brandingFile: false, aiTaggable: true, flags: FLAGS });
}

test("a Guest's level per file: only the files shared with them, the stronger level winning", () => {
  assert.equal(guestFileLevel(GRANTED, SHARED_VIEW), "viewer");
  assert.equal(guestFileLevel(GRANTED, SHARED_FULL), "full");
  assert.equal(guestFileLevel(GRANTED, OTHER), null);
  assert.equal(guestFileLevel(GRANTED, null), null);
  // A file in a Viewer collection and shared directly with Full access: Full access.
  assert.equal(guestFileLevel(guest([{ assetId: OTHER, level: "viewer" }, { assetId: OTHER, level: "full" }]), OTHER), "full");
  // Nobody but a Guest has a level: everyone else follows their role.
  assert.equal(guestFileLevel({ role: "viewer", guestFiles: [{ assetId: OTHER, level: "full" }] }, OTHER), null);
  assert.equal(isSharedWithGuest(GRANTED, SHARED_VIEW), true);
  assert.equal(isSharedWithGuest(GRANTED, OTHER), false);
});

test("downloads: Viewer and up always; a Guest only with Full access to that file", () => {
  assert.equal(canDownloadFile(roleAccess("viewer"), OTHER), true);
  assert.equal(canDownloadFile(GRANTED, SHARED_FULL), true);
  assert.equal(canDownloadFile(GRANTED, SHARED_VIEW), false);
  assert.equal(canDownloadFile(GRANTED, OTHER), false);
  assert.equal(canDownloadFile(guest(), SHARED_FULL), false);
  assert.deepEqual(guestDownloadFlag(GRANTED, SHARED_FULL), { guest_download: true });
  assert.deepEqual(guestDownloadFlag(GRANTED, SHARED_VIEW), {});
  assert.deepEqual(guestDownloadFlag(roleAccess("viewer"), SHARED_FULL), {});
});

test("pictures: a shared file is clean for the Guest, everything else stays watermarked", () => {
  const approved = { id: SHARED_VIEW, cloudinary_url: URL, mime_type: "image/jpeg", status: "approved" };
  assert.equal(pictureRoleFor(GRANTED, SHARED_VIEW), "viewer");
  assert.equal(pictureRoleFor(GRANTED, OTHER), "guest");
  assert.equal(presentMediaForRole(pictureRoleFor(GRANTED, SHARED_VIEW), approved).cloudinary_url, URL);
  assert.notEqual(presentMediaForRole(pictureRoleFor(GRANTED, OTHER), { ...approved, id: OTHER }).cloudinary_url, URL);
  assert.equal(seesCleanPicture({ status: "approved" }, GRANTED, SHARED_VIEW), true);
  assert.equal(seesCleanPicture({ status: "approved" }, GRANTED, OTHER), false);
});

test("restricted and expired files stay watermarked inside a share, and files waiting for review never open", () => {
  const restricted = { id: SHARED_FULL, cloudinary_url: URL, mime_type: "image/jpeg", status: "restricted", restriction_reason: "manual" };
  assert.notEqual(presentMediaForRole(pictureRoleFor(GRANTED, SHARED_FULL), restricted).cloudinary_url, URL);
  assert.equal(seesCleanPicture({ status: "restricted", restriction_reason: "release_expired" }, GRANTED, SHARED_FULL), false);
  assert.equal(seesCleanPicture({ status: "approved", expired_at: "2026-10-01" }, GRANTED, SHARED_FULL), false);
  assert.equal(canOpenFile("pending", GRANTED, SHARED_FULL), false);
  assert.equal(canOpenFile("rejected", GRANTED, SHARED_FULL), false);
  assert.equal(canOpenFile("archived", GRANTED, SHARED_FULL), false);
  // The card never offers Download on a restricted file, shared or not.
  assert.equal(cardDownloadAllowed({ status: "restricted", restriction_reason: "manual", guest_download: true }, false, false), false);
  assert.equal(cardDownloadAllowed({ status: "approved", guest_download: true }, false, false), true);
  assert.equal(cardDownloadAllowed({ status: "approved" }, false, false), false);
});

test("the picture link made for a shared file re-checks like a Viewer's (clean only while approved)", () => {
  const role = pictureRoleFor(GRANTED, SHARED_VIEW);
  const live = { status: "approved", expiredAt: null, restrictionReason: null, purged: false };
  assert.deepEqual(mediaAccess({ kind: "role", role }, live, "t_almdam_detail"), { ok: true });
  assert.deepEqual(mediaAccess({ kind: "role", role }, { ...live, status: "restricted", restrictionReason: "manual" }, "t_almdam_detail"), {
    ok: false,
    status: 403,
  });
  // Without the share, a clean link made for the Guest's own role is refused.
  assert.deepEqual(mediaAccess({ kind: "role", role: "guest" }, live, "t_almdam_detail"), { ok: false, status: 403 });
});

test("file page buttons: a Guest gets Download only with Full access, never anything else", () => {
  const full = actions(GRANTED, SHARED_FULL);
  assert.equal(full.download, true);
  assert.equal(
    Object.entries(full).filter(([key, value]) => key !== "download" && value === true).length,
    0,
    "no other button for a Guest",
  );
  assert.equal(actions(GRANTED, SHARED_VIEW).download, false);
  assert.equal(actions(GRANTED, OTHER).download, false);
  assert.equal(actions(GRANTED, SHARED_FULL, "pending").download, false);
});

test("who shares a file with a Guest: Approvers and Admins, on approved or restricted files", () => {
  assert.equal(mayShareWithGuests("approver"), true);
  assert.equal(mayShareWithGuests("admin"), true);
  assert.equal(mayShareWithGuests("contributor"), false);
  assert.equal(mayShareWithGuests("guest"), false);
  assert.equal(actions(roleAccess("approver"), OTHER).shareWithGuests, true);
  assert.equal(actions(roleAccess("approver"), OTHER, "restricted").shareWithGuests, true);
  assert.equal(actions(roleAccess("approver"), OTHER, "pending").shareWithGuests, false);
  assert.equal(actions(roleAccess("contributor"), OTHER).shareWithGuests, false);
});

test("saving a share: only active Guests, only files that can be shown; removing always works", () => {
  const file = { status: "approved", purged: false };
  const g = { role: "guest" as const, active: true };
  assert.equal(guestShareRefusal({ target: g, level: "viewer", file }), null);
  assert.equal(guestShareRefusal({ target: g, level: "full", file: { status: "restricted", purged: false } }), null);
  assert.match(guestShareRefusal({ target: { role: "viewer", active: true }, level: "viewer", file }) ?? "", /Only guests/);
  assert.match(guestShareRefusal({ target: { role: "guest", active: false }, level: "viewer", file }) ?? "", /deactivated/);
  assert.match(guestShareRefusal({ target: null, level: "viewer", file }) ?? "", /not found/);
  assert.match(guestShareRefusal({ target: g, level: "viewer", file: { status: "pending", purged: false } }) ?? "", /approved/);
  assert.match(guestShareRefusal({ target: g, level: "viewer", file: { status: "archived", purged: false } }) ?? "", /approved/);
  assert.match(guestShareRefusal({ target: g, level: "viewer", file: { status: "approved", purged: true } }) ?? "", /deleted/);
  assert.match(guestShareRefusal({ target: g, level: "viewer", file: null }) ?? "", /file was not found/);
  assert.equal(guestShareRefusal({ target: { role: "viewer", active: false }, level: "none", file }), null);
  assert.equal(guestShareWords({ subject: "Gia", from: "none", to: "full" }), "Shared with Gia (Full access)");
  assert.equal(guestShareWords({ subject: "Gia", from: "full", to: "viewer" }), "Gia: Full access → Viewer");
  assert.equal(guestShareWords({ subject: "Gia", from: "viewer", to: "none" }), "Stopped sharing with Gia");
});

test("rows merge per file, the stronger level winning; the access stamp changes with them", () => {
  assert.deepEqual(
    mergeGuestFiles([
      { asset_id: "b", level: "viewer" },
      { asset_id: "a", level: "full" },
      { asset_id: "a", level: "viewer" },
      { asset_id: "c", level: "none" },
      { asset_id: "d", level: "owner" },
    ]),
    [
      { assetId: "a", level: "full" },
      { assetId: "b", level: "viewer" },
    ],
  );
  assert.equal(guestFileStamp([]), "");
  assert.equal(guestFileStamp([{ assetId: "b", level: "viewer" }, { assetId: "a", level: "full" }]), "a:f,b:v");
  const before = accessStampSource({ role: "guest", active: true, capabilities: [] });
  const after = accessStampSource({ role: "guest", active: true, capabilities: [], guestFiles: [{ assetId: "a", level: "viewer" }] });
  assert.notEqual(before, after);
});

test("Guests can turn off the shared-with-you notice; nobody else sees that switch", () => {
  assert.ok(preferencesForRole("guest").some((item) => item.key === "shared_with_you"));
  assert.ok(!preferencesForRole("viewer").some((item) => item.key === "shared_with_you"));
  assert.ok(!preferencesForRole("admin").some((item) => item.key === "shared_with_you"));
});
