/**
 * The rest of the speed audit, part C (Nov 12, 2026): feel items 4, 14, 15, 18. Pure rules and
 * source checks (there is no browser in the test run).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildMediaUrls, EMPTY_MEDIA } from "./media";
import { CLOUDINARY_GRID_LARGE } from "./cloudinary";
import { GRID_LARGE_THUMB_PX, GRID_THUMB_PX, tileSizesAttr, tileSrcSet } from "./tile-size";
import { parseCloudinaryChain } from "./image-ops";

const source = (path: string) => readFileSync(path, "utf8");
const css = source("app/globals.css");

test("4: tiles carry a 400 and an 800 px thumbnail; sizes follows the slider in 100 px steps", () => {
  const urls = buildMediaUrls(
    { url: "https://res.cloudinary.com/demo/image/upload/v1/a/photo.jpg", mime: "image/jpeg", clean: true },
    (url) => url,
  );
  assert.equal(urls.gridLarge, `https://res.cloudinary.com/demo/image/upload/${CLOUDINARY_GRID_LARGE}/v1/a/photo.jpg`);
  assert.equal(EMPTY_MEDIA.gridLarge, "");
  // The engine draws the large size too (same crop as the grid, twice as big).
  assert.ok(parseCloudinaryChain(CLOUDINARY_GRID_LARGE, { mime: "image/jpeg", extension: "jpg" }));
  assert.equal(tileSrcSet(urls), `${urls.grid} ${GRID_THUMB_PX}w, ${urls.gridLarge} ${GRID_LARGE_THUMB_PX}w`);
  assert.equal(tileSrcSet({ grid: "a" }), undefined);
  assert.equal(tileSrcSet({ grid: "", gridLarge: "b" }), undefined);
  assert.equal(tileSizesAttr(190), "200px");
  assert.equal(tileSizesAttr(72), "100px");
  assert.equal(tileSizesAttr(401), "500px");
  assert.equal(tileSizesAttr(Number.NaN), "200px");
  // Marked previews: the large tile is made from the marked picture, never the clean one.
  const marked = buildMediaUrls(
    { url: "https://res.cloudinary.com/demo/image/upload/c_limit,w_1200,q_auto:low/l_x/v1/a/photo.jpg", mime: "image/jpeg", clean: false },
    (url) => url,
  );
  assert.match(marked.gridLarge, /\/upload\/c_fill,w_800,h_600,f_auto,q_auto:good\/c_limit,w_1200,q_auto:low\/l_x\//);
  const card = source("app/components/library/AssetCard.tsx");
  assert.match(card, /srcSet=\{tileSrcSet\(asset\.media\)\}/);
  assert.match(card, /sizes=\{tileSizes\}/);
});

test("14: rarely used panels load when first needed", () => {
  const home = source("app/components/LibraryHome.tsx");
  assert.doesNotMatch(home, /^import \{[^}]*BulkActionBar[^}]*\} from/m);
  assert.match(home, /dynamic\(loadBulkBar, \{ ssr: false \}\)/);
  assert.match(home, /bulkEnabled && selected\.size > 0 \? \(\s*<BulkActionBar/);
  assert.match(home, /requestIdleCallback\(warm/);
  assert.doesNotMatch(home, /^import \{ GuestAccessDialog \}/m);
  const detail = source("app/components/AssetDetailClient.tsx");
  assert.doesNotMatch(detail, /^import \{ ShareDialog \}/m);
  assert.match(detail, /const ShareDialog = dynamic\(/);
  assert.doesNotMatch(source("app/components/AssetPreview.tsx"), /^import \{ PdfViewer \}/m);
  assert.match(source("app/components/library/bulkResult.ts"), /export function decodeBulkResultHeader/);
});

test("15: a lighter header blur, no font jump, toasts fade in and out", () => {
  assert.match(css, /\.site-header \{[^}]*backdrop-filter: blur\(8px\);/);
  assert.doesNotMatch(css, /\.site-header \{[^}]*saturate/);
  const layout = source("app/layout.tsx");
  assert.match(layout, /preload: true/);
  assert.match(layout, /adjustFontFallback: "Arial"/);
  const toast = source("app/components/ui/ToastHost.tsx");
  assert.match(toast, /toast-motion/);
  assert.match(toast, /data-leaving=/);
  assert.match(css, /\.toast-motion\[data-leaving\] \{\s*animation: toast-out 140ms/);
});

test("18: motion is short (under 200 ms) and only without reduced motion", () => {
  const block = css.slice(css.indexOf("/* Speed rest, feel"));
  assert.ok(block.length > 0);
  for (const match of block.matchAll(/(\d+)ms/g)) assert.ok(Number(match[1]) < 200, `${match[0]} is short`);
  // Every animation sits inside the no-preference block (reduced motion gets none).
  const noPref = block.slice(block.indexOf("@media (prefers-reduced-motion: no-preference)"));
  for (const name of ["overlay-motion", "overlay-panel-motion", "menu-pop", "bulk-bar-motion", "toast-motion"]) {
    assert.ok(noPref.includes(`.${name}`), name);
    assert.ok(!block.slice(0, block.indexOf("@media (prefers-reduced-motion: no-preference)")).includes(`.${name}`), `${name} only animates without reduced motion`);
  }
  assert.match(source("app/components/AssetPreview.tsx"), /transition-opacity duration-150 ease-out motion-reduce:transition-none/);
  const closing = source("app/components/ui/useClosing.ts");
  assert.match(closing, /prefers-reduced-motion: reduce/);
  assert.match(closing, /OVERLAY_CLOSE_MS = 120/);
  assert.match(source("app/components/PdfViewer.tsx"), /data-closing=\{fadeOut\.closing/);
  assert.match(source("app/components/AssetPreview.tsx"), /data-closing=\{closing/);
  // Never scale photos (the 2 px gap would make them overlap); only the select circle settles.
  assert.doesNotMatch(block, /\.asset-tile-image[^{]*\{[^}]*scale/);
});
