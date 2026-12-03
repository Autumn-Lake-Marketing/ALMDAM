/**
 * Branding studio, approved items of Nov 8, 2026 (11–16 and 18). Pure rules, plus a few checks on
 * the source where the change is a control or a word.
 *
 *   item 11  Layout chooser: a wrapping grid with arrow keys (dock rules: lib/dock-magnify-rules.test.ts).
 *   item 12  The export size is always shown, in pixels, for every raster choice.
 *   item 13  A lock with "Keeps the logo's proportions" replaces "The other side follows the logo".
 *   item 14  Raster sizes are the longest side (3840 / 2560 / 1920 / 1280), shape kept, never enlarged.
 *   item 15  File type is a dropdown; colors and layouts keep their pictures; arrow keys work.
 *   item 16  "Transparent", never "see-through", in what people read.
 *   item 18  The ⋯ menu item is "Add all colors to download".
 */

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { exportSize, exportSizeWords, nextRadioIndex } from "./brand-studio-rules";
import {
  boxForSize,
  cloudinaryDownloadTransform,
  downloadFilename,
  LONG_EDGE_CORE_SIZES,
  parseDownloadSize,
  uiSizeLabel,
} from "./core-download";
import { helpArticle } from "./help-content";
import { transparentTip } from "./core-layout";
import { svgNominalSize } from "./svg-tint";

const source = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

const WIDE = { width: 8000, height: 4500 };
const TALL = { width: 4500, height: 8000 };

test("item 14: the raster sizes are 3840, 2560, 1920, and 1280 px on the longest side", () => {
  assert.deepEqual([...LONG_EDGE_CORE_SIZES], [3840, 2560, 1920, 1280]);
  for (const edge of LONG_EDGE_CORE_SIZES) {
    assert.deepEqual(parseDownloadSize(`long:${edge}`), { kind: "long", edge });
    // A c_limit box on both sides: the longest side lands on the number, the shape is kept, and
    // nothing is enlarged.
    assert.equal(cloudinaryDownloadTransform({ kind: "long", edge }, "png"), `c_limit,w_${edge},h_${edge},f_png`);
    assert.equal(cloudinaryDownloadTransform({ kind: "long", edge }, "jpeg"), `c_limit,w_${edge},h_${edge},f_jpg`);
  }
  assert.deepEqual(boxForSize({ kind: "long", edge: 3840 }, WIDE.width, WIDE.height), { width: 3840, height: 2160 });
  assert.deepEqual(boxForSize({ kind: "long", edge: 1280 }, TALL.width, TALL.height), { width: 720, height: 1280 });
  assert.equal(downloadFilename("Facility · West Hartford", "black", { kind: "long", edge: 2560 }, "png"), "facility-west-hartford-black-2560px.png");
  assert.equal(uiSizeLabel({ kind: "long", edge: 1920 }), "1920 px longest side");
  // Only those four; nothing else rides on the prefix.
  for (const raw of ["long:2000", "long:3840:x", "long:", "long:-1280", "long:3840.5"]) assert.equal(parseDownloadSize(raw), null, raw);
  // Tray items saved before this change, and AI apps, still send the older ids.
  assert.deepEqual(parseDownloadSize("medium"), { kind: "simple", id: "medium" });
  assert.deepEqual(parseDownloadSize("print"), { kind: "simple", id: "print" });
});

test("item 14: the size pills always carry their number (never a bare 2K / HD word)", () => {
  const picker = source("app/components/CoreSizePicker.tsx");
  assert.match(picker, /return id === "original" \? "Original" : `\$\{id\} px`;/);
  assert.doesNotMatch(picker, /SIMPLE_CORE_SIZES|"Small"|"Medium"|"Large"|"Print"|\b[248]K\b|"HD"/);
  assert.match(picker, /`long:\$\{presetId\}`/, "the studio sends the longest-side sizes");
});

