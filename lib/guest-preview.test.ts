import assert from "node:assert/strict";
import test from "node:test";
import { watermarkOverlayId } from "./cloudinary";
import { assetNeedsProtectedPreview, presentMediaForRole } from "./guest-preview";

const photo = {
  id: "file-1",
  cloudinary_url: "https://res.cloudinary.com/demo/image/upload/v1/folder/photo.jpg",
  cloudinary_public_id: "folder/photo",
  mime_type: "image/jpeg",
  status: "restricted" as const,
  expired_at: null,
  restriction_reason: "manual" as const,
};

test("viewers get a tiled preview and no clean public id", () => {
  const shown = presentMediaForRole("viewer", photo);
  assert.match(shown.cloudinary_url, new RegExp(`l_${watermarkOverlayId()}`));
  assert.match(shown.cloudinary_url, /c_limit,w_1200,q_auto:low/);
  assert.equal(shown.cloudinary_url.includes("/upload/v1/"), false);
  assert.equal(shown.cloudinary_public_id, "");
  const contributor = presentMediaForRole("contributor", photo);
  assert.match(contributor.cloudinary_url, /fl_tiled/);
  const guest = presentMediaForRole("guest", photo);
  assert.match(guest.cloudinary_url, /fl_tiled/);
  // Since Oct 27, 2026 (item 9) the mark repeats "Autumn Lake" too, tiled, never the old centred line.
  assert.match(guest.cloudinary_url, /l_text:Arial_\d+_bold:Autumn%20Lake,[^/]*fl_tiled/);
  assert.equal(guest.cloudinary_url.includes("Preview%20only"), false);
});

test("approvers and admins keep the clean file", () => {
  for (const role of ["approver", "admin"] as const) {
    const shown = presentMediaForRole(role, photo);
    assert.equal(shown.cloudinary_url, photo.cloudinary_url);
    assert.equal(shown.cloudinary_public_id, photo.cloudinary_public_id);
  }
});

test("approved files stay clean for viewers; guests get the same tiled tree mark as restricted files (item 8)", () => {
  const approved = { ...photo, status: "approved" as const, restriction_reason: null };
  const viewer = presentMediaForRole("viewer", approved);
  assert.equal(viewer.cloudinary_url, approved.cloudinary_url);
  const guest = presentMediaForRole("guest", approved);
  assert.match(guest.cloudinary_url, new RegExp(`l_${watermarkOverlayId()}`));
  assert.match(guest.cloudinary_url, /fl_tiled/);
  assert.equal(guest.cloudinary_url.includes("Preview%20only"), false, "not the old text line");
  assert.equal(guest.cloudinary_url.includes("g_center"), false, "nothing placed in the middle that a crop could cut out");
  assert.equal(guest.cloudinary_public_id, "");
  // The very same picture a viewer gets for a restricted file.
  assert.equal(guest.cloudinary_url, presentMediaForRole("viewer", { ...approved, status: "restricted", restriction_reason: "manual" }).cloudinary_url);
  for (const mime of ["video/mp4", "application/pdf", "image/svg+xml"]) {
    const file = { ...approved, mime_type: mime, cloudinary_url: approved.cloudinary_url.replace(".jpg", mime === "video/mp4" ? ".mp4" : mime === "application/pdf" ? ".pdf" : ".svg") };
    const shown = presentMediaForRole("guest", file);
    assert.match(shown.cloudinary_url, /fl_tiled/, mime);
    assert.notEqual(shown.mime_type, mime === "image/svg+xml" ? "image/svg+xml" : mime, `${mime}: shown as a still`);
  }
});

test("expired files count as restricted even before the status flips", () => {
  assert.equal(assetNeedsProtectedPreview({ status: "approved", expired_at: "2026-10-01" }), true);
  assert.equal(assetNeedsProtectedPreview({ status: "approved", restriction_reason: "asset_expired" }), true);
  assert.equal(assetNeedsProtectedPreview({ status: "approved" }), false);
});

test("assetNeedsProtectedPreview covers every status that is not approved", () => {
  for (const status of ["pending", "rejected", "archived", "restricted"]) {
    assert.equal(assetNeedsProtectedPreview({ status }), true, status);
  }
  assert.equal(assetNeedsProtectedPreview({ status: "approved" }), false);
});
