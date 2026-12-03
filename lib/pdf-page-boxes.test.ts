import assert from "node:assert/strict";
import test from "node:test";
import { setPdfPageBoxes } from "./pdf-page-boxes";

/** A small PDF laid out the way Chromium writes one: classic xref table, plain page dictionaries. */
function chromiumLikePdf(pages: string[]): Buffer {
  const objects = [
    "<</Type /Catalog /Pages 2 0 R>>",
    `<</Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${i + 3} 0 R`).join(" ")}]>>`,
    ...pages.map((box) => `<</Type /Page /Parent 2 0 R /Resources <<>> /MediaBox ${box} /Contents 99 0 R>>`),
  ];
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((obj, i) => {
    offsets.push(body.length);
    body += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  });
  const xref = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) body += `${String(off).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<</Size ${objects.length + 1} /Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(body, "latin1");
}

/** Every in-use xref entry points at its own `n 0 obj`, and startxref at `xref`. */
function assertXrefValid(pdf: Buffer) {
  const text = pdf.toString("latin1");
  const start = Number(/startxref\s+(\d+)/.exec(text.slice(text.lastIndexOf("startxref")))![1]);
  assert.equal(text.slice(start, start + 4), "xref");
  const entries = [...text.slice(start).matchAll(/^(\d{10}) (\d{5}) n/gm)];
  assert.ok(entries.length > 0);
  entries.forEach((m, i) => {
    const offset = Number(m[1]);
    assert.ok(text.startsWith(`${i + 1} 0 obj`, offset), `object ${i + 1} at ${offset}`);
  });
}

test("a rounded page height is set back to the exact size, cropping the sliver at the bottom", () => {
  const pdf = chromiumLikePdf(["[0 0 684 297.12]"]);
  const fixed = setPdfPageBoxes(pdf, { widthPt: 684, heightPt: 297 });
  assert.match(fixed.toString("latin1"), /\/MediaBox \[0 0\.12 684 297\.12\]/);
  assertXrefValid(fixed);
});

test("print PDFs get TrimBox and BleedBox on every page, and offsets stay valid", () => {
  const pdf = chromiumLikePdf(["[0 0 294 186]", "[0 0 294 186]"]);
  const fixed = setPdfPageBoxes(pdf, { widthPt: 294, heightPt: 186, trimInset: 21, bleedInset: 12 });
  const text = fixed.toString("latin1");
  assert.equal((text.match(/\/MediaBox \[0 0 294 186\] \/BleedBox \[12 12 282 174\] \/TrimBox \[21 21 273 165\]/g) ?? []).length, 2);
  assertXrefValid(fixed);
});

test("unexpected sizes and files without a classic xref are left alone", () => {
  const pdf = chromiumLikePdf(["[0 0 612 792]"]);
  assert.equal(setPdfPageBoxes(pdf, { widthPt: 684, heightPt: 297 }), pdf);
  const noXref = Buffer.from("%PDF-1.7\n1 0 obj <</MediaBox [0 0 684 297.12]>> endobj", "latin1");
  assert.equal(setPdfPageBoxes(noXref, { widthPt: 684, heightPt: 297 }), noXref);
});