test("items 12 and 14: the export size is the real size the route makes, rounded the same way", () => {
  assert.deepEqual(exportSize({ kind: "long", edge: 3840 }, { aspect: null, source: WIDE }), { kind: "pixels", width: 3840, height: 2160, notEnlarged: false });
  assert.deepEqual(exportSize({ kind: "long", edge: 2560 }, { aspect: null, source: TALL }), { kind: "pixels", width: 1440, height: 2560, notEnlarged: false });
  assert.deepEqual(exportSize({ kind: "long", edge: 1920 }, { aspect: null, source: { width: 2000, height: 2000 } }), { kind: "pixels", width: 1920, height: 1920, notEnlarged: false });
  // Halves round up, as Cloudinary measures it: c_limit,w_1000 of 2000 × 1125 is 1000 × 563.
  assert.deepEqual(exportSize({ kind: "width", px: 1000 }, { aspect: null, source: { width: 2000, height: 1125 } }), { kind: "pixels", width: 1000, height: 563, notEnlarged: false });
  assert.deepEqual(exportSize({ kind: "long", edge: 3000 }, { aspect: null, source: WIDE }), { kind: "pixels", width: 3000, height: 1688, notEnlarged: false });
  // A file smaller than the size asked for keeps its own size, and says so.
  assert.deepEqual(exportSize({ kind: "long", edge: 3840 }, { aspect: null, source: { width: 341, height: 316 } }), { kind: "pixels", width: 341, height: 316, notEnlarged: true });
  assert.deepEqual(exportSize({ kind: "long", edge: 1280 }, { aspect: null, source: { width: 1280, height: 900 } }), { kind: "pixels", width: 1280, height: 900, notEnlarged: false });
  // No stored size: the logo's shape gives the other side.
  assert.deepEqual(exportSize({ kind: "long", edge: 1280 }, { aspect: 3, source: null }), { kind: "pixels", width: 1280, height: 427, notEnlarged: false });
  assert.deepEqual(exportSize({ kind: "long", edge: 1280 }, { aspect: 0.5, source: null }), { kind: "pixels", width: 640, height: 1280, notEnlarged: false });
  // No shape at all: only the side asked for is known.
  assert.deepEqual(exportSize({ kind: "long", edge: 2560 }, { aspect: null, source: null }), { kind: "edge", px: 2560, side: "long" });
  // Original is the file's own size.
  assert.deepEqual(exportSize({ kind: "original" }, { aspect: 2, source: WIDE }), { kind: "pixels", width: 8000, height: 4500, notEnlarged: false });
  assert.deepEqual(exportSize({ kind: "original" }, { aspect: 2, source: null }), { kind: "unknown" });
});

test("item 12: a shared size (More sizes) and Custom show their pixels too", () => {
  assert.deepEqual(exportSize({ kind: "limit", maxWidth: 300, maxHeight: null }, { aspect: null, source: WIDE }), { kind: "pixels", width: 300, height: 169, notEnlarged: false });
  assert.deepEqual(exportSize({ kind: "limit", maxWidth: 1080, maxHeight: 1080 }, { aspect: null, source: TALL }), { kind: "pixels", width: 608, height: 1080, notEnlarged: false });
  // Custom sets one side exactly (it may enlarge); the other follows the shape, within 8000.
  assert.deepEqual(exportSize({ kind: "scale", side: "width", px: 1200 }, { aspect: null, source: { width: 300, height: 100 } }), { kind: "pixels", width: 1200, height: 400, notEnlarged: false });
  assert.deepEqual(exportSize({ kind: "scale", side: "height", px: 400 }, { aspect: 3, source: null }), { kind: "pixels", width: 1200, height: 400, notEnlarged: false });
  assert.deepEqual(exportSize({ kind: "scale", side: "width", px: 6000 }, { aspect: 0.5, source: null }), { kind: "pixels", width: 4000, height: 8000, notEnlarged: false });
  assert.deepEqual(exportSize({ kind: "scale", side: "height", px: 800 }, { aspect: null, source: null }), { kind: "edge", px: 800, side: "height" });
  assert.equal(exportSizeWords({ kind: "pixels", width: 1200, height: 400, notEnlarged: false }), "1200 × 400 px");
  assert.equal(exportSizeWords({ kind: "edge", px: 2560, side: "long" }), "2560 px on the longest side");
  assert.equal(exportSizeWords({ kind: "edge", px: 800, side: "height" }), "800 px tall");
  assert.equal(exportSizeWords({ kind: "unknown" }), "Full size as designed");
});

test("item 12: the studio shows the export line under Size for every raster choice", () => {
  const picker = source("app/components/CoreSizePicker.tsx");
  assert.match(picker, /Exports at <span className="font-semibold text-ink tabular-nums">\{exportSizeWords\(size\)\}<\/span>/);
  // One line for presets, More sizes, and Custom (not only under Custom).
  assert.match(picker, /\{mode === "custom" \? <div>\{customFields\}<\/div> : null\}\s*\{line\}/);
  const studio = source("app/components/CoreBrandStudio.tsx");
  assert.match(studio, /source: layout \? choiceSource\(layout, selected, kit\?\.masterSvgText \?\? null\) : null/);
});

test("item 12: a colour drawn from the master SVG starts from the SVG's own size", () => {
  assert.deepEqual(svgNominalSize('<svg width="86" height="79" viewBox="0 0 86 79">'), { width: 86, height: 79 });
  assert.deepEqual(svgNominalSize('<svg width="600px" height="200px">'), { width: 600, height: 200 });
  assert.deepEqual(svgNominalSize('<svg viewBox="0 0 1200 400">'), { width: 1200, height: 400 });
  assert.deepEqual(svgNominalSize('<svg width="100%" height="100%" viewBox="0 0 300 150">'), { width: 300, height: 150 });
  assert.deepEqual(svgNominalSize('<svg width="900" viewBox="0 0 300 150">'), { width: 900, height: 450 });
  assert.equal(svgNominalSize('<svg width="3in" height="1in" viewBox="0 0 300 100">'), null, "other units are not guessed");
  assert.equal(svgNominalSize("<svg>"), null);
  assert.equal(svgNominalSize("not an svg"), null);
});

