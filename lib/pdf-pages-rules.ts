/**
 * Multi-page PDFs (Oct 27, 2026, item 10). Pure: no database or network.
 *
 * The file page shows every page of a PDF, one at a time with Previous and Next (the first
 * PDF_PAGES_SHOWN pages of a very long one), each page drawn at the preview's size like page 1
 * always was. People who see the file with a watermark see each page with the same watermark.
 *
 * The AI reading of a PDF still looks at pictures of pages 1 and 2, and now also gets the text of
 * every page (up to PDF_TEXT_MAX_PAGES pages and PDF_TEXT_MAX_CHARS characters, with a note when
 * it was cut), so the description and keywords cover the whole document. Existing PDFs keep their
 * reading until someone presses Re-run AI tags on the file page (nothing re-reads them on its own).
 */

import { NAMED_DETAIL, NAMED_TRANSFORM_DEFS, CLOUDINARY_FULL } from "./cloudinary";

/** Pages the file page offers for one PDF. */
export const PDF_PAGES_SHOWN = 200;
/** Largest original the server reads to count pages or read text (bigger PDFs show page 1 only). */
export const PDF_READ_MAX_BYTES = 80 * 1024 * 1024;
export const PDF_TEXT_MAX_PAGES = 100;
export const PDF_TEXT_MAX_CHARS = 24_000;

/** A PDF the page navigator and the full-text reading apply to (not Illustrator .ai or EPS). */
export function isPagedPdf(mime: string, filename?: string | null): boolean {
  const lower = mime.toLowerCase().split(";")[0].trim();
  return lower === "application/pdf" || (lower === "application/octet-stream" && /\.pdf$/i.test(filename ?? ""));
}

/** Page numbers to offer: 1..count, at most PDF_PAGES_SHOWN. */
export function shownPdfPages(count: number | null | undefined): number[] {
  const n = Math.max(1, Math.min(PDF_PAGES_SHOWN, Math.floor(Number(count) || 1)));
  return Array.from({ length: n }, (_, index) => index + 1);
}

/** Size transforms for one page, as the file page's preview and zoom (page 1 is the same picture as before). */
export function pdfPageTransforms(page: number): { detail: string; full: string } {
  const pg = `pg_${Math.max(1, Math.floor(page))}`;
  return { detail: `${pg},${NAMED_TRANSFORM_DEFS[NAMED_DETAIL]}`, full: `${pg},${CLOUDINARY_FULL}` };
}

/** Whitespace tidied per page: runs of spaces and tabs as one, at most one blank line. */
function tidyPage(text: string): string {
  return text
    .replace(/\r\n?/g, "\n")
    .replace(/[\t\f\v ]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The document text the AI reading gets with the page pictures: each page with a "Page N" line,
 * cut at `maxChars` (at a page's end when possible), and a closing note when pages were left out.
 * Empty when no page has text (a scan): then the pictures are all the reading has, as before.
 */
export function pdfTextForReading(
  pages: readonly string[],
  pageCount: number,
  maxChars: number = PDF_TEXT_MAX_CHARS,
): { text: string; pagesIncluded: number; cut: boolean } {
  const parts: string[] = [];
  let used = 0;
  let included = 0;
  let cut = false;
  for (let index = 0; index < pages.length; index += 1) {
    const body = tidyPage(pages[index] ?? "");
    const block = `Page ${index + 1}\n${body || "(no text on this page)"}`;
    if (used + block.length > maxChars) {
      const room = maxChars - used - `Page ${index + 1}\n`.length;
      if (room > 200 && body) {
        parts.push(`Page ${index + 1}\n${body.slice(0, room).trimEnd()} …`);
        included = index + 1;
      }
      cut = true;
      break;
    }
    parts.push(block);
    used += block.length + 2;
    included = index + 1;
  }
  if (!cut && included < pageCount) cut = true;
  const anyText = pages.slice(0, included).some((page) => tidyPage(page).length > 0);
  if (!anyText) return { text: "", pagesIncluded: 0, cut: false };
  const note = cut ? `\n\n(Text cut after page ${included} of ${pageCount}.)` : "";
  return { text: `${parts.join("\n\n")}${note}`, pagesIncluded: included, cut };
}

/** The words that go to the vision model with the page pictures. */
export function pdfReadingInstruction(pageCount: number): string {
  return `This is a PDF with ${pageCount} ${pageCount === 1 ? "page" : "pages"}. The pictures show the first ${Math.min(2, pageCount)}. Below is the text of the document's pages. Write the description and keywords for the whole document, not only the pages in the pictures. Keep visible_text to the text legible in the pictures. Apply the same privacy rules to all of it.`;
}

/**
 * Page pictures are asked for a window at a time (Nov 12, 2026 speed list, item 6): the first
 * window with the count, the next ones as the reader pages or scrolls toward them.
 */
export const PDF_PAGE_WINDOW = 24;

/** The window of pages `page` falls in: its first page and size (1-based). */
export function pdfWindowFor(page: number, window: number = PDF_PAGE_WINDOW): { from: number; limit: number } {
  const size = Math.max(1, Math.floor(window));
  const at = Math.max(1, Math.floor(Number(page) || 1));
  return { from: Math.floor((at - 1) / size) * size + 1, limit: size };
}

/**
 * `from` and `limit` from a pdf-pages request: both whole numbers (from 1..PDF_PAGES_SHOWN, limit
 * 1..PDF_PAGES_SHOWN), else null (every page, as before).
 */
export function parsePdfWindow(params: { from?: string | null; limit?: string | null }): { from: number; limit: number } | null {
  const whole = (raw: string | null | undefined) => (raw != null && /^\d{1,4}$/.test(raw.trim()) ? Number(raw.trim()) : null);
  const from = whole(params.from);
  const limit = whole(params.limit);
  if (from == null || limit == null || from < 1 || limit < 1) return null;
  return { from: Math.min(from, PDF_PAGES_SHOWN), limit: Math.min(limit, PDF_PAGES_SHOWN) };
}

/** The pages of `shown` inside the window (null window: all of them). */
export function pagesInWindow(shown: readonly number[], window: { from: number; limit: number } | null): number[] {
  if (!window) return [...shown];
  return shown.filter((page) => page >= window.from && page < window.from + window.limit);
}
