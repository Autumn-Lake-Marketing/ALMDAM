import assert from "node:assert/strict";
import test from "node:test";
import { EMPTY_MEDIA } from "./media";
import {
  coreAssetBrandHref,
  coreAssetHref,
  coreAssetTitle,
  coreBrandHref,
  defaultCoreLayout,
  deliveryForFile,
  deliveryForFormat,
  digitalAssetLabel,
  groupBrandLayouts,
  layoutFromSlug,
  parseCoreLayout,
  previewTileMatte,
  withLayoutPrefix,
} from "./core-layout";

const cases: [string, string][] = [
  ["Al_AliceManor_SecondaryStacked-01.png", "Secondary Stacked"],
  ["Al_AliceManor_SecondaryHorizontal-01.png", "Secondary Horizontal"],
  ["SecondaryHorizontalTagline.svg", "Secondary Horizontal Tagline"],
  ["StackedTagline.pdf", "Stacked Tagline"],
  ["Corporate · Stacked", "Stacked"],
  ["Corporate · Secondary Horizontal Tagline", "Secondary Horizontal Tagline"],
  ["Corporate · Icon", "Icon"],
  ["Corporate · Wordmark", "Wordmark"],
  ["Corporate · Tagline", "Tagline"],
  ["FBCover.png", "Digital"],
  ["Facebook profile.png", "Digital"],
  ["Google-Profile.png", "Digital"],
  ["GBP.png", "Digital"],
  ["logo.png", "Other"],
];

test("parseCoreLayout names layouts, including glued words and digital files", () => {
  for (const [input, layout] of cases) {
    assert.equal(parseCoreLayout(input), layout, input);
  }
  assert.equal(
    parseCoreLayout("logo-black.png", "Facility · Alice Manor"),
    "Other",
  );
  assert.equal(
    parseCoreLayout("Al_AliceManor_SecondaryStacked-01.png", "Facility · Alice Manor"),
    "Secondary Stacked",
  );
  assert.equal(parseCoreLayout("cover.png", "Corporate · Horizontal", "digital", "Facebook"), "Digital");
});

test("layout labels are prefixed once", () => {
  assert.equal(withLayoutPrefix("Secondary Stacked", "Black"), "Secondary Stacked · Black");
  assert.equal(withLayoutPrefix("Secondary Stacked", "Black · Print"), "Secondary Stacked · Black · Print");
  assert.equal(
    withLayoutPrefix("Secondary Stacked", "Secondary Stacked · Black"),
    "Secondary Stacked · Black",
  );
  assert.equal(withLayoutPrefix("Other", "Black"), "Black");
  assert.equal(withLayoutPrefix("Horizontal", ""), "Horizontal");
});

test("default layout is Stacked, then Horizontal, then the first strip item", () => {
  assert.equal(defaultCoreLayout(["Horizontal", "Icon", "Stacked"]), "Stacked");
  assert.equal(defaultCoreLayout(["Icon", "Horizontal"]), "Horizontal");
  assert.equal(defaultCoreLayout(["Wordmark", "Icon"]), "Icon");
  assert.equal(layoutFromSlug("secondary-stacked", ["Stacked", "Secondary Stacked"]), "Secondary Stacked");
  assert.equal(layoutFromSlug("missing", ["Horizontal", "Icon"]), "Horizontal");
});

test("delivery notes follow the file type, and a measured PNG without alpha is not called transparent", () => {
  assert.equal(deliveryForFormat("png").label, "Transparent background");
  assert.equal(deliveryForFormat("svg").label, "Transparent background");
  assert.equal(deliveryForFormat("jpeg").label, "White background");
  assert.equal(deliveryForFormat("pdf").label, "Print file (vector)");
  assert.equal(deliveryForFile("image/png", "logo.png", null).kind, "transparent");
  assert.equal(deliveryForFile("image/png", "logo.png", false).kind, "white");
  assert.equal(deliveryForFile("image/svg+xml", "logo.svg", null).kind, "transparent");
  assert.equal(deliveryForFile("application/pdf", "logo.pdf", null).label, "Print file (vector)");
  assert.equal(deliveryForFile("image/jpeg", "logo.jpg", null).label, "White background");
});

test("digital files get plain names", () => {
  assert.equal(digitalAssetLabel("FBCover.png", "Digital"), "Facebook cover");
  assert.equal(digitalAssetLabel("fb-profile.png", ""), "Facebook profile");
  assert.equal(digitalAssetLabel("Google profile.png", "Digital"), "Google profile");
});

test("brand href sends Corporate to one page and a facility to its own page", () => {
  assert.equal(
    coreBrandHref({ id: "kit-stacked", name: "Corporate · Stacked" }),
    "/branding/brand/corporate?layout=stacked",
  );
  assert.equal(
    coreBrandHref({ id: "kit-alice", name: "Facility · Alice Manor" }, { from: "type=core" }),
    "/branding/brand/kit-alice?from=type%3Dcore",
  );
});

test("a core asset (one logo layout in a kit) has its own page, a title, and a brand-page link at its layout", () => {
  assert.equal(coreAssetHref("ca-1"), "/branding/assets/ca-1");
  const alice = { kit_id: "kit-alice", kit_name: "Facility · Alice Manor", layout: "Secondary Stacked" };
  assert.equal(coreAssetTitle(alice), "Alice Manor · Secondary Stacked");
  assert.equal(coreAssetBrandHref(alice), "/branding/brand/kit-alice?layout=secondary-stacked");
  const corporate = { kit_id: "kit-stacked", kit_name: "Corporate · Stacked", layout: "Stacked" };
  assert.equal(coreAssetTitle(corporate), "Corporate · Stacked");
  assert.equal(coreAssetBrandHref(corporate), "/branding/brand/corporate?layout=stacked");
  const other = { kit_id: "kit-x", kit_name: "Facility · Windsor", layout: "Other" };
  assert.equal(coreAssetTitle(other), "Windsor");
  assert.equal(coreAssetBrandHref(other), "/branding/brand/kit-x");
});

test("facility files group by layout and Other is last", () => {
  const groups = groupBrandLayouts([
    {
      id: "kit-1",
      name: "Facility · Alice Manor",
      variants: [
        file("a", "Al_AliceManor_Horizontal-01.png", "Two Color", 0),
        file("b", "Al_AliceManor_SecondaryStacked-01.png", "Black", 1),
        file("c", "FBCover.png", "Digital", 2),
        file("d", "notes.png", "Other file", 3),
      ],
    },
  ]);
  assert.deepEqual(
    groups.map((group) => group.layout),
    ["Horizontal", "Secondary Stacked", "Digital", "Other"],
  );
  assert.equal(groups[1]?.variants[0]?.id, "b");
});

test("preview tiles are white, and white or light art uses a dark tile", () => {
  assert.equal(previewTileMatte("AL_Tagline_White.svg", "White"), "black");
  assert.equal(previewTileMatte("logo-light.png", "Secondary"), "black");
  assert.equal(previewTileMatte("stacked.png", "Full color"), "white");
  assert.equal(previewTileMatte("highlight.png"), "white");
});

function file(id: string, filename: string, label: string, position: number) {
  return {
    id,
    filename,
    mime_type: "image/png",
    label,
    position,
    cloudinary_url: "https://example.test/file.png",
    media: EMPTY_MEDIA,
  };
}
