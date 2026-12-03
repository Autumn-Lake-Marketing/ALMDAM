import assert from "node:assert/strict";
import test from "node:test";
import { pickMonoMaster, recolorRgba, studioColorChoices, uploadedForSwatch } from "./core-recolor";

const black = {
  id: "black",
  filename: "AL_SingleColor_Secondary_Horizontal-01.png",
  mime_type: "image/png",
  label: "Horizontal · Black",
  cloudinary_url: "https://res.example/black.png",
};
const light = {
  id: "light",
  filename: "AL_SingleColor_Secondary_Horizontal-01.png",
  mime_type: "image/png",
  label: "Horizontal · Light",
  cloudinary_url: "https://res.example/light.png",
};
const two = {
  id: "two",
  filename: "Al_TwoColor_CorporateLogos.png",
  mime_type: "image/png",
  label: "Two Color",
  cloudinary_url: "https://res.example/two.png",
};
const print = {
  id: "print",
  filename: "AL_SingleColor_Secondary_Horizontal.pdf",
  mime_type: "application/pdf",
  label: "Horizontal · Black · Print",
  cloudinary_url: "https://res.example/black.pdf",
};
const svg = {
  id: "svg",
  filename: "AL_TwoColor_corporateLogos_stacked.svg",
  mime_type: "image/svg+xml",
  label: "Stacked · Two Color",
  cloudinary_url: "https://res.example/two.svg",
};

test("pickMonoMaster prefers black raster over two-color and print", () => {
  const picked = pickMonoMaster([two, print, light, black]);
  assert.equal(picked?.id, "black");
});

test("pickMonoMaster prefers black SVG over black PNG", () => {
  const blackSvg = {
    id: "bsvg",
    filename: "logo-black.svg",
    mime_type: "image/svg+xml",
    label: "Black",
    cloudinary_url: "https://res.example/black.svg",
  };
  assert.equal(pickMonoMaster([black, blackSvg])?.id, "bsvg");
});

test("Secondary Horizontal without SVG offers Full color then four brand swatches", () => {
  const twoPdf = {
    id: "twopdf",
    filename: "AL_TwoColor.pdf",
    mime_type: "application/pdf",
    label: "Two Color · Print",
    cloudinary_url: "https://res.example/two.pdf",
  };
  const choices = studioColorChoices([print, black, light, two, twoPdf], {
    tintable: false,
    masterSvgAssetId: null,
  });
  assert.deepEqual(
    choices.map((c) => c.id),
    ["full", "black", "white", "orange", "maroon"],
  );
  assert.equal(choices.find((c) => c.id === "full")?.kind, "uploaded");
  assert.equal(choices.find((c) => c.id === "full")?.variantKey, "uploaded:two");
  assert.equal(choices.find((c) => c.id === "full")?.pdfVariantKey, "uploaded:twopdf");
  assert.equal(choices.find((c) => c.id === "black")?.kind, "uploaded");
  assert.equal(choices.find((c) => c.id === "white")?.kind, "uploaded");
  assert.equal(choices.find((c) => c.id === "orange")?.kind, "swatch");
  assert.equal(choices.find((c) => c.id === "maroon")?.variantKey, "swatch:#751c1b");
});

test("SVG tintable kits keep Full color upload plus swatch keys for live SVG preview", () => {
  const choices = studioColorChoices([svg, black, light, two], {
    tintable: true,
    masterSvgAssetId: "svg",
  });
  assert.equal(choices[0]?.id, "full");
  assert.equal(choices[0]?.kind, "uploaded");
  assert.equal(choices[0]?.variantKey, "uploaded:two");
  const swatches = choices.filter((c) => c.id !== "full");
  assert.ok(swatches.every((c) => c.kind === "swatch" && c.svg));
  assert.equal(swatches.length, 4);
});

test("two-color-only kits expose Full color instead of Original", () => {
  const choices = studioColorChoices([two], { tintable: false, masterSvgAssetId: null });
  assert.equal(choices.length, 1);
  assert.equal(choices[0].id, "full");
  assert.equal(choices[0].variantKey, "uploaded:two");
});

test("uploadedForSwatch maps Light to white", () => {
  assert.equal(uploadedForSwatch([light, black], "white")?.id, "light");
});

test("recolorRgba turns black ink orange and keeps coverage", () => {
  const data = new Uint8Array([0, 0, 0, 255, 0, 0, 0, 100, 255, 255, 255, 255]);
  recolorRgba(data, "#ff6800");
  assert.deepEqual([...data.slice(0, 4)], [255, 104, 0, 255]);
  assert.deepEqual([...data.slice(4, 8)], [255, 104, 0, 100]);
  assert.equal(data[11], 0); // white becomes transparent
});