test("item 13: a lock with a short tooltip replaces the sentence, and a tap shows the same words", () => {
  const picker = source("app/components/CoreSizePicker.tsx");
  assert.ok(!picker.includes("The other side follows the logo"));
  assert.match(picker, /const LOCK_HINT = "Keeps the logo's proportions";/);
  assert.match(picker, /<Tooltip label=\{LOCK_HINT\}>/, "hover and keyboard focus");
  assert.match(picker, /<Lock className="h-3\.5 w-3\.5" aria-hidden \/>/);
  // Touch has no hover: a tap (or Enter / Space) shows the words in a bubble that is announced.
  assert.match(picker, /if \(type === "mouse" \|\| type === "pen"\) return;\s*setHint\(true\);/);
  assert.match(picker, /role="status"[\s\S]{0,300}\{LOCK_HINT\}/);
  // It sits between the Width and Height boxes.
  assert.match(picker, /\{side === "height" \? <ProportionLock \/> : null\}/);
});

test("item 15: File type is a native dropdown; colors keep their swatches and layouts their pictures", () => {
  const studio = source("app/components/CoreBrandStudio.tsx");
  assert.match(studio, /<label htmlFor="brand-format" className="eyebrow">\s*File type\s*<\/label>/);
  assert.match(studio, /<select\s+id="brand-format"/);
  assert.match(studio, /<option key=\{item\} value=\{item\} disabled=\{item === "svg" && !svgAvailable\}>/, "SVG stays listed, disabled, when the color has none");
  assert.doesNotMatch(studio, /name="brand-format"/, "no file type pills");
  assert.match(studio, /style=\{\{ backgroundColor: swatch\.hex \}\}/, "color swatches stay visible");
  assert.match(studio, /<TrimmedLogo\s+src=\{item\.thumb\.media\.core\}/, "layout tiles keep their logo pictures");
  // Keyboard: one Tab stop per group, arrow keys between choices (radio pattern).
  assert.equal((studio.match(/onKeyDown=\{onRadioGroupKeyDown\}/g) ?? []).length, 2, "Color and Digital file groups");
  assert.match(source("app/components/LayoutDockGrid.tsx"), /onKeyDown=\{onRadioGroupKeyDown\}/, "the Layout grid");
  assert.ok((studio.match(/tabIndex=\{radioTabIndex\(/g) ?? []).length >= 4);
});

test("item 15: arrow keys follow the radio pattern (Right/Down next, Left/Up previous, wrapping; Home/End)", () => {
  assert.equal(nextRadioIndex(0, 5, "ArrowRight"), 1);
  assert.equal(nextRadioIndex(0, 5, "ArrowDown"), 1);
  assert.equal(nextRadioIndex(4, 5, "ArrowRight"), 0, "wraps to the first");
  assert.equal(nextRadioIndex(0, 5, "ArrowLeft"), 4, "wraps to the last");
  assert.equal(nextRadioIndex(3, 5, "ArrowUp"), 2);
  assert.equal(nextRadioIndex(3, 5, "Home"), 0);
  assert.equal(nextRadioIndex(1, 5, "End"), 4);
  assert.equal(nextRadioIndex(-1, 5, "ArrowRight"), 0);
  assert.equal(nextRadioIndex(-1, 5, "ArrowLeft"), 4);
  assert.equal(nextRadioIndex(2, 5, "Enter"), null, "other keys are left alone");
  assert.equal(nextRadioIndex(2, 5, "Tab"), null);
  assert.equal(nextRadioIndex(0, 0, "ArrowRight"), null);
});

test("item 16: people read Transparent, never see-through", () => {
  for (const file of [
    "app/components/CoreBrandStudio.tsx",
    "app/components/CoreSizePicker.tsx",
    "app/components/DeliveryBadge.tsx",
    "lib/core-layout.ts",
    "lib/help-content.ts",
  ]) {
    assert.doesNotMatch(source(file), /see[- ]through/i, file);
  }
  assert.match(transparentTip(), /^The area around the logo is transparent, so it sits on any color\./);
  const article = helpArticle("core-transparent-background");
  assert.ok(article);
  assert.doesNotMatch(JSON.stringify(article), /see[- ]through/i);
  assert.match(source("app/components/CoreBrandStudio.tsx"), /"Shows the transparent area\. It won't be in your file\."/);
});

test("item 18: Add all colors stays behind the ⋯ menu, with a plain name", () => {
  const studio = source("app/components/CoreBrandStudio.tsx");
  assert.match(studio, /role="menuitem"[\s\S]{0,700}Add all colors to download/);
  assert.match(studio, /aria-label="More download choices"/);
  assert.ok(!studio.includes("Download all of this asset in all colors"));
  // Still one visible button in the action row.
  assert.ok(!/className="btn[^"]*">\s*(?:<[^>]+>\s*)*Add all colors/.test(studio));
});
