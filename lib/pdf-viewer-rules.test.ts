/**
 * The full-screen PDF viewer (Oct 27, 2026, batch b, item 1): zoom steps, which page is being read,
 * the "Page N of M" line, and the rule that the viewer only ever draws the pdf-pages route's own
 * page pictures, clean for people who see the file clean and marked for everyone else.
 */

import assert from "node:assert/strict";
import test from "node:test";
import { parseCloudinaryChain } from "./image-ops";
import { pdfPagesForClient } from "./media-server";
import {
  PDF_DEFAULT_ASPECT,
  PDF_ZOOM_MAX,
  PDF_ZOOM_MIN,
  clampZoom,
  currentPageFromScroll,
  openingZoom,
  pageIndicator,
  pageWidth,
  parsePageJump,
  pickPageSource,
  placeholderAspect,
  stepZoom,
  viewerKeyAction,
  zoomLabel,
} from "./pdf-viewer-rules";

test("zoom steps in and out, stays in range, and fit to width is 1", () => {
  assert.equal(stepZoom(1, "in"), 1.25);
  assert.equal(stepZoom(1, "out"), 0.9);
  assert.equal(stepZoom(PDF_ZOOM_MAX, "in"), PDF_ZOOM_MAX);
  assert.equal(stepZoom(PDF_ZOOM_MIN, "out"), PDF_ZOOM_MIN);
  // From between two steps (the opening zoom on a wide screen) it goes to the next step each way.
  assert.equal(stepZoom(0.6, "in"), 0.67);
  assert.equal(stepZoom(0.6, "out"), 0.5);
  assert.equal(clampZoom(99), PDF_ZOOM_MAX);
  assert.equal(clampZoom(Number.NaN), 1);
  assert.equal(zoomLabel(1), "Fit");
  assert.equal(zoomLabel(1.5), "150%");
  assert.equal(pageWidth(800, 1.5), 1200);
});

test("opens at fit to width on phones and laptops, readable width on a wide monitor", () => {
  assert.equal(openingZoom(360), 1, "phone");
  assert.equal(openingZoom(980), 1, "laptop");
  assert.equal(pageWidth(2000, openingZoom(2000)), 1000, "wide monitor: 1000 px pages");
  assert.equal(openingZoom(0), 1);
});

test("small pages draw the 1600 px picture, zoomed pages the full-size one", () => {
  const page = { detail: "/detail", full: "/full" };
  assert.equal(pickPageSource(page, 800, 1), "/detail");
  assert.equal(pickPageSource(page, 1000, 2), "/full", "retina laptop at fit width");
  assert.equal(pickPageSource(page, 1600, 1), "/detail");
  assert.equal(pickPageSource(page, 2000, 1), "/full");
  assert.equal(pickPageSource({ detail: "/marked", full: "/marked" }, 3000, 2), "/marked");
});

test("the page being read follows the scroll; the indicator says what was left out", () => {
  const tops = [0, 1100, 2200, 3300];
  assert.equal(currentPageFromScroll(tops, 0, 900), 1);
  assert.equal(currentPageFromScroll(tops, 900, 900), 2, "page 2 has crossed the top third");
  assert.equal(currentPageFromScroll(tops, 3300, 900), 4);
  assert.equal(currentPageFromScroll([], 500, 900), 1);
  assert.equal(pageIndicator(3, 12, 12, false), "Page 3 of 12");
  assert.equal(pageIndicator(3, 200, 512, true), "Page 3 of 200 (first 200 of 512 pages)");
  assert.equal(pageIndicator(0, 0, null, false), "Page 1 of 1");
  assert.equal(parsePageJump(" 7 ", 12), 7);
  assert.equal(parsePageJump("99", 12), 12);
  assert.equal(parsePageJump("x", 12), null);
});

test("page boxes keep a shape before their picture loads; keys", () => {
  assert.equal(placeholderAspect(5, new Map()), PDF_DEFAULT_ASPECT);
  assert.equal(placeholderAspect(5, new Map([[1, 1.5]])), 1.5, "the first page's shape");
  assert.equal(placeholderAspect(1, new Map([[1, 1.5]])), 1.5);
  assert.equal(viewerKeyAction("+"), "in");
  assert.equal(viewerKeyAction("="), "in");
  assert.equal(viewerKeyAction("-"), "out");
  assert.equal(viewerKeyAction("0"), "fit");
  assert.equal(viewerKeyAction("Escape"), "close");
  assert.equal(viewerKeyAction("a"), null);
});

const PDF_ROW: {
  id: string;
  cloudinary_url: string;
  cloudinary_public_id: string;
  mime_type: string;
  filename: string;
  status: string;
  expired_at: string | null;
  restriction_reason: string | null;
} = {
  id: "11111111-1111-4111-8111-111111111111",
  cloudinary_url: "https://res.cloudinary.com/demo/image/upload/v1/folder/brochure.pdf",
  cloudinary_public_id: "folder/brochure",
  mime_type: "application/pdf",
  filename: "brochure.pdf",
  status: "approved",
  expired_at: null,
  restriction_reason: null,
};

function chainOf(url: string): string {
  return url.split("/upload/")[1].split("/v1/")[0];
}

test("the viewer's page pictures: clean full size for people who see the file clean", () => {
  const pages = pdfPagesForClient("viewer", PDF_ROW, [1, 2, 3]);
  assert.equal(pages.length, 3);
  const third = pages[2];
  assert.match(third.detail, /\/upload\/pg_3,c_limit,w_1600,/);
  assert.match(third.full, /\/upload\/pg_3,c_limit,w_2560,/, "the zoomed-in picture is the 2560 px page");
  for (const url of [third.detail, third.full]) {
    assert.ok(parseCloudinaryChain(chainOf(url), { mime: "application/pdf", extension: "pdf" }), "the engine draws it");
    assert.match(url, /\/upload\/pg_3,/, "a drawn page, never the bare PDF");
  }
});

test("the viewer's page pictures: every page marked, at every zoom, for guests and restricted or expired files", () => {
  const cases: [Parameters<typeof pdfPagesForClient>[0], typeof PDF_ROW][] = [
    ["guest", PDF_ROW],
    ["viewer", { ...PDF_ROW, status: "restricted" }],
    ["contributor", { ...PDF_ROW, expired_at: "2026-10-01T00:00:00Z" }],
  ];
  for (const [role, row] of cases) {
    const pages = pdfPagesForClient(role, row, [1, 2, 3]);
    assert.equal(pages.length, 3);
    for (const page of pages) {
      assert.equal(page.detail, page.full, "zooming in gives the same marked picture");
      assert.match(page.full, new RegExp(`/upload/pg_${page.page},c_limit,w_1200,q_auto:low,f_jpg/l_`), "the protected mark");
      assert.doesNotMatch(page.full, /w_1600,f_auto|w_2560/, "no clean size chain");
      assert.match(page.full, /\.jpg$/, "a JPEG picture, never the PDF");
      assert.equal(pickPageSource(page, 3000, 2), page.full);
    }
  }
  // Approvers see restricted files clean, as on the rest of the file page.
  assert.match(pdfPagesForClient("approver", { ...PDF_ROW, status: "restricted" }, [2])[0].full, /pg_2,c_limit,w_2560,/);
});
