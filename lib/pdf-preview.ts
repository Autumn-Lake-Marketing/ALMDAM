import "server-only";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { PDFiumLibrary } from "@hyzyla/pdfium";

/**
 * PDF page → RGBA pixels, in-house. PDFium (Chrome's PDF renderer, BSD/Apache) compiled to
 * WebAssembly through @hyzyla/pdfium (MIT): no native binary, no system fonts, runs in a Vercel
 * function. MuPDF's npm package is AGPL and pdf.js needs a canvas and font setup, so neither is
 * used. next.config.ts traces the .wasm file into the functions that render.
 */

/** Cloudinary's default PDF density. A US Letter page is 1275 × 1650 px at 150 dpi. */
export const PDF_DEFAULT_DPI = 150;
/** Largest page bitmap the engine draws (about 48 MP). */
const MAX_RENDER_PIXELS = 48_000_000;

let library: Promise<PDFiumLibrary> | null = null;

/**
 * The .wasm is read as bytes from a plain path (traced by next.config.ts), so the bundler never
 * tries to compile it as a module. A different install layout falls back to Node's resolver.
 */
function wasmPath(): string {
  const traced = join(process.cwd(), "node_modules", "@hyzyla", "pdfium", "dist", "pdfium.wasm");
  if (existsSync(traced)) return traced;
  const specifier = ["@hyzyla", "pdfium", "pdfium.wasm"].join("/");
  return createRequire(join(process.cwd(), "package.json")).resolve(specifier);
}

function pdfium(): Promise<PDFiumLibrary> {
  // next.config.ts traces the .wasm explicitly; this read must not make the tracer take the whole project.
  library ??= PDFiumLibrary.init({ wasmBinary: readFileSync(/*turbopackIgnore: true*/ wasmPath()) });
  library.catch(() => {
    library = null;
  });
  return library;
}

export type RenderedPage = { data: Buffer; width: number; height: number };

/** Scale (pixels per PDF point) for `dpi`, reduced when the page would be over the pixel cap. */
export function pdfRenderScale(pageWidthPt: number, pageHeightPt: number, dpi: number): number {
  let scale = dpi / 72;
  const pixels = pageWidthPt * scale * pageHeightPt * scale;
  if (pixels > MAX_RENDER_PIXELS) scale *= Math.sqrt(MAX_RENDER_PIXELS / pixels);
  return Math.max(0.05, scale);
}

/**
 * The bitmap size of a page drawn at `scale` (pixels per point): each side rounded to the
 * nearest pixel, as Ghostscript sizes its page (`MediaSize × resolution / 72 + 0.5`, cut to an
 * integer). Pages whose size is a whole number of points at 150 dpi (US Letter: 1275 × 1650) are
 * unchanged; small logo PDFs with fractional sizes are no longer a pixel or two short.
 */
export function pdfPagePixels(pageWidthPt: number, pageHeightPt: number, scale: number): { width: number; height: number } {
  return {
    width: Math.max(1, Math.floor(pageWidthPt * scale + 0.5)),
    height: Math.max(1, Math.floor(pageHeightPt * scale + 0.5)),
  };
}

/**
 * Draw one page (1-based) at `dpi` on a clear background, like Cloudinary: a logo exported to PDF
 * or .ai keeps its see-through areas, so trim and recolour find the artwork, not the page. The
 * encoder puts it on white only for formats with no transparency (JPEG). Throws a plain error
 * when the page is missing or the file is not a PDF PDFium can open (encrypted files included).
 */
export function renderPdfPage(bytes: Buffer, pageNumber: number, dpi: number = PDF_DEFAULT_DPI): Promise<RenderedPage> {
  // One render per page of the same bytes: callers that run several jobs on one original (the
  // parity check runs about 40) share it instead of growing PDFium's heap once per job. Keyed
  // weakly by the Buffer, so it goes when the caller drops the bytes. Callers only read the pixels.
  let pages = renderedPages.get(bytes);
  if (!pages) {
    pages = new Map();
    renderedPages.set(bytes, pages);
  }
  const key = `${Math.max(1, Math.floor(pageNumber))}@${dpi}`;
  let rendered = pages.get(key);
  if (!rendered) {
    rendered = renderPdfPageOnce(bytes, pageNumber, dpi);
    pages.set(key, rendered);
    const settled = pages;
    rendered.catch(() => settled.delete(key));
  }
  return rendered;
}

