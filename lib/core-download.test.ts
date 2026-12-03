import assert from "node:assert/strict";
import test from "node:test";
import { BUILTIN_DOWNLOAD_SIZES } from "./download-sizes";
import {
  boxForSize,
  cloudinaryDownloadTransform,
  CORE_SMALLER_THAN_SIZE,
  encodeCustomSize,
  logoLimitFromPreset,
  logoSharedSizes,
  measureToPixels,
  parseDownloadFormat,
  parseDownloadSize,
} from "./core-download";

test("parseDownloadFormat accepts png/jpeg/svg and two-color print PDF", () => {
  assert.equal(parseDownloadFormat("png"), "png");
  assert.equal(parseDownloadFormat("jpg"), "jpeg");
  assert.equal(parseDownloadFormat("svg"), "svg");
  assert.equal(parseDownloadFormat("pdf"), "pdf");
  assert.equal(parseDownloadFormat("gif"), null);
});

test("simple logo sizes are width locks, and older tray sizes still parse", () => {
  assert.deepEqual(parseDownloadSize("medium"), { kind: "simple", id: "medium" });
  assert.deepEqual(parseDownloadSize("original"), { kind: "original" });
  assert.deepEqual(parseDownloadSize("web_large"), { kind: "preset", id: "web_large" });
  assert.deepEqual(parseDownloadSize("freeform:640"), { kind: "freeform", width: 640 });
  assert.deepEqual(parseDownloadSize("unnamed:256"), { kind: "unnamed", longEdge: 256 });
  assert.deepEqual(parseDownloadSize("1600"), { kind: "unnamed", longEdge: 1600 });
  assert.equal(parseDownloadSize("freeform:9000"), null);
  const wide = boxForSize({ kind: "simple", id: "medium" }, 2000, 960);
  assert.deepEqual(wide, { width: 1000, height: 480 });
  assert.equal(cloudinaryDownloadTransform({ kind: "simple", id: "medium" }, "png"), "c_limit,w_1000,h_8000,f_png");
  assert.equal(CORE_SMALLER_THAN_SIZE.includes("full original"), true);
  assert.equal(cloudinaryDownloadTransform({ kind: "freeform", width: 640 }, "jpeg"), "c_scale,w_640,f_jpg");
  assert.equal(cloudinaryDownloadTransform({ kind: "preset", id: "social" }, "png"), "c_limit,w_1080,h_1080,f_png");
});

test("custom size converts units, bounds pixels, and sets DPI without a client transform", () => {
  assert.equal(measureToPixels(8, "in", 300), 2400);
  assert.equal(measureToPixels(10, "cm", 300), 1181);
  assert.equal(measureToPixels(25.4, "mm", 72), 72);
  assert.equal(measureToPixels(100, "in", 300), null);
  assert.equal(measureToPixels(10.5, "px", 72), null);
  assert.equal(measureToPixels(0, "px", 300), null);
  const encoded = encodeCustomSize("width", 2400, 300);
  assert.equal(encoded, "custom:w:2400:dpi:300");
  assert.deepEqual(parseDownloadSize(encoded), { kind: "custom", axis: "width", px: 2400, dpi: 300 });
  assert.deepEqual(parseDownloadSize("custom:h:800"), { kind: "custom", axis: "height", px: 800, dpi: null });
  assert.equal(parseDownloadSize("custom:w:2400:dpi:96"), null);
  assert.equal(parseDownloadSize("custom:w:9000"), null);
  assert.equal(encodeCustomSize("width", 9000, null), null);
  for (const raw of ["c_scale,w_10", "c_limit,w_100/f_png", "fl_attachment:secret", "shared:../etc", "custom:w:10:dn_300"]) {
    assert.equal(parseDownloadSize(raw), null, raw);
  }
  assert.equal(
    cloudinaryDownloadTransform({ kind: "custom", axis: "width", px: 2400, dpi: 300 }, "png"),
    "c_scale,w_2400/c_limit,w_8000,h_8000,f_png/dn_300",
  );
  assert.equal(
    cloudinaryDownloadTransform({ kind: "custom", axis: "height", px: 800, dpi: null }, "jpeg"),
    "c_scale,h_800/c_limit,w_8000,h_8000,f_jpg",
  );
});

test("more sizes keep logo-safe download presets and drop crops", () => {
  const kept = logoSharedSizes(BUILTIN_DOWNLOAD_SIZES).map((size) => size.slug);
  assert.deepEqual(kept, ["web-large", "email-header", "small-preview", "print-300", "logo-png"]);
  assert.equal(logoLimitFromPreset({ slug: "social-square", max_width: 1080, max_height: 1080, crop_aspect: "1:1" }), null);
  assert.equal(
    logoLimitFromPreset({
      slug: "facebook-profile",
      name: "Facebook profile",
      max_width: 180,
      max_height: 180,
      crop_aspect: null,
      transform: "c_lfill,w_180,h_180",
    }),
    null,
  );
  const profile = logoLimitFromPreset({
    slug: "google-profile",
    name: "Google profile",
    max_width: 250,
    max_height: null,
    crop_aspect: null,
    use_line: "Google profile photo",
  });
  assert.deepEqual(profile, { maxWidth: 250, maxHeight: null });
  const listed = logoSharedSizes([
    {
      slug: "email-signature",
      name: "Email signature",
      max_width: 300,
      max_height: null,
      use_line: "Email signatures",
    },
  ]);
  assert.equal(listed[0]?.name, "Email signature");
  assert.deepEqual(parseDownloadSize("shared:email-signature"), { kind: "shared", slug: "email-signature" });
  assert.throws(() => cloudinaryDownloadTransform({ kind: "shared", slug: "email-signature" }, "png"));
  assert.equal(boxForSize({ kind: "shared", slug: "email-signature" }, 1000, 400), null);
});
