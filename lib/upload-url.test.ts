import assert from "node:assert/strict";
import { test } from "node:test";
import { checkUploadedFileUrl, isSignedUploadPublicId, mimeFitsResourceType } from "./upload-url";

const ID = "asset-library/alice-manor/3f2c9a1e-0b7d-4c55-9a51-2d0f7b6c1e44";
const CLOUD = "almdam";

test("checkUploadedFileUrl accepts our own plain upload URL", () => {
  const cases: [string, string][] = [
    [`https://res.cloudinary.com/${CLOUD}/image/upload/v1700000000/${ID}.jpg`, "image"],
    [`https://res.cloudinary.com/${CLOUD}/image/upload/${ID}.png`, "image"],
    [`https://res.cloudinary.com/${CLOUD}/video/upload/v12/${ID}.mp4`, "video"],
    [`https://res.cloudinary.com/${CLOUD}/raw/upload/v12/${ID}`, "raw"],
  ];
  for (const [url, type] of cases) {
    assert.deepEqual(checkUploadedFileUrl({ url, publicId: ID, cloudName: CLOUD }), { ok: true, resourceType: type }, url);
  }
});

test("checkUploadedFileUrl refuses other hosts, clouds, ids and shapes", () => {
  const bad = [
    `http://res.cloudinary.com/${CLOUD}/image/upload/v1/${ID}.jpg`,
    `https://res.cloudinary.com.evil.test/${CLOUD}/image/upload/v1/${ID}.jpg`,
    `https://evil.test/${CLOUD}/image/upload/v1/${ID}.jpg`,
    `https://169.254.169.254/latest/meta-data`,
    `https://res.cloudinary.com/othercloud/image/upload/v1/${ID}.jpg`,
    `https://res.cloudinary.com/${CLOUD}/image/upload/c_fill,w_10/v1/${ID}.jpg`,
    `https://res.cloudinary.com/${CLOUD}/image/upload/v1/${ID}.jpg?x=1`,
    `https://res.cloudinary.com:8443/${CLOUD}/image/upload/v1/${ID}.jpg`,
    `https://user:pw@res.cloudinary.com/${CLOUD}/image/upload/v1/${ID}.jpg`,
    `https://res.cloudinary.com/${CLOUD}/image/fetch/https://evil.test/a.jpg`,
    `https://res.cloudinary.com/${CLOUD}/image/upload/v1/asset-library/alice-manor/other.jpg`,
    "not a url",
  ];
  for (const url of bad) {
    assert.equal(checkUploadedFileUrl({ url, publicId: ID, cloudName: CLOUD }).ok, false, url);
  }
  assert.equal(
    checkUploadedFileUrl({ url: `https://res.cloudinary.com/${CLOUD}/image/upload/v1/${ID}.jpg`, publicId: ID, cloudName: "" }).ok,
    false,
  );
});

test("isSignedUploadPublicId", () => {
  assert.equal(isSignedUploadPublicId(ID), true);
  assert.equal(isSignedUploadPublicId("asset-library/unassigned/3f2c9a1e-0b7d-4c55-9a51-2d0f7b6c1e44"), true);
  assert.equal(isSignedUploadPublicId("asset-library/corporate/../x"), false);
  assert.equal(isSignedUploadPublicId("3f2c9a1e-0b7d-4c55-9a51-2d0f7b6c1e44"), false);
});

test("mimeFitsResourceType", () => {
  const cases: [string, "image" | "video" | "raw", boolean][] = [
    ["image/jpeg", "image", true],
    ["application/pdf", "image", true],
    ["video/mp4", "image", false],
    ["video/mp4", "video", true],
    ["audio/mpeg", "video", true],
    ["image/png", "video", false],
    ["application/zip", "raw", true],
    ["image/png", "raw", false],
    ["video/mp4", "raw", false],
  ];
  for (const [mime, type, expected] of cases) assert.equal(mimeFitsResourceType(mime, type), expected, `${mime} ${type}`);
});
