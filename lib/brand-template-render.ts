import "server-only";
import { existsSync } from "node:fs";
import chromium from "@sparticuz/chromium";
import puppeteer, { type Browser } from "puppeteer-core";
import type { BuiltTemplate } from "./brand-template-html";
import { setPdfPageBoxes } from "./pdf-page-boxes";

/**
 * Headless Chromium for brand template downloads. On Vercel the binary comes from
 * @sparticuz/chromium; locally set CHROME_PATH or install Chrome. The page loads only data: URIs
 * (every request to the network is refused), so a render never fetches anything.
 */

export class RenderUnavailableError extends Error {
  constructor(message = "PDF and PNG downloads are not available on this server.") {
    super(message);
    this.name = "RenderUnavailableError";
  }
}

const LOCAL_CHROME = [
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
];

function onServerless(): boolean {
  return Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
}

async function launch(): Promise<Browser> {
  if (onServerless()) {
    return puppeteer.launch({
      args: chromium.args,
      executablePath: await chromium.executablePath(),
      headless: true,
      defaultViewport: null,
    });
  }
  const executablePath = process.env.CHROME_PATH || LOCAL_CHROME.find((path) => existsSync(path));
  if (!executablePath) throw new RenderUnavailableError("Set CHROME_PATH to a Chrome or Chromium binary to render templates locally.");
  return puppeteer.launch({
    executablePath,
    headless: true,
    args: ["--no-sandbox", "--disable-gpu", "--font-render-hinting=none"],
    defaultViewport: null,
  });
}

let browserPromise: Promise<Browser> | null = null;

/** One browser per server instance; relaunched if it closed or crashed. */
async function browser(): Promise<Browser> {
  if (browserPromise) {
    const existing = await browserPromise.catch(() => null);
    if (existing?.connected) return existing;
    browserPromise = null;
  }
  const next = launch();
  browserPromise = next;
  next.catch(() => {
    if (browserPromise === next) browserPromise = null;
  });
  return next;
}

const PX_PER_PT = 96 / 72;

/** Pixels per CSS pixel in PNG downloads: about 300 dpi for print items, 2× for email. */
export function pngScale(built: BuiltTemplate): number {
  return built.kind === "print" ? 3 : 2;
}

export async function renderTemplate(doc: string, built: BuiltTemplate, format: "pdf" | "png"): Promise<Buffer> {
  let instance: Browser;
  try {
    instance = await browser();
  } catch (error) {
    if (error instanceof RenderUnavailableError) throw error;
    console.error("brand template: browser launch failed", error instanceof Error ? error.name : "unknown");
    throw new RenderUnavailableError();
  }
  const page = await instance.newPage();
  try {
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      const url = request.url();
      if (url.startsWith("data:") || url === "about:blank") void request.continue();
      else void request.abort("blockedbyclient");
    });
    const width = built.kind === "print" ? Math.ceil(built.widthPt * PX_PER_PT) : built.widthPx;
    const height = built.kind === "print" ? Math.ceil(built.heightPt * PX_PER_PT) : 400;
    await page.setViewport({ width, height, deviceScaleFactor: format === "png" ? pngScale(built) : 1 });
    await page.setContent(doc, { waitUntil: "load", timeout: 20_000 });
    await page.evaluateHandle("document.fonts.ready");
    if (format === "pdf") {
      const pdf = Buffer.from(await page.pdf({ printBackground: true, preferCSSPageSize: true, timeout: 30_000 }));
      // Chromium rounds some paper sizes (297 pt comes out 297.12) and writes no TrimBox; set them exactly.
      if (built.kind !== "print") return pdf;
      return setPdfPageBoxes(pdf, { widthPt: built.widthPt, heightPt: built.heightPt, ...built.boxes });
    }
    const sheet = await page.$("#sheet");
    if (!sheet) throw new Error("Template sheet missing.");
    const shot = await sheet.screenshot({ type: "png", omitBackground: false });
    return Buffer.from(shot);
  } finally {
    await page.close().catch(() => undefined);
  }
}
