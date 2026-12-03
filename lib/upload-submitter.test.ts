import assert from "node:assert/strict";
import test from "node:test";
import {
  anonymousDuplicateMatch,
  isUploadGalleryAssetEligible,
  isUploadSubmitterKey,
  newUploadSubmitterKey,
  resolveUploadSubmitterKey,
  UPLOAD_SUBMITTER_MAX_AGE,
  uploadSubmitterCookieName,
  uploadSubmitterCookieOptions,
  uploadSubmitterHashInput,
} from "./upload-submitter";

test("submitter cookie name is per link and does not contain the token", () => {
  const a = uploadSubmitterCookieName("tokenA");
  const b = uploadSubmitterCookieName("tokenB");
  assert.match(a, /^almdam_us_[0-9a-f]{16}$/);
  assert.notEqual(a, b);
  assert.equal(a, uploadSubmitterCookieName("tokenA"));
  assert.equal(a.includes("tokenA"), false);
});

test("submitter keys are 32 random bytes in base64url", () => {
  const k1 = newUploadSubmitterKey();
  const k2 = newUploadSubmitterKey();
  assert.equal(k1.length, 43);
  assert.notEqual(k1, k2);
  const cases: [unknown, boolean][] = [
    [k1, true],
    ["A".repeat(43), true],
    ["A".repeat(42), false],
    ["A".repeat(44), false],
    ["A".repeat(42) + "=", false],
    ["A".repeat(42) + "/", false],
    ["", false],
    [null, false],
    [undefined, false],
    [123, false],
  ];
  for (const [value, ok] of cases) assert.equal(isUploadSubmitterKey(value), ok, String(value));
});

test("resolve keeps a good key and replaces a bad or missing one", () => {
  const good = newUploadSubmitterKey();
  assert.deepEqual(resolveUploadSubmitterKey(good), { key: good, issued: false });
  for (const bad of [undefined, null, "", "short", "x".repeat(43) + "!"]) {
    const out = resolveUploadSubmitterKey(bad);
    assert.equal(out.issued, true);
    assert.equal(isUploadSubmitterKey(out.key), true);
  }
});

test("hash input is versioned and keeps the key", () => {
  assert.equal(uploadSubmitterHashInput("abc"), "upload-submitter:v1:abc");
});

test("cookie options are httpOnly, Lax, long-lived, Secure in production", () => {
  assert.deepEqual(uploadSubmitterCookieOptions(true), {
    httpOnly: true,
    sameSite: "lax",
    secure: true,
    path: "/",
    maxAge: UPLOAD_SUBMITTER_MAX_AGE,
  });
  assert.equal(uploadSubmitterCookieOptions(false).secure, false);
  assert.equal(UPLOAD_SUBMITTER_MAX_AGE, 180 * 24 * 60 * 60);
});

test("upload-link shared gallery shows approved, unexpired files only", () => {
  const cases: [{ status: string; expired_at?: string | null }, boolean][] = [
    [{ status: "approved" }, true],
    [{ status: "approved", expired_at: null }, true],
    [{ status: "approved", expired_at: "2026-10-01" }, false],
    [{ status: "pending" }, false],
    [{ status: "rejected" }, false],
    [{ status: "restricted" }, false],
    [{ status: "archived" }, false],
  ];
  for (const [asset, ok] of cases) assert.equal(isUploadGalleryAssetEligible(asset), ok, JSON.stringify(asset));
});

test("anonymous duplicate matches carry no URL, public id, or size", () => {
  const out = anonymousDuplicateMatch({
    id: "a1",
    filename: "photo.jpg",
    mime_type: "image/jpeg",
    status: "pending",
    kind: "hash",
    cloudinary_url: "https://res.cloudinary.com/x/image/upload/v1/asset-library/a1.jpg",
    cloudinary_public_id: "asset-library/a1",
    file_size_bytes: 1234,
  });
  assert.deepEqual(out, {
    id: "a1",
    filename: "photo.jpg",
    mime_type: "image/jpeg",
    status: "pending",
    kind: "hash",
    cloudinary_url: "",
    file_size_bytes: 0,
  });
  assert.equal(JSON.stringify(out).includes("cloudinary.com"), false);
});
