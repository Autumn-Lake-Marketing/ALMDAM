import assert from "node:assert/strict";
import test from "node:test";
import { coverScore, pickCoverAssetId, pickTwoColorSources, sortByCoverPreference } from "./core-cover";

test("two-color SVG beats SVG beats two-color raster beats Black raster beats Light", () => {
  const items = [
    { id: "pdf", filename: "logo.ai", mime_type: "application/postscript", label: "Two Color" },
    { id: "light", filename: "logo-light.png", mime_type: "image/png", label: "Light" },
    { id: "black", filename: "logo-black.png", mime_type: "image/png", label: "Black" },
    { id: "two-png", filename: "Al_TwoColor.png", mime_type: "image/png", label: "Two Color" },
    { id: "svg", filename: "logo.svg", mime_type: "image/svg+xml", label: "Orange" },
    { id: "two-svg", filename: "Al_TwoColor.svg", mime_type: "image/svg+xml", label: "Stacked · Two Color" },
  ];
  assert.equal(pickCoverAssetId(items), "two-svg");
  assert.equal(pickCoverAssetId(items.filter((i) => i.id !== "two-svg")), "svg");
  assert.equal(pickCoverAssetId(items.filter((i) => !i.id.includes("svg") && i.id !== "pdf")), "two-png");
  assert.equal(pickCoverAssetId(items.filter((i) => i.id === "light" || i.id === "black" || i.id === "pdf")), "black");
  assert.ok(coverScore(items[0]) > coverScore(items[2]));
});

test("never picks .ai/.pdf/.eps when a raster or SVG exists", () => {
  const items = [
    { id: "ai", filename: "mark.ai", mime_type: "application/illustrator", label: "Black" },
    { id: "pdf", filename: "mark.pdf", mime_type: "application/pdf", label: "Black · Print" },
    { id: "png", filename: "mark.png", mime_type: "image/png", label: "Black" },
  ];
  assert.equal(pickCoverAssetId(items), "png");
});

test("Wordmark / Tagline / Stacked-style kits", () => {
  assert.equal(
    pickCoverAssetId([
      { id: "wm-maroon", filename: "AL_SingleColor_WORDMARK-01.png", mime_type: "image/png", label: "Single Color · Maroon" },
      { id: "wm-black", filename: "AL_SingleColor_WORDMARK-01.png", mime_type: "image/png", label: "Single Color · Black" },
      { id: "wm-light", filename: "AL_SingleColor_WORDMARK-01.png", mime_type: "image/png", label: "Single Color · Light" },
      { id: "wm-pdf", filename: "AL_SingleColor_WORDMARK.pdf", mime_type: "application/pdf", label: "Single Color · Black · Print" },
    ]),
    "wm-black",
  );
  assert.equal(
    pickCoverAssetId([
      { id: "tg-light", filename: "AL_Tagline_Light-01.png", mime_type: "image/png", label: "Light" },
      { id: "tg-black", filename: "AL_Tagline_Black-01.png", mime_type: "image/png", label: "Black" },
      { id: "tg-svg", filename: "AL_Tagline_Orange.svg", mime_type: "image/svg+xml", label: "Orange" },
    ]),
    "tg-svg",
  );
  assert.equal(
    pickCoverAssetId([
      { id: "st-pdf", filename: "AL_SingleColor_Corporate_Stacked.pdf", mime_type: "application/pdf", label: "Stacked · Black · Print" },
      { id: "st-light", filename: "AL_SingleColor_Corporate_Stacked-01.png", mime_type: "image/png", label: "Stacked · Light" },
      { id: "st-black", filename: "AL_SingleColor_Corporate_Stacked-01.png", mime_type: "image/png", label: "Stacked · Black" },
      { id: "st-two-svg", filename: "AL_TwoColor_corporateLogos_stacked.svg", mime_type: "image/svg+xml", label: "Stacked · Two Color" },
    ]),
    "st-two-svg",
  );
});

test("sortByCoverPreference puts print last", () => {
  const sorted = sortByCoverPreference([
    { id: "pdf", filename: "a.pdf", mime_type: "application/pdf", label: "Black · Print" },
    { id: "png", filename: "a.png", mime_type: "image/png", label: "Black" },
  ]);
  assert.equal(sorted[0].id, "png");
});

test("pickTwoColorSources prefers Two Color raster over Print PDF", () => {
  const picked = pickTwoColorSources([
    { id: "black", filename: "AL_Black.png", mime_type: "image/png", label: "Black" },
    { id: "pdf", filename: "AL_TwoColor.pdf", mime_type: "application/pdf", label: "Two Color · Print" },
    { id: "png", filename: "AL_TwoColor.png", mime_type: "image/png", label: "Two Color" },
    { id: "maroon", filename: "AL_Maroon.png", mime_type: "image/png", label: "Maroon" },
  ]);
  assert.equal(picked.preview?.id, "png");
  assert.equal(picked.raster?.id, "png");
  assert.equal(picked.pdf?.id, "pdf");
  assert.equal(picked.svg, null);
});

test("pickTwoColorSources matches TwoColor filename, Full Color, and multicolor", () => {
  assert.equal(
    pickTwoColorSources([
      { id: "a", filename: "Al_TwoColor.png", mime_type: "image/png", label: "Horizontal" },
    ]).raster?.id,
    "a",
  );
  assert.equal(
    pickTwoColorSources([
      { id: "b", filename: "mark.png", mime_type: "image/png", label: "Digital · Full Color" },
    ]).raster?.id,
    "b",
  );
  assert.equal(
    pickTwoColorSources([
      { id: "c", filename: "mark.png", mime_type: "image/png", label: "multicolor" },
    ]).raster?.id,
    "c",
  );
});

test("pickTwoColorSources falls back to SVG then PDF; ignores mono-only kits", () => {
  assert.equal(
    pickTwoColorSources([
      { id: "svg", filename: "AL_TwoColor.svg", mime_type: "image/svg+xml", label: "Stacked · Two Color" },
      { id: "pdf", filename: "AL_TwoColor.pdf", mime_type: "application/pdf", label: "Two Color · Print" },
    ]).preview?.id,
    "svg",
  );
  assert.equal(
    pickTwoColorSources([
      { id: "pdf", filename: "AL_TwoColor.pdf", mime_type: "application/pdf", label: "Two Color · Print" },
    ]).preview?.id,
    "pdf",
  );
  assert.equal(
    pickTwoColorSources([
      { id: "black", filename: "logo-black.png", mime_type: "image/png", label: "Black" },
      { id: "orange", filename: "logo-orange.png", mime_type: "image/png", label: "Orange" },
    ]).preview,
    null,
  );
});