const renderedPages = new WeakMap<Buffer, Map<string, Promise<RenderedPage>>>();

async function renderPdfPageOnce(bytes: Buffer, pageNumber: number, dpi: number): Promise<RenderedPage> {
  const lib = await pdfium();
  const document = await lib.loadDocument(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  try {
    const index = Math.max(1, Math.floor(pageNumber)) - 1;
    if (index >= document.getPageCount()) throw new Error("That PDF page does not exist.");
    const page = document.getPage(index);
    const size = page.getOriginalSize();
    const scale = pdfRenderScale(size.originalWidth, size.originalHeight, dpi);
    const pixels = pdfPagePixels(size.originalWidth, size.originalHeight, scale);
    // The wrapper floors the page size in points before scaling (`getSize`), so a 44.22 × 41.81 pt
    // page came out 91 × 85 at 150 dpi instead of 92 × 87, squeezed. Asking for the pixel size
    // itself (scale 1) draws the whole page into exactly that bitmap.
    const rendered = await page.render({ scale: 1, width: pixels.width, height: pixels.height, render: "bitmap", colorSpace: "RGBA", transparent: true });
    return { data: Buffer.from(rendered.data.buffer, rendered.data.byteOffset, rendered.data.byteLength), width: rendered.width, height: rendered.height };
  } finally {
    document.destroy();
  }
}

/** A page's size in PDF points (1-based page), or null when the file cannot be opened. */
export async function pdfPageSize(bytes: Buffer, pageNumber: number): Promise<{ width: number; height: number } | null> {
  const lib = await pdfium();
  let document: Awaited<ReturnType<PDFiumLibrary["loadDocument"]>>;
  try {
    document = await lib.loadDocument(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  } catch {
    return null;
  }
  try {
    const index = Math.max(1, Math.floor(pageNumber)) - 1;
    if (index >= document.getPageCount()) return null;
    const size = document.getPage(index).getOriginalSize();
    return { width: size.originalWidth, height: size.originalHeight };
  } finally {
    document.destroy();
  }
}

/** How many pages a PDF has, or null when PDFium cannot open it (encrypted files included). */
export async function pdfPageCount(bytes: Buffer): Promise<number | null> {
  const lib = await pdfium();
  let document: Awaited<ReturnType<PDFiumLibrary["loadDocument"]>>;
  try {
    document = await lib.loadDocument(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  } catch {
    return null;
  }
  try {
    return document.getPageCount();
  } finally {
    document.destroy();
  }
}

/**
 * The text of a PDF's pages, in order (Oct 27, 2026, item 10: the AI reading gets every page's
 * words, not only the pictures of pages 1 and 2). Stops after `maxPages` pages or once `maxChars`
 * characters are collected; `pageCount` is the whole document's. Null when PDFium cannot open it.
 * Scanned pages with no text layer come back empty.
 */
export async function pdfPagesText(
  bytes: Buffer,
  limits: { maxPages: number; maxChars: number },
): Promise<{ pageCount: number; pages: string[] } | null> {
  const lib = await pdfium();
  let document: Awaited<ReturnType<PDFiumLibrary["loadDocument"]>>;
  try {
    document = await lib.loadDocument(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  } catch {
    return null;
  }
  try {
    const pageCount = document.getPageCount();
    const pages: string[] = [];
    let total = 0;
    for (let index = 0; index < pageCount && index < limits.maxPages && total < limits.maxChars; index += 1) {
      const page = document.getPage(index);
      try {
        const text = page.getText();
        pages.push(text);
        total += text.length;
      } catch {
        pages.push("");
      } finally {
        page.close();
      }
    }
    return { pageCount, pages };
  } finally {
    document.destroy();
  }
}
