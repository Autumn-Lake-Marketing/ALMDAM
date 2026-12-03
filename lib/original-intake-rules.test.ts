import assert from "node:assert/strict";
import test from "node:test";
import { engineDraws, storesOriginalInR2 } from "./original-intake-rules";

test("every file keeps its original in R2; without R2 nothing can be stored", () => {
  assert.equal(storesOriginalInR2({ r2Originals: true }), true);
  assert.equal(storesOriginalInR2({ r2Originals: false }), false);
});

test("files the engine draws get previews; videos, HEIC, BMP, PSD, documents, and huge files are Original only (never Cloudinary)", () => {
  for (const mime of ["image/jpeg", "image/png", "image/webp", "image/gif", "image/tiff", "image/svg+xml", "application/pdf"]) {
    assert.equal(engineDraws({ mime, size: 9_000_000 }), true, mime);
    assert.equal(engineDraws({ mime, size: 120 * 1024 * 1024 }), true, `${mime} (big)`);
  }
  for (const mime of ["video/mp4", "image/heic", "image/bmp", "image/vnd.adobe.photoshop", "application/zip", ""]) {
    assert.equal(engineDraws({ mime, size: 1_000_000 }), false, mime || "(no type)");
  }
  assert.equal(engineDraws({ mime: "image/jpeg", size: 151 * 1024 * 1024 }), false, "over the engine's 150 MB source cap");
  assert.equal(engineDraws({ mime: "image/jpeg", size: null }), false, "size unknown");
});
