import assert from "node:assert/strict";
import test from "node:test";
import {
  isCoreAsset,
  isCoreVariant,
  renditionDeliveryUrl,
  renditionTransform,
  resolveTagSource,
} from "./ai-tag-source";

const URL = "https://res.cloudinary.com/democloud/image/upload/v1/asset-library/file";

test("resolveTagSource: PNG and JPEG use the original", () => {
  assert.equal(resolveTagSource({ mimeType: "image/png" }), "original");
  assert.equal(resolveTagSource({ mimeType: "image/jpeg" }), "original");
  assert.equal(resolveTagSource({ mime_type: "IMAGE/JPEG" }), "original");
});

test("resolveTagSource: PDF and SVG use a rendition", () => {
  assert.equal(resolveTagSource({ mimeType: "application/pdf" }), "rendition");
  assert.equal(resolveTagSource({ mimeType: "image/svg+xml" }), "rendition");
  assert.equal(resolveTagSource({ mime_type: "image/svg+xml; charset=utf-8" }), "rendition");
});

test("resolveTagSource: Core and unsupported types are skipped", () => {
  assert.equal(
    resolveTagSource({ mimeType: "image/png", uploadedBy: "core-folder-import" }),
    "skip",
  );
  assert.equal(
    resolveTagSource({ mimeType: "application/pdf", uploaded_by: "core-folder-import" }),
    "skip",
  );
  assert.equal(
    resolveTagSource({ mimeType: "image/svg+xml", uploadedBy: "core-folder-import" }),
    "skip",
  );
  assert.equal(resolveTagSource({ mimeType: "video/mp4" }), "skip");
  assert.equal(resolveTagSource({ mimeType: "application/postscript" }), "skip");
  assert.equal(resolveTagSource({ mimeType: "" }), "skip");
});

test("isCoreAsset is only the core-folder import label", () => {
  assert.equal(isCoreAsset({ uploadedBy: "core-folder-import" }), true);
  assert.equal(isCoreAsset({ uploaded_by: "core-folder-import" }), true);
  assert.equal(isCoreAsset({ uploadedBy: "Ada" }), false);
  assert.equal(isCoreAsset({ uploadedBy: null }), false);
  assert.equal(isCoreAsset({}), false);
  assert.equal(isCoreAsset({ uploadedBy: "core-folder-import " }), false);
});

test("isCoreVariant includes kit membership and leaves isCoreAsset alone", () => {
  const kitMember = { uploadedBy: "Ada", coreKitId: "kit-1" };
  assert.equal(isCoreVariant({ uploadedBy: "core-folder-import" }), true);
  assert.equal(isCoreVariant(kitMember), true);
  assert.equal(isCoreVariant({ uploaded_by: "Ada", core_kit_id: "kit-1" }), true);
  assert.equal(isCoreVariant({ uploadedBy: "Ada" }), false);
  assert.equal(isCoreAsset(kitMember), false);
});

test("rendition transform and delivery URL", () => {
  assert.equal(renditionTransform("application/pdf"), "pg_1,c_limit,w_1600,f_jpg");
  assert.equal(renditionTransform("image/svg+xml"), "c_limit,w_1600,f_png");
  assert.equal(renditionTransform("image/png"), null);
  assert.equal(
    renditionDeliveryUrl(`${URL}.pdf`, "application/pdf"),
    `${URL.replace("/upload/", "/upload/pg_1,c_limit,w_1600,f_jpg/")}.pdf`,
  );
  assert.equal(
    renditionDeliveryUrl(`${URL}.svg`, "image/svg+xml"),
    `${URL.replace("/upload/", "/upload/c_limit,w_1600,f_png/")}.svg`,
  );
  assert.equal(renditionDeliveryUrl("https://example.com/file.pdf", "application/pdf"), null);
});
