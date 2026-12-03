/**
 * Multi-page PDFs (Oct 27, 2026, item 10): the file page can show every page, and the AI reading
 * gets every page's text. Real PDFium and the real engine on a three-page PDF made here.
 */

import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { protectedPreviewUrl } from "./cloudinary";
import { parseCloudinaryChain } from "./image-ops";
import { buildMediaUrls } from "./media";
import {
  PDF_PAGES_SHOWN,
  PDF_TEXT_MAX_CHARS,
  isPagedPdf,
  pdfPageTransforms,
  pdfReadingInstruction,
  pdfTextForReading,
  shownPdfPages,
} from "./pdf-pages-rules";
import { multiPagePdf } from "./test-support/pdf-fixture";

const PDF = multiPagePdf([
  ["Spring open house", "Welcome to Alice Manor."],
  ["Schedule", "Garden tour at noon."],
  ["Page three only", "Lighthouse painting class in the art room."],
]);

test("PDFium counts the pages and reads every page's text", async () => {
  const { pdfPageCount, pdfPagesText } = await import("./pdf-preview");
  assert.equal(await pdfPageCount(PDF), 3);
  const read = await pdfPagesText(PDF, { maxPages: 100, maxChars: 100_000 });
  assert.ok(read);
  assert.equal(read.pageCount, 3);
  assert.equal(read.pages.length, 3);
  assert.match(read.pages[0], /Spring open house/);
  assert.match(read.pages[2], /Lighthouse painting class/);
  assert.equal(await pdfPageCount(Buffer.from("not a pdf")), null);
  // Limits: pages and characters.
  const two = await pdfPagesText(PDF, { maxPages: 2, maxChars: 100_000 });
  assert.equal(two?.pages.length, 2);
});

test("the engine draws page 3 of a PDF for the file page's pager", async () => {
  const { runImageJob } = await import("./image-engine");
  const sizes = pdfPageTransforms(3);
  const job = parseCloudinaryChain(`${sizes.detail}/f_png`, { mime: "application/pdf", extension: "pdf" });
  assert.ok(job);
  assert.equal(job.page, 3);
  const out = await runImageJob(PDF, "application/pdf", job);
  const meta = await sharp(out.bytes).metadata();
  assert.ok((meta.width ?? 0) > 100 && (meta.height ?? 0) > 100);
  const one = await runImageJob(PDF, "application/pdf", parseCloudinaryChain(`${pdfPageTransforms(1).detail}/f_png`, { mime: "application/pdf", extension: "pdf" })!);
  assert.notDeepEqual(out.bytes, one.bytes, "page 3 is not page 1");
});

test("page links: page 1 matches the old preview size; watermarked pages keep the mark on their own page", () => {
  assert.equal(pdfPageTransforms(1).detail, "pg_1,c_limit,w_1600,f_auto,q_auto:good");
  assert.equal(pdfPageTransforms(7).full, "pg_7,c_limit,w_2560,f_auto,q_auto:good");
  const base = "https://res.cloudinary.com/demo/image/upload/v1/folder/brochure.pdf";
  const marked = protectedPreviewUrl(base, "application/pdf", { assetId: "a", page: 4 });
  assert.match(marked, /\/upload\/pg_4,c_limit,w_1200,q_auto:low,f_jpg\/l_/);
  assert.match(marked, /\.jpg$/);
  assert.match(protectedPreviewUrl(base, "application/pdf", { assetId: "a" }), /\/upload\/pg_1,/, "page 1 by default");
  // The engine draws every marked page too.
  const chain = marked.split("/upload/")[1].split("/v1/")[0];
  assert.ok(parseCloudinaryChain(chain, { mime: "application/pdf", extension: "pdf" }));
  // The ordinary preview (page 1) is unchanged.
  assert.match(buildMediaUrls({ url: base, mime: "application/pdf", filename: "brochure.pdf", clean: true }, (u) => u).detail, /t_almdam_detail\//);
});

test("which files page, and how many pages are offered", () => {
  assert.equal(isPagedPdf("application/pdf"), true);
  assert.equal(isPagedPdf("application/octet-stream", "Brochure.PDF"), true);
  assert.equal(isPagedPdf("application/illustrator", "logo.ai"), false);
  assert.equal(isPagedPdf("image/png", "a.png"), false);
  assert.deepEqual(shownPdfPages(3), [1, 2, 3]);
  assert.deepEqual(shownPdfPages(null), [1], "unknown count: page 1 only, as before");
  assert.equal(shownPdfPages(5000).length, PDF_PAGES_SHOWN);
});

test("the reading's text has every page with its number, and says when it was cut", () => {
  const all = pdfTextForReading(["Spring open house\n\n\n\nWelcome", "  Schedule  ", "Lighthouse class"], 3);
  assert.equal(all.cut, false);
  assert.equal(all.pagesIncluded, 3);
  assert.match(all.text, /^Page 1\nSpring open house\n\nWelcome\n\nPage 2\nSchedule\n\nPage 3\nLighthouse class$/);
  // Some pages read, more in the document (the page cap): a note says so.
  const capped = pdfTextForReading(["one", "two"], 120);
  assert.equal(capped.cut, true);
  assert.match(capped.text, /\(Text cut after page 2 of 120\.\)$/);
  // The character cap stops at a page (or inside a long one) and says where.
  const long = pdfTextForReading(["a".repeat(PDF_TEXT_MAX_CHARS - 500), "b".repeat(5000), "c"], 3);
  assert.equal(long.cut, true);
  assert.ok(long.text.length <= PDF_TEXT_MAX_CHARS + 80);
  assert.match(long.text, /Text cut after page 2 of 3/);
  // A scan has no text layer: nothing to add, the pictures decide.
  assert.deepEqual(pdfTextForReading(["", "  ", ""], 3), { text: "", pagesIncluded: 0, cut: false });
  assert.match(pdfReadingInstruction(12), /12 pages.*first 2.*whole document/);
});
