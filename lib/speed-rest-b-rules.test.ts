/**
 * The rest of the speed audit, part B (Nov 12, 2026): the file page and uploads, items 1, 5, 6, 7,
 * 8, 16, 17. Pure rules and source checks; database checks: lib/speed-rest-b-routes.test.ts and
 * the pdf-pages window test in lib/batch-oct27-routes.test.ts.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { pagesInWindow, parsePdfWindow, pdfWindowFor, PDF_PAGE_WINDOW, shownPdfPages } from "./pdf-pages-rules";
import { CLOUDINARY_REVIEW, derivativeUrl, protectedPreviewUrl } from "./cloudinary";

const source = (path: string) => readFileSync(path, "utf8");

test("1: More like this keeps its place while it loads and fades the files in", () => {
  const more = source("app/components/MoreLikeThis.tsx");
  assert.match(more, /SIMILAR_PLACEHOLDERS/);
  assert.match(more, /asset-skeleton block aspect-\[4\/3\]/);
  assert.doesNotMatch(more, /if \(!items \|\| items\.length === 0\) return null/);
  assert.match(more, /fade-in-soft/);
  assert.match(source("app/globals.css"), /@media \(prefers-reduced-motion: no-preference\) \{\s*\.fade-in-soft/);
});

test("5: the picture links start with the asset, the Review card streams, versions keep a thumbnail, videos get a poster", () => {
  const page = source("app/(staff)/assets/[id]/page.tsx");
  assert.match(page, /const mediaP = started\(mediaDelivery\(\{ assetIds: \[id\] \}\)\)/);
  assert.ok(page.indexOf("const mediaP") < page.indexOf("await Promise.all([assetP"), "started before the asset is awaited");
  assert.match(page, /<Suspense fallback=\{<PanelLoading \/>\}>\s*<ReviewCard/);
  assert.doesNotMatch(page, /const \[requests, candidates, requestsReady, privacyState, phiViews\] = await Promise\.all/);
  assert.match(source("app/components/AssetDetailClient.tsx"), /viewing\.media\?\.grid/);
  const preview = source("app/components/AssetPreview.tsx");
  assert.match(preview, /poster=\{version\.media\.detail \|\| version\.media\.grid \|\| undefined\}/);
  // The player itself (Cloudinary removal, part C) loads only the video's first bytes until play.
  assert.match(source("app/components/VideoPlayer.tsx"), /preload="metadata"/);
});

test("6: PDF page addresses come a window at a time", () => {
  assert.equal(PDF_PAGE_WINDOW, 24);
  assert.deepEqual(pdfWindowFor(1), { from: 1, limit: 24 });
  assert.deepEqual(pdfWindowFor(24), { from: 1, limit: 24 });
  assert.deepEqual(pdfWindowFor(25), { from: 25, limit: 24 });
  assert.deepEqual(pdfWindowFor(0), { from: 1, limit: 24 });
  assert.deepEqual(parsePdfWindow({ from: "25", limit: "24" }), { from: 25, limit: 24 });
  assert.equal(parsePdfWindow({ from: "0", limit: "24" }), null);
  assert.equal(parsePdfWindow({ from: "2", limit: null }), null);
  assert.equal(parsePdfWindow({ from: "-1", limit: "3" }), null);
  assert.deepEqual(parsePdfWindow({ from: "999", limit: "9999" }), { from: 200, limit: 200 });
  const shown = shownPdfPages(60);
  assert.deepEqual(pagesInWindow(shown, { from: 25, limit: 24 }), Array.from({ length: 24 }, (_, i) => 25 + i));
  assert.deepEqual(pagesInWindow(shown, { from: 49, limit: 24 }), Array.from({ length: 12 }, (_, i) => 49 + i));
  assert.deepEqual(pagesInWindow(shown, null), shown);
  const viewer = source("app/components/PdfViewer.tsx");
  assert.match(viewer, /onNeed\(page\)/);
  assert.match(viewer, /near\.has\(page\.page\) && Boolean\(page\.detail \|\| page\.full\)/);
});

test("7: tag edits and decisions on the file page show at once and are taken back on failure", () => {
  const detail = source("app/components/AssetDetailClient.tsx");
  assert.match(detail, /function tagChangeFailed/);
  assert.ok(detail.indexOf("setTagsOverride(next);\n    setTagBusy(true);") > 0, "the new list shows before the save");
  assert.match(detail, /useAnnouncedStatus\(asset\.id, asset\.status\)/);
  const panel = source("app/components/ReviewRequestPanel.tsx");
  assert.match(panel, /announceAssetStatus\(assetId, optimistic\)/);
  assert.match(panel, /announceAssetStatus\(assetId, null\)/);
  assert.match(panel, /showToast\(\{ text: `Not saved: \$\{message\}`, tone: "danger" \}\)/);
});

test("8: hashing and photo shrinking run in a worker, and the upload code loads on first use", () => {
  const manager = source("app/components/UploadManager.tsx");
  assert.doesNotMatch(manager, /^import \{[^}]*\} from "@\/app\/components\/uploadBatch";/m);
  assert.doesNotMatch(manager, /^import \{ hashFile \}/m);
  assert.match(manager, /import\("@\/app\/components\/uploadBatch"\)/);
  assert.match(source("app/components/uploadWorkerClient.ts"), /new Worker\(new URL\("\.\/uploadWorker\.ts", import\.meta\.url\), \{ type: "module" \}\)/);
  assert.match(source("app/components/fileHash.ts"), /\(await hashInWorker\(file, onProgress\)\) \?\? \(await hashFileContents\(file, onProgress\)\)/);
  // No reduced photo copy any more: it was only for Cloudinary (Cloudinary removal, Nov 2026).
  assert.doesNotMatch(source("app/components/uploadBatch.ts"), /reduceImage|cloudinary\.com/);
  // The worker never touches the page (no document, no localStorage).
  assert.doesNotMatch(source("app/components/uploadWorker.ts"), /document\.|localStorage/);
});

test("16: versions upload a few at a time; the file page's view rides on More like this", () => {
  assert.match(source("app/components/UploadManager.tsx"), /mapPool\(versionUploads, VERSION_UPLOAD_CONCURRENCY/);
  assert.match(source("app/api/assets/[id]/similar/route.ts"), /searchParams\.get\("view"\) === "1"\) after\(\(\) => incrementAssetView\(id\)\)/);
  assert.match(source("app/(staff)/assets/[id]/page.tsx"), /layout="strip" countView/);
  assert.match(source("app/components/AssetDetailClient.tsx"), /if \(countsViewElsewhere\) return;/);
});

test("17: the Review lightbox and print previews pick a modern format; guest marks are unchanged", () => {
  assert.equal(CLOUDINARY_REVIEW, "c_limit,w_1200,f_auto,q_auto:good");
  const base = "https://res.cloudinary.com/demo/image/upload/v1/a/brochure.pdf";
  for (const transform of ["t_almdam_grid", "t_almdam_detail", "c_limit,w_2560,f_auto,q_auto:good", CLOUDINARY_REVIEW]) {
    assert.equal(derivativeUrl(base, "application/pdf", transform, "brochure.pdf").includes("f_png"), false, transform);
  }
  // Cloudinary ignores f_auto inside a named transform, so it is written after it (Nov 15, Fix A).
  assert.match(derivativeUrl(base, "application/pdf", "t_almdam_grid", "brochure.pdf"), /t_almdam_grid\/f_auto\//);
  assert.match(derivativeUrl(base, "application/pdf", "c_limit,w_300", "brochure.pdf"), /c_limit,w_300\/f_png\//);
  // The marked preview keeps its own chain (cap, then the tiled marks).
  const marked = protectedPreviewUrl("https://res.cloudinary.com/demo/image/upload/v1/a/photo.jpg", "image/jpeg", { assetId: "a" });
  assert.match(marked, /\/upload\/c_limit,w_1200,q_auto:low\/l_/);
});
