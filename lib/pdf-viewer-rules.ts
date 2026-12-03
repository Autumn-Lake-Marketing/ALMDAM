/**
 * The full-screen PDF viewer on the file page (Oct 27, 2026, batch b, item 1). Pure: no DOM.
 *
 * The viewer shows every page the pdf-pages route offers, stacked and scrollable. Zoom is a factor
 * of "fit to width" (1 = the page as wide as the viewer). Each page is drawn from the route's own
 * signed pictures only: `detail` (1600 px wide) while the page is drawn small, `full` (2560 px)
 * once it is drawn wider than that on screen. People who see the file watermarked get the same
 * marked picture for both, so zooming never reaches a clean page.
 */

/** Width in pixels of a page's `detail` picture (pdfPageTransforms in lib/pdf-pages-rules.ts). */
export const PDF_DETAIL_WIDTH = 1600;

/** Zoom factors the buttons and keys step through, as a share of fit to width. */
export const PDF_ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.9, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4] as const;
export const PDF_ZOOM_MIN = PDF_ZOOM_STEPS[0];
export const PDF_ZOOM_MAX = PDF_ZOOM_STEPS[PDF_ZOOM_STEPS.length - 1];

/** Widest a page opens on a big screen (CSS px): fit to width on phones and laptops, readable on a wide monitor. */
export const PDF_OPEN_MAX_WIDTH = 1000;

/** US Letter, until the first page has loaded and says its own shape. */
export const PDF_DEFAULT_ASPECT = 8.5 / 11;

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 1;
  return Math.min(PDF_ZOOM_MAX, Math.max(PDF_ZOOM_MIN, zoom));
}

/** The zoom the viewer opens at: fit to width, unless that would make a page wider than PDF_OPEN_MAX_WIDTH. */
export function openingZoom(fitWidth: number): number {
  if (!(fitWidth > 0) || fitWidth <= PDF_OPEN_MAX_WIDTH) return 1;
  return clampZoom(PDF_OPEN_MAX_WIDTH / fitWidth);
}

/** The next step in or out from the current zoom (which may sit between steps after opening). */
export function stepZoom(current: number, direction: "in" | "out"): number {
  const now = clampZoom(current);
  const epsilon = 0.001;
  if (direction === "in") {
    return PDF_ZOOM_STEPS.find((step) => step > now + epsilon) ?? PDF_ZOOM_MAX;
  }
  for (let index = PDF_ZOOM_STEPS.length - 1; index >= 0; index -= 1) {
    if (PDF_ZOOM_STEPS[index] < now - epsilon) return PDF_ZOOM_STEPS[index];
  }
  return PDF_ZOOM_MIN;
}

/** A page's drawn width in CSS pixels. */
export function pageWidth(fitWidth: number, zoom: number): number {
  return Math.max(1, Math.round(Math.max(0, fitWidth) * clampZoom(zoom)));
}

/** "Fit" at fit to width, else the zoom as a percentage of it. */
export function zoomLabel(zoom: number): string {
  const percent = Math.round(clampZoom(zoom) * 100);
  return percent === 100 ? "Fit" : `${percent}%`;
}

/**
 * Which of a page's two pictures to draw: the 1600 px preview while it covers the page's
 * on-screen pixels, else the 2560 px one. Both come from the pdf-pages route as is.
 */
export function pickPageSource(
  page: { detail: string; full: string },
  drawnWidth: number,
  devicePixelRatio = 1,
): string {
  const pixels = drawnWidth * (devicePixelRatio > 0 ? devicePixelRatio : 1);
  return pixels > PDF_DETAIL_WIDTH * 1.05 && page.full ? page.full : page.detail || page.full;
}

/**
 * The page being read: the last page whose top is above a line a third of the way down the
 * viewer. `tops` are each page's top edge in scroll coordinates, in page order.
 */
export function currentPageFromScroll(tops: readonly number[], scrollTop: number, viewportHeight: number): number {
  if (tops.length === 0) return 1;
  const line = scrollTop + Math.max(0, viewportHeight) / 3;
  let page = 1;
  for (let index = 0; index < tops.length; index += 1) {
    if (tops[index] <= line) page = index + 1;
    else break;
  }
  return page;
}

/** "Page 3 of 12", and for a very long PDF what was left out: "Page 3 of 200 (first 200 of 512 pages)". */
export function pageIndicator(page: number, shown: number, count: number | null, capped: boolean): string {
  const total = Math.max(1, shown);
  const at = Math.min(Math.max(1, Math.floor(page) || 1), total);
  const base = `Page ${at} of ${total}`;
  return capped && count && count > total ? `${base} (first ${total} of ${count} pages)` : base;
}

/** A typed page number, kept within the pages shown; null when it is not a number. */
export function parsePageJump(input: string, shown: number): number | null {
  const value = Number.parseInt(input.trim(), 10);
  if (!Number.isFinite(value)) return null;
  return Math.min(Math.max(1, value), Math.max(1, shown));
}

/** The shape a page's box keeps before its picture loads: its own, else the first known one, else Letter. */
export function placeholderAspect(page: number, known: ReadonlyMap<number, number>): number {
  const own = known.get(page);
  if (own && own > 0) return own;
  for (const value of known.values()) if (value > 0) return value;
  return PDF_DEFAULT_ASPECT;
}

/** Keys the viewer answers: zoom in (+ or =), zoom out (-), fit to width (0), close (Escape). */
export function viewerKeyAction(key: string): "in" | "out" | "fit" | "close" | null {
  if (key === "+" || key === "=") return "in";
  if (key === "-" || key === "_") return "out";
  if (key === "0") return "fit";
  if (key === "Escape") return "close";
  return null;
}
