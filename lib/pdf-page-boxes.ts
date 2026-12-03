/**
 * Exact page boxes for PDFs printed by Chromium. Chromium rounds some paper sizes (a #10 envelope,
 * 684 × 297 pt, comes out 297.12 pt tall, with a blank sliver along the bottom), and it never
 * writes a TrimBox or BleedBox. This rewrites each page's `/MediaBox [0 0 w h]` to the exact size,
 * keeping the content's top-left corner where Chromium drew it, adds TrimBox and BleedBox when
 * asked, and shifts the cross-reference offsets to match. Pure: Buffer in, Buffer out.
 *
 * Only the classic `xref` table Chromium (Skia) writes is handled. Anything else, or a page whose
 * size is not within 2 pt of the expected one, is returned unchanged.
 */

export type PageBoxes = {
  widthPt: number;
  heightPt: number;
  /** Distance from the page edge to the trim, on every side (print PDFs with marks). */
  trimInset?: number;
  /** Distance from the page edge to the bleed, on every side. */
  bleedInset?: number;
};

const MEDIA_BOX = /\/MediaBox\s*\[\s*0\s+0\s+([\d.]+)\s+([\d.]+)\s*\]/g;

function num(value: number): string {
  return String(Math.round(value * 1000) / 1000);
}

export function setPdfPageBoxes(pdf: Buffer, boxes: PageBoxes): Buffer {
  const text = pdf.toString("latin1");
  const xrefAt = text.lastIndexOf("\nxref\n");
  const startAt = text.lastIndexOf("startxref");
  if (xrefAt === -1 || startAt === -1 || startAt < xrefAt) return pdf;

  const shifts: { at: number; delta: number }[] = [];
  let out = "";
  let last = 0;
  for (const match of text.matchAll(MEDIA_BOX)) {
    const at = match.index ?? 0;
    if (at > xrefAt) break;
    const w = Number(match[1]);
    const h = Number(match[2]);
    if (!(Math.abs(w - boxes.widthPt) <= 2 && Math.abs(h - boxes.heightPt) <= 2)) continue;
    // PDF y runs up from the bottom; Chromium draws from the top, so the extra is at the bottom (and right).
    const y0 = h - boxes.heightPt;
    const box = (inset: number) =>
      `[${num(inset)} ${num(y0 + inset)} ${num(boxes.widthPt - inset)} ${num(h - inset)}]`;
    let replacement = `/MediaBox ${box(0)}`;
    if (boxes.bleedInset != null) replacement += ` /BleedBox ${box(boxes.bleedInset)}`;
    if (boxes.trimInset != null) replacement += ` /TrimBox ${box(boxes.trimInset)}`;
    out += text.slice(last, at) + replacement;
    shifts.push({ at, delta: replacement.length - match[0].length });
    last = at + match[0].length;
  }
  if (shifts.length === 0) return pdf;
  out += text.slice(last);

  const moved = (offset: number) => offset + shifts.reduce((sum, s) => (s.at < offset ? sum + s.delta : sum), 0);
  const total = shifts.reduce((sum, s) => sum + s.delta, 0);
  const newXrefAt = xrefAt + total;
  const newStartAt = startAt + total;

  // Rewrite the fixed-width (10-digit) offsets of in-use entries in the xref table.
  const table = out.slice(newXrefAt, newStartAt).replace(/^(\d{10}) (\d{5}) n/gm, (_m, offset: string, gen: string) => {
    return `${String(moved(Number(offset))).padStart(10, "0")} ${gen} n`;
  });
  const tail = out.slice(newStartAt).replace(/startxref\s+(\d+)/, (_m, offset: string) => `startxref\n${moved(Number(offset))}`);
  return Buffer.from(out.slice(0, newXrefAt) + table + tail, "latin1");
}
