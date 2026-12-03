import assert from "node:assert/strict";
import Module from "node:module";
import path from "node:path";
import test from "node:test";
import sharp from "sharp";

// `tsx --test` does not load scripts/register-server-only.mjs. Stub the marker first.
const moduleWithResolve = Module as unknown as {
  _resolveFilename: (request: string, parent: NodeJS.Module | null | undefined, isMain: boolean, options?: object) => string;
};
const previousResolve = moduleWithResolve._resolveFilename;
moduleWithResolve._resolveFilename = function (request, parent, isMain, options) {
  if (request === "server-only") return path.join(process.cwd(), "scripts/server-only-stub.cjs");
  return previousResolve.call(this, request, parent, isMain, options);
};

import { isIdentityChain, memoryDerivedStore, parseCloudinaryChain, parseDeliveryParts } from "./image-ops";
import { planGeometry, plannedOutputSize } from "./image-geometry";
import { auditedTransforms } from "./media-transform-audit";
import { BUILTIN_DOWNLOAD_SIZES, outputSizeLine } from "./download-sizes";
import { logoRasterChain } from "./brand-template-logo-url";
import { readFileSync } from "node:fs";
import { readableMarkLayer } from "./watermark-mark";
import { protectedMarkChain } from "./cloudinary";

// Server-only modules load after the stub above (tsx compiles to CommonJS, so no top-level await).
let runImageJob: typeof import("./image-engine").runImageJob;
let mozjpegFor: typeof import("./image-engine").mozjpegFor;
let derivedFromBytes: typeof import("./media-engine-server").derivedFromBytes;

/**
 * Parity: the engine's output size and format for every transform the app builds, against
 * Cloudinary's documented crop modes. Download sizes use the app's own "Comes out W × H" model
 * (lib/download-sizes.ts outputSizeLine), which is what staff are told Cloudinary will deliver.
 */

async function photo(width: number, height: number): Promise<Buffer> {
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${width}" height="${height}" fill="#3a6ea5"/>
    <circle cx="${Math.round(width * 0.7)}" cy="${Math.round(height * 0.3)}" r="${Math.round(Math.min(width, height) / 6)}" fill="#ff6800"/>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer();
}

/** Transparent logo: black bar at (300, 200), 1200 × 300, on a 2000 × 800 clear canvas. */
async function logo(): Promise<Buffer> {
  const svg = `<svg width="2000" height="800" xmlns="http://www.w3.org/2000/svg"><rect x="300" y="200" width="1200" height="300" fill="#000"/></svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

const MARK_SVG = Buffer.from(
  `<svg xmlns="http://www.w3.org/2000/svg" width="500" height="200" viewBox="0 0 500 200"><rect x="20" y="20" width="460" height="160" fill="#751c1b"/></svg>`,
);

/** A real two-page PDF (US Letter): orange square on page 1, maroon on page 2. */
function pdf(): Buffer {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << >> >>",
    null,
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 792 612] /Contents 6 0 R /Resources << >> >>",
    null,
  ];
  const streams: Record<number, string> = { 3: "1 0.4 0 rg 100 100 300 300 re f", 5: "0.46 0.11 0.1 rg 50 50 200 200 re f" };
  let body = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body));
    const content = object ?? `<< /Length ${streams[index].length} >>\nstream\n${streams[index]}\nendstream`;
    body += `${index + 1} 0 obj\n${content}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body);
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

async function run(input: Buffer, mime: string, chain: string, extension: string | null) {
  const job = parseCloudinaryChain(chain, { mime, extension });
  assert.ok(job, chain);
  const out = await runImageJob(input, mime, job);
  const meta = await sharp(out.bytes).metadata();
  // The bytes are what the result says they are.
  const fmt = meta.format === "jpeg" ? "jpg" : meta.format === "heif" ? "avif" : meta.format;
  assert.equal(fmt, out.format, `${chain}: bytes are ${meta.format}`);
  assert.equal(meta.width, out.width);
  assert.equal(meta.height, out.height);
  return { ...out, meta };
}

function pixels(line: string): [number, number] {
  const match = /(\d+) × (\d+) px/.exec(line);
  assert.ok(match, line);
  return [Number(match[1]), Number(match[2])];
}

const PHOTO_SIZE = { width: 3000, height: 2000 };
let photoBytes: Buffer;
let logoBytes: Buffer;

test.before(async () => {
  ({ runImageJob, mozjpegFor } = await import("./image-engine"));
  ({ derivedFromBytes } = await import("./media-engine-server"));
  photoBytes = await photo(PHOTO_SIZE.width, PHOTO_SIZE.height);
  logoBytes = await logo();
});

test("display variants: size and format match Cloudinary for photos, logos, SVGs, and PDFs", async () => {
  // Computed sides are rounded to the nearest pixel, as Cloudinary does (lib/image-geometry.ts):
  // 3000 × 2000 at 1600 wide is 1066.67 tall, so 1067. `f_auto` previews are WebP, even when a
  // later `f_png` follows (PDFs), as Cloudinary keeps its automatic format.
  const want: Record<string, [number, number, string]> = {
    "grid (jpg)": [400, 300, "webp"],
    "detail (jpg)": [1600, 1067, "webp"],
    "full (jpg)": [2560, 1707, "webp"],
    "core (jpg)": [400, 267, "webp"],
    "review (jpg)": [1200, 800, "webp"],
    // The guest mark is wider than a grid tile: like Cloudinary, the picture grows to hold it.
    "guest mark + grid (jpg)": [1102, 300, "webp"],
    // Two caps in a row (detail, then 1200): 1067 × 0.75 = 800.25, so 800.
    "restricted tiled mark + detail (jpg)": [1200, 800, "webp"],
    "grid (png)": [400, 300, "webp"],
    "detail (png)": [1600, 640, "webp"],
    "core (png)": [400, 160, "webp"],
    "review (png)": [1200, 480, "webp"],
    "grid (pdf)": [400, 300, "webp"],
    "detail (pdf)": [1275, 1650, "webp"],
    "review (pdf)": [1200, 1553, "webp"],
    "guest mark + grid (pdf)": [1102, 300, "webp"],
    "restricted tiled mark + detail (pdf)": [1200, 1553, "webp"],
    "detail (svg)": [500, 200, "webp"],
    "review (svg)": [500, 200, "webp"],
    "guest mark + grid (svg)": [1102, 300, "webp"],
  };
  const inputs: Record<string, [Buffer, string]> = {
    jpg: [photoBytes, "image/jpeg"],
    png: [logoBytes, "image/png"],
    pdf: [pdf(), "application/pdf"],
    svg: [MARK_SVG, "image/svg+xml"],
  };
  const rows = auditedTransforms().filter((row) => row.name in want);
  assert.equal(rows.length, Object.keys(want).length);
  for (const row of rows) {
    const parts = parseDeliveryParts(row.url)!;
    const ext = /\((\w+)\)$/.exec(row.name)![1];
    const [input, mime] = inputs[ext];
    const out = await run(input, mime, parts.chain, parts.extension);
    assert.deepEqual([out.width, out.height, out.format], want[row.name], row.name);
  }
});

test("download sizes: every built-in size comes out at the size the sizes dialog promises", async () => {
  for (const source of ["photo", "logo"] as const) {
    const input = source === "photo" ? photoBytes : logoBytes;
    const mime = source === "photo" ? "image/jpeg" : "image/png";
    const size = source === "photo" ? PHOTO_SIZE : { width: 2000, height: 800 };
    for (const preset of BUILTIN_DOWNLOAD_SIZES) {
      if (preset.format === "original") continue;
      const row = auditedTransforms().find((item) => item.name === `download ${preset.slug} (${source === "photo" ? "photo" : "logo png"})`);
      assert.ok(row, preset.slug);
      const parts = parseDeliveryParts(row.url)!;
      const out = await run(input, mime, parts.chain, parts.extension);
      const promised = pixels(
        outputSizeLine({
          format: preset.format,
          maxWidth: preset.max_width,
          maxHeight: preset.max_height,
          cropAspect: preset.crop_aspect,
          sourceWidth: size.width,
          sourceHeight: size.height,
          graphic: source === "logo",
        }),
      );
      assert.deepEqual([out.width, out.height], promised, `${preset.slug} (${source})`);
      assert.equal(out.format, parts.extension, `${preset.slug} (${source}) format`);
      if (preset.slug === "print-300") assert.equal(out.meta.density, 300);
    }
  }
});

test("geometry planner agrees with the engine for every audited chain", async () => {
  for (const row of auditedTransforms()) {
    if (row.mime !== "image/jpeg") continue;
    // A placed text layer can grow the picture by its measured ink, which the planner does not draw.
    if (row.name.startsWith("guest mark")) continue;
    const parts = parseDeliveryParts(row.url)!;
    if (isIdentityChain(parts.chain)) continue;
    const job = parseCloudinaryChain(parts.chain, { mime: row.mime, extension: parts.extension })!;
    const out = await runImageJob(photoBytes, row.mime, job);
    assert.deepEqual({ width: out.width, height: out.height }, plannedOutputSize(job.steps, PHOTO_SIZE), row.name);
  }
});

test("crop modes follow Cloudinary: limit never enlarges, fill and pad hit the box, lfill clamps the box to the picture", () => {
  const small = { width: 300, height: 200 };
  assert.deepEqual(planGeometry({ op: "limit", width: 1600 }, small).out, small);
  assert.deepEqual(planGeometry({ op: "fit", width: 600, height: 600 }, small).out, { width: 600, height: 400 });
  assert.deepEqual(planGeometry({ op: "fill", width: 400, height: 300, gravity: "auto", enlarge: true }, small).out, { width: 400, height: 300 });
  // Measured on Cloudinary: c_lfill,w_400,h_300 of 300 × 200 is 300 × 200, of 500 × 200 is 400 × 200.
  assert.deepEqual(planGeometry({ op: "fill", width: 400, height: 400, gravity: "auto", enlarge: false }, small).out, { width: 300, height: 200 });
  assert.deepEqual(planGeometry({ op: "fill", width: 400, height: 300, gravity: "center", enlarge: false }, { width: 500, height: 200 }).out, { width: 400, height: 200 });
  assert.deepEqual(planGeometry({ op: "fill", aspect: "9:16", gravity: "auto", enlarge: true }, PHOTO_SIZE).out, { width: 1125, height: 2000 });
  assert.deepEqual(planGeometry({ op: "pad", aspect: "1:1", background: "#ffffff" }, small).out, { width: 300, height: 300 });
  assert.deepEqual(planGeometry({ op: "pad", width: 500, height: 500, background: "#ffffff" }, small).out, { width: 500, height: 500 });
  assert.deepEqual(planGeometry({ op: "scale", height: 100 }, small).out, { width: 150, height: 100 });
  assert.deepEqual(planGeometry({ op: "crop", x: 250, y: 150, width: 200, height: 200 }, small).out, { width: 50, height: 50 });
});

test("small files are never enlarged by a size", async () => {
  const tiny = await photo(300, 200);
  for (const chain of ["t_almdam_detail", "c_limit,w_3508,h_3508/f_jpg,q_95/dn_300/cs_srgb", "c_fill,g_auto,ar_4:5/c_limit,w_1080,h_1350,f_jpg,q_auto/cs_srgb"]) {
    const out = await run(tiny, "image/jpeg", chain, "jpg");
    assert.ok(out.width <= 300 && out.height <= 200, `${chain}: ${out.width}×${out.height}`);
  }
});

test("PDF pages: page 1 by default, pg_2 for the second page, and a missing page is an error", async () => {
  const doc = pdf();
  const first = await run(doc, "application/pdf", "c_limit,w_2000,f_png", "pdf");
  assert.deepEqual([first.width, first.height], [1275, 1650]);
  const second = await run(doc, "application/pdf", "pg_2,c_limit,w_2000,f_png", "pdf");
  assert.deepEqual([second.width, second.height], [1650, 1275]);
  // The orange square on page 1 sits 100 pt from the bottom left: sample its middle.
  const { data, info } = await sharp(first.bytes).raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3);
  const middle = at(Math.round((250 / 612) * 1275), Math.round(((792 - 250) / 792) * 1650));
  assert.ok(middle[0] > 230 && middle[1] > 80 && middle[1] < 130 && middle[2] < 30, `orange, got ${[...middle]}`);
  // The page itself is clear, like Cloudinary's PDF pictures.
  assert.equal(info.channels, 4);
  assert.equal(data[(5 * info.width + 5) * 4 + 3], 0, "page background is see-through");
  const job = parseCloudinaryChain("pg_9,c_limit,w_100,f_png", { mime: "application/pdf", extension: "pdf" })!;
  await assert.rejects(runImageJob(doc, "application/pdf", job), /page does not exist/);
});

test("brand logos: limit, trim, recolour, and 8-bit RGBA PNG", async () => {
  const out = await run(logoBytes, "image/png", "c_limit,w_3000,h_3000,f_png,fl_png32/e_trim/e_colorize:100,co_rgb:f36329/f_png,fl_png32", "png");
  assert.deepEqual([out.width, out.height], [1200, 300]);
  assert.equal(out.meta.channels, 4);
  assert.equal(out.meta.depth, "uchar");
  const { data } = await sharp(out.bytes).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([...data.subarray(0, 4)], [0xf3, 0x63, 0x29, 255]);
  // Email: trimmed probe, crop to the measured ink, scale to twice the shown height.
  const email = await run(logoBytes, "image/png", "c_limit,w_800,h_800,f_png,fl_png32/e_trim/c_crop,x_0,y_0,w_480,h_120/c_scale,h_208/f_png,fl_png32", "png");
  assert.deepEqual([email.width, email.height], [832, 208]);
});

test("Core logo trims come out at Cloudinary's sizes (8000 × 4500 text logo, demo cloud, October 2026)", async () => {
  // Plain Arial text drawn by Cloudinary on a clear 8000 × 4500 canvas (lib/test-fixtures). With
  // Mitchell and libvips' trim the engine made 1764 × 208 and 882 × 103 here.
  const bytes = readFileSync(path.join(process.cwd(), "lib/test-fixtures/logo-text-8000.png"));
  const cases: [string, number, number][] = [
    [logoRasterChain({ edge: 3000, tint: "f36329", scaleHeight: null, trim: true }), 1653, 192],
    [logoRasterChain({ edge: 800, tint: null, scaleHeight: 208, trim: true }), 1768, 208],
    [logoRasterChain({ edge: 1600, tint: null, scaleHeight: null, trim: true }), 882, 102],
  ];
  for (const [chain, width, height] of cases) {
    const out = await run(bytes, "image/png", chain, "png");
    assert.deepEqual([out.width, out.height], [width, height], chain);
  }
});

test("Core: palette PNG for the mono master, scale with print density, JPEG on white", async () => {
  const palette = await run(logoBytes, "image/png", "fl_png8,f_png", "png");
  assert.equal(palette.meta.isPalette, true);
  const custom = await run(logoBytes, "image/png", "c_scale,w_2400/c_limit,w_8000,h_8000,f_png/dn_300", "png");
  assert.deepEqual([custom.width, custom.height, custom.meta.density], [2400, 960, 300]);
  const jpeg = await run(logoBytes, "image/png", "c_limit,w_512,h_512,f_jpg", "png");
  assert.equal(jpeg.format, "jpg");
  const { data } = await sharp(jpeg.bytes).raw().toBuffer({ resolveWithObject: true });
  assert.ok(data[0] > 245 && data[1] > 245 && data[2] > 245, "see-through areas become white");
});

test("marks: corner, cover, centred guest, and tiled tree change the picture where they should", async () => {
  const plain = await run(photoBytes, "image/jpeg", "c_limit,w_1600,f_png", "jpg");
  const chains = {
    corner:
      "c_limit,w_1600,f_png/l_text:Arial_42_bold:Autumn%20Lake,co_rgb:ffffff,e_outline:outer:10:0,o_90,g_south_east,x_24,y_24/l_text:Arial_36_bold:Autumn%20Lake,co_rgb:1c1917,o_90,g_south_east,x_24,y_24",
    guest:
      "c_limit,w_1600,f_png/l_text:Arial_80_bold:Preview%20only,co_rgb:ffffff,e_outline:outer:10:0,o_70,g_center/l_text:Arial_72_bold:Preview%20only,co_rgb:1c1917,o_70,g_center",
    tiled:
      "c_limit,w_1600,f_png/l_asset-library:corporate:a22b1bb3-6429-433f-918b-201ca6d46f21,e_colorize:100,co_rgb:ffffff,fl_relative,w_0.12,o_22,a_-30,x_17,y_3,fl_tiled",
  };
  const base = await sharp(plain.bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  const region = (data: Buffer, width: number, x0: number, y0: number, x1: number, y1: number) => {
    let changed = 0;
    for (let y = y0; y < y1; y += 2) {
      for (let x = x0; x < x1; x += 2) {
        const i = (y * width + x) * 3;
        if (Math.abs(data[i] - base.data[i]) + Math.abs(data[i + 1] - base.data[i + 1]) + Math.abs(data[i + 2] - base.data[i + 2]) > 30) changed++;
      }
    }
    return changed;
  };
  const w = base.info.width;
  const h = base.info.height;
  const corner = (await sharp((await run(photoBytes, "image/jpeg", chains.corner, "jpg")).bytes).removeAlpha().raw().toBuffer()) as Buffer;
  assert.ok(region(corner, w, w - 400, h - 120, w - 10, h - 10) > 50, "corner mark in the bottom right");
  assert.equal(region(corner, w, 0, 0, 400, 120), 0, "nothing in the top left");
  const guest = (await sharp((await run(photoBytes, "image/jpeg", chains.guest, "jpg")).bytes).removeAlpha().raw().toBuffer()) as Buffer;
  const cx = Math.round(w / 2);
  const cy = Math.round(h / 2);
  assert.ok(region(guest, w, cx - 200, cy - 40, cx + 200, cy + 40) > 50, "guest mark in the middle");
  const tiled = (await sharp((await run(photoBytes, "image/jpeg", chains.tiled, "jpg")).bytes).removeAlpha().raw().toBuffer()) as Buffer;
  for (const [x, y] of [[0, 0], [w - 300, 0], [0, h - 300], [w - 300, h - 300]]) {
    assert.ok(region(tiled, w, x, y, x + 300, y + 300) > 20, `tiles reach ${x},${y}`);
  }
});

test("the stronger protected mark (item 9) clearly marks a bright photo, keeps its size, and is grey", async () => {
  const width = 1200;
  const height = 800;
  const bright = await sharp({ create: { width, height, channels: 3, background: { r: 248, g: 246, b: 240 } } }).jpeg().toBuffer();
  const chain = `c_limit,w_1200,q_auto:low/${protectedMarkChain("asset-a")}/f_jpg`;
  const out = await run(bright, "image/jpeg", chain, "jpg");
  assert.equal(out.width, width, "tiled layers never grow the picture");
  assert.equal(out.height, height);
  const raw = await sharp(out.bytes).removeAlpha().raw().toBuffer();
  let marked = 0;
  let dark = 0;
  let coloured = 0;
  for (let i = 0; i < raw.length; i += 3) {
    const [r, g, b] = [raw[i], raw[i + 1], raw[i + 2]];
    if (248 + 246 + 240 - (r + g + b) > 45) marked++;
    if (r + g + b < 480) dark++;
    // Grey marks on an off-white photo: no channel strays far from the others beyond the photo's tint.
    if (Math.max(r, g, b) - Math.min(r, g, b) > 30) coloured++;
  }
  const pixels = raw.length / 3;
  assert.ok(marked / pixels > 0.2, `a fifth of a bright photo is visibly marked (got ${((marked / pixels) * 100).toFixed(1)} %)`);
  assert.ok(dark / pixels > 0.02, "the dark words show on a bright photo");
  assert.ok(coloured / pixels < 0.01, "the mark is grey, never coloured");
  // The same mark on a small picture (a guest grid tile) still fits it.
  const small = await sharp({ create: { width: 400, height: 300, channels: 3, background: { r: 30, g: 30, b: 30 } } }).jpeg().toBuffer();
  const tile = await run(small, "image/jpeg", chain, "jpg");
  assert.deepEqual([tile.width, tile.height], [400, 300]);
});

test("an explicit crop picked on Cloudinary's reduced copy lands on the same spot of the bigger original", async () => {
  // Left half red, right half blue. The crop (in the 1500-wide copy's pixels) is all blue.
  const original = await sharp(
    Buffer.from(`<svg width="3000" height="2000" xmlns="http://www.w3.org/2000/svg"><rect width="1500" height="2000" fill="#f00"/><rect x="1500" width="1500" height="2000" fill="#00f"/></svg>`),
  )
    .png()
    .toBuffer();
  const job = parseCloudinaryChain("c_crop,x_900,y_100,w_500,h_500/c_limit,w_100,h_100,f_png", { mime: "image/png", extension: "png" })!;
  const scaled = await runImageJob(original, "image/png", job, { reference: { width: 1500, height: 1000 } });
  const { data } = await sharp(scaled.bytes).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([data[0], data[2]], [0, 255], "blue: scaled to the original");
  const unscaled = await runImageJob(original, "image/png", job);
  const raw = await sharp(unscaled.bytes).raw().toBuffer();
  assert.deepEqual([raw[0], raw[2]], [255, 0], "red without the reference size");
});

test("a broken file is a plain engine error, not a crash", async () => {
  const job = parseCloudinaryChain("t_almdam_grid", { mime: "image/jpeg", extension: "jpg" })!;
  await assert.rejects(runImageJob(Buffer.from("not an image"), "image/jpeg", job), { name: "EngineError", message: "This file could not be read." });
});

test("cache: the same tint and size is made once and then read from the store", async () => {
  const store = memoryDerivedStore();
  const job = parseCloudinaryChain("c_limit,w_256,h_256,f_png", { mime: "image/svg+xml", extension: "png" })!;
  const first = await derivedFromBytes(MARK_SVG, "image/svg+xml", job, store);
  const second = await derivedFromBytes(MARK_SVG, "image/svg+xml", job, store);
  assert.equal(first.cache, "miss");
  assert.equal(second.cache, "hit");
  assert.equal(store.puts, 1);
  assert.ok(first.bytes.equals(second.bytes));
  const other = await derivedFromBytes(Buffer.concat([MARK_SVG, Buffer.from(" ")]), "image/svg+xml", job, store);
  assert.equal(other.cache, "miss");
  assert.equal(store.keys().length, 2);
});

// ---------------------------------------------------------------------------------------------
// Real PDF logos (Chrome's PDF writer, vector art on a clear 4 in page): the corporate tree in
// orange, and the same tree in white, as light logos are exported for dark backgrounds.
// ---------------------------------------------------------------------------------------------

function fixture(name: string): Buffer {
  return readFileSync(path.join(process.cwd(), "lib/test-fixtures", name));
}

async function rgba(bytes: Buffer) {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const px = (x: number, y: number) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
  let clear = 0;
  let solid = 0;
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] === 0) clear++;
    else if (data[i] === 255) solid++;
  }
  const total = info.width * info.height;
  return { info, px, clearShare: clear / total, solidShare: solid / total };
}

test("PDF and .ai logos: drawn on a clear page; JPEG puts them on white", async () => {
  for (const name of ["logo-orange.pdf", "logo-white.pdf"]) {
    const doc = fixture(name);
    const png = await run(doc, "application/pdf", "c_limit,w_1000,f_png", "pdf");
    const shown = await rgba(png.bytes);
    assert.equal(png.meta.hasAlpha, true, `${name}: keeps transparency`);
    // Clear, not white. (A palette PNG keeps its own colour under fully clear pixels; only alpha
    // matters there, and fl_png32 outputs, which Core and brand templates read, stay RGBA.)
    assert.equal(shown.px(2, 2)[3], 0, `${name}: corner is clear, not white`);
    assert.ok(shown.clearShare > 0.5, `${name}: most of the page is clear`);
    const grid = await run(doc, "application/pdf", "t_almdam_grid", "pdf");
    assert.equal(grid.meta.hasAlpha, true, `${name}: grid tile keeps transparency`);
    const jpeg = await run(doc, "application/pdf", "c_limit,w_600,f_jpg", "pdf");
    const flat = await sharp(jpeg.bytes).raw().toBuffer();
    assert.ok(flat[0] > 250 && flat[1] > 250 && flat[2] > 250, `${name}: JPEG corner is white`);
  }
  // The orange art is orange (not a white page with orange on it).
  const orange = await rgba((await run(fixture("logo-orange.pdf"), "application/pdf", "c_limit,w_600,f_png", "pdf")).bytes);
  const trunk = orange.px(300, 310);
  assert.deepEqual(trunk, [0xf4, 0x77, 0x34, 255], "trunk is the logo's orange #f47734");
});

test("brand-template recolour on a PDF logo gives the logo's shape, not a solid rectangle", async () => {
  const tint = "c2410c";
  const chains = {
    print: logoRasterChain({ edge: 3000, tint, scaleHeight: null, trim: true }),
    scaled: logoRasterChain({ edge: 1600, tint, scaleHeight: 400, trim: true }),
    measured: logoRasterChain({ edge: 800, tint, scaleHeight: 208, trim: false, crop: { x: 197, y: 177, width: 403, height: 431 } }),
  };
  for (const name of ["logo-orange.pdf", "logo-white.pdf"]) {
    const doc = fixture(name);
    for (const [label, chain] of Object.entries(chains)) {
      const out = await run(doc, "application/pdf", chain, "png");
      const shown = await rgba(out.bytes);
      assert.equal(out.meta.channels, 4, `${name} ${label}: RGBA (fl_png32)`);
      // Trimmed to the artwork: square-ish tree, nowhere near the 4 in page around it.
      if (label === "print") {
        assert.ok(out.width < 2900 && out.height < 2900, `${name} ${label}: trimmed, got ${out.width}×${out.height}`);
        assert.ok(Math.abs(out.width / out.height - 376 / 402) < 0.03, `${name} ${label}: logo proportions`);
      }
      if (label === "scaled") assert.equal(out.height, 400);
      // A shape: plenty of clear pixels between leaves, and the ink is the tint.
      assert.ok(shown.clearShare > 0.25 && shown.clearShare < 0.9, `${name} ${label}: clear share ${shown.clearShare}`);
      assert.ok(shown.solidShare > 0.08, `${name} ${label}: solid share ${shown.solidShare}`);
      const { data } = await sharp(out.bytes).raw().toBuffer({ resolveWithObject: true });
      for (let i = 0; i < data.length; i += 4) {
        if (data[i + 3] !== 255) continue;
        assert.deepEqual([data[i], data[i + 1], data[i + 2]], [0xc2, 0x41, 0x0c], `${name} ${label}: ink is the tint`);
        break;
      }
    }
  }
});

test("opaque pictures are written without an alpha channel; see-through ones and fl_png32 keep it", async () => {
  const opaquePng = await sharp({ create: { width: 64, height: 48, channels: 4, background: { r: 10, g: 120, b: 200, alpha: 1 } } })
    .png()
    .toBuffer();
  assert.equal((await sharp(opaquePng).metadata()).hasAlpha, true, "input has an (unused) alpha channel");
  for (const chain of ["c_limit,w_32,f_png", "t_almdam_grid", "c_limit,w_32,f_avif"]) {
    const out = await run(opaquePng, "image/png", chain, "png");
    assert.equal(out.meta.hasAlpha, false, `${chain}: no alpha`);
  }
  const png32 = await run(opaquePng, "image/png", "c_limit,w_32,f_png,fl_png32", "png");
  assert.equal(png32.meta.channels, 4, "fl_png32 stays RGBA");
  const seeThrough = await run(logoBytes, "image/png", "c_limit,w_400,f_png", "png");
  assert.equal(seeThrough.meta.hasAlpha, true, "a logo with clear areas keeps them");
  const jpeg = await run(photoBytes, "image/jpeg", "c_limit,w_800,f_png", "jpg");
  assert.equal(jpeg.meta.hasAlpha, false, "a photo as PNG has no alpha channel");
});

test("JPEG: mozjpeg up to 36 MP (progressive, smaller), libjpeg-turbo above", async () => {
  assert.equal(mozjpegFor(1600, 1200), true);
  assert.equal(mozjpegFor(3508, 2480), true, "A4 at 300 dpi, over the old 4 MP limit");
  assert.equal(mozjpegFor(7200, 5000), true);
  assert.equal(mozjpegFor(8000, 6000), false);
  const out = await run(photoBytes, "image/jpeg", "c_limit,w_3000,h_3000/f_jpg,q_80", "jpg");
  assert.deepEqual([out.width, out.height], [3000, 2000]);
  assert.equal(out.meta.isProgressive, true, "6 MP size uses mozjpeg");
});

test("CMYK and ICC-tagged originals come out as sRGB", async () => {
  // A CMYK JPEG as print software writes it (Adobe marker, inverted CMYK, no profile): patches of
  // Autumn Lake orange #ff6800, maroon #751c1b, and blue #3a6ea5.
  const cmyk = fixture("cmyk.jpg");
  const meta = await sharp(cmyk).metadata();
  assert.equal(meta.space, "cmyk");
  for (const chain of ["c_limit,w_96,f_png", "c_limit,w_48,f_png", "t_almdam_grid"]) {
    const out = await run(cmyk, "image/jpeg", chain, "jpg");
    assert.equal(out.meta.space, "srgb", chain);
    assert.equal(out.meta.icc, undefined, `${chain}: no profile left on the output`);
  }
  const out = await run(cmyk, "image/jpeg", "c_limit,w_96,f_png", "jpg");
  const { data, info } = await sharp(out.bytes).raw().toBuffer({ resolveWithObject: true });
  const at = (x: number) => [...data.subarray((16 * info.width + x) * info.channels, (16 * info.width + x) * info.channels + 3)];
  const close = (got: number[], want: number[], label: string) =>
    assert.ok(got.every((value, i) => Math.abs(value - want[i]) <= 30), `${label}: got ${got}, want about ${want}`);
  close(at(16), [0xff, 0x68, 0x00], "orange");
  close(at(48), [0x75, 0x1c, 0x1b], "maroon");
  close(at(80), [0x3a, 0x6e, 0xa5], "blue");

  // Display P3: the pixel values are P3, the profile says so; sRGB output restores the colour.
  const p3 = await sharp({ create: { width: 32, height: 32, channels: 3, background: "#ff6800" } }).withIccProfile("p3").png().toBuffer();
  assert.ok((await sharp(p3).metadata()).icc, "fixture is ICC-tagged");
  const fromP3 = await run(p3, "image/png", "c_limit,w_16,f_png", "png");
  const rgb = [...(await sharp(fromP3.bytes).raw().toBuffer()).subarray(0, 3)];
  close(rgb, [0xff, 0x68, 0x00], "P3 orange");
  assert.equal(fromP3.meta.icc, undefined);
});

test("pixel probe (files with no Cloudinary copy): size and real transparency, from the whole file or its first bytes", async () => {
  const { probePixels } = await import("./original-probe");
  const opaqueWithChannel = await sharp({ create: { width: 300, height: 200, channels: 4, background: { r: 1, g: 2, b: 3, alpha: 1 } } })
    .png()
    .toBuffer();
  assert.deepEqual(await probePixels(opaqueWithChannel, "image/png"), { width: 300, height: 200, hasAlpha: false });
  assert.deepEqual(await probePixels(logoBytes, "image/png"), { width: 2000, height: 800, hasAlpha: true });
  assert.deepEqual(await probePixels(photoBytes, "image/jpeg"), { width: 3000, height: 2000, hasAlpha: false });
  // Only the headers: the size is still known; transparency is not guessed.
  assert.deepEqual(await probePixels(logoBytes.subarray(0, 4096), "image/png", { complete: false }), {
    width: 2000,
    height: 800,
    hasAlpha: null,
  });
  assert.deepEqual(await probePixels(photoBytes.subarray(0, 4096), "image/jpeg", { complete: false }), {
    width: 3000,
    height: 2000,
    hasAlpha: false,
  });
  // A real PDF logo: the first page at 150 dpi (4 in square).
  assert.deepEqual(await probePixels(fixture("logo-orange.pdf"), "application/pdf"), { width: 600, height: 600, hasAlpha: null });
  assert.equal(await probePixels(Buffer.from("not an image"), "image/png"), null);
});

// ---------------------------------------------------------------------------
// Parity fixes 2: crop focus, rounding, PNG size, watermark
// ---------------------------------------------------------------------------

/** White picture with one saturated, edgy subject (an orange disc with a maroon ring) centred at `cx`. */
async function subjectPhoto(width: number, height: number, cx: number): Promise<Buffer> {
  const r = Math.round(height / 6);
  const svg = `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${width}" height="${height}" fill="#ffffff"/>
    <circle cx="${cx}" cy="${height / 2}" r="${r}" fill="#ff6800" stroke="#751c1b" stroke-width="${Math.round(r / 6)}"/>
  </svg>`;
  return sharp(Buffer.from(svg)).jpeg({ quality: 92 }).toBuffer();
}

/** Horizontal centre of the orange pixels, as a share of the picture's width. */
async function orangeCentre(bytes: Buffer): Promise<number> {
  const { data, info } = await sharp(bytes).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  let sum = 0;
  let count = 0;
  for (let i = 0; i < data.length; i += 3) {
    if (data[i] > 200 && data[i + 1] > 70 && data[i + 1] < 140 && data[i + 2] < 60) {
      sum += (i / 3) % info.width;
      count++;
    }
  }
  assert.ok(count > 0, "subject is in the crop");
  return sum / count / info.width;
}

test("g_auto: the crop is centred on the subject (centroid of edge energy), and a text page keeps its body", async () => {
  const chain = "c_fill,g_auto,ar_1:1/c_limit,w_1080,h_1080,f_jpg,q_auto/cs_srgb";
  // Subject at 30 % of a wide picture: centred in the crop.
  const leftInput = await subjectPhoto(3200, 1800, 960);
  const left = await run(leftInput, "image/jpeg", chain, "jpg");
  assert.deepEqual([left.width, left.height], [1080, 1080]);
  const leftAt = await orangeCentre(left.bytes);
  assert.ok(Math.abs(leftAt - 0.5) < 0.02, `left subject at ${leftAt.toFixed(3)}`);
  // Mirror image.
  const rightAt = await orangeCentre((await run(await subjectPhoto(3200, 1800, 3200 - 960), "image/jpeg", chain, "jpg")).bytes);
  assert.ok(Math.abs(rightAt - 0.5) < 0.02, `right subject at ${rightAt.toFixed(3)}`);
  // Near an edge the crop stops at the edge.
  const edgeAt = await orangeCentre((await run(await subjectPhoto(3200, 1800, 300), "image/jpeg", chain, "jpg")).bytes);
  assert.ok(Math.abs(edgeAt - 300 / 1800) < 0.02, `edge subject at ${edgeAt.toFixed(3)}`);
  // A crop step later in the chain (pixels already decoded) places the subject the same way.
  const later = await run(leftInput, "image/jpeg", `c_limit,w_3200/${chain}`, "jpg");
  assert.ok(Math.abs((await orangeCentre(later.bytes)) - leftAt) < 0.01);
  // A see-through picture is looked at on white: dark marks on a clear page pull the crop to them
  // (before, clear areas read as black and the crop stuck to the top-left corner).
  const page = await sharp({ create: { width: 1000, height: 2000, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: Buffer.from(`<svg width="1000" height="2000" xmlns="http://www.w3.org/2000/svg"><g fill="#111">${Array.from({ length: 12 }, (_, i) => `<rect x="100" y="${1000 + i * 70}" width="800" height="20"/>`).join("")}</g></svg>`), top: 0, left: 0 }])
    .png()
    .toBuffer();
  const square = await run(page, "image/png", "c_fill,g_auto,ar_1:1/f_png", "png");
  const { data, info } = await sharp(square.bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let inked = 0;
  for (let i = 3; i < data.length; i += 4) if (data[i] > 128) inked++;
  assert.ok(inked / (info.width * info.height) > 0.15, "the lines are in the crop");
});

test("Story / Reel of a 3000 px tall photo comes out 1080 × 1920, as Cloudinary sends it", async () => {
  // g_auto keeps 1687 × 3000 (rounded down), then the cap: 1687 × 0.64 = 1079.68, so 1080.
  const story = BUILTIN_DOWNLOAD_SIZES.find((size) => size.slug === "story-reel")!.transform!;
  const out = await run(await subjectPhoto(8000, 3000, 2400), "image/jpeg", story, "jpg");
  assert.deepEqual([out.width, out.height], [1080, 1920]);
});

test("PNG size: flat logos become exact palettes, q_auto many-colour PNGs quantise only when visually lossless", async () => {
  const { pixelError } = await import("./png-encoding");
  const decode = async (bytes: Buffer) => sharp(bytes).ensureAlpha().raw().toBuffer();
  // Flat two-colour logo on a clear background: an exact palette, every pixel the same.
  const flat = await sharp({ create: { width: 1200, height: 600, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: Buffer.from(`<svg width="1200" height="600" xmlns="http://www.w3.org/2000/svg"><rect x="100" y="100" width="500" height="400" fill="#751c1b"/><rect x="650" y="150" width="400" height="300" fill="#ff6800"/></svg>`), blend: "over" }])
    .png()
    .toBuffer();
  const reference = await decode(flat);
  const flatOut = await run(flat, "image/png", "c_limit,w_1200/f_png", "png");
  assert.equal(flatOut.meta.isPalette, true, "written as a palette PNG");
  assert.equal(pixelError(reference, await decode(flatOut.bytes)).max, 0, "lossless");
  const truecolour = await sharp(reference, { raw: { width: 1200, height: 600, channels: 4 } }).png({ compressionLevel: 8 }).toBuffer();
  assert.ok(flatOut.bytes.length < truecolour.length / 2, `palette ${flatOut.bytes.length} vs RGBA ${truecolour.length}`);

  // Anti-aliased logo (hundreds of edge colours): q_auto may quantise, but only within the limits.
  const smooth = await sharp(Buffer.from(`<svg width="1200" height="600" xmlns="http://www.w3.org/2000/svg"><circle cx="400" cy="300" r="220" fill="#751c1b"/><circle cx="800" cy="300" r="180" fill="#ff6800" fill-opacity="0.8"/></svg>`))
    .png()
    .toBuffer();
  const smoothRef = await decode(smooth);
  const lossy = await run(smooth, "image/png", "c_limit,w_1200,f_png,q_auto", "png");
  const lossless = await run(smooth, "image/png", "c_limit,w_1200/f_png", "png");
  const lossyError = pixelError(smoothRef, await decode(lossy.bytes));
  assert.ok(lossyError.mean <= 0.75 && lossyError.p995 <= 6, JSON.stringify(lossyError));
  assert.ok(lossy.bytes.length <= lossless.bytes.length);
  // Without a quality the PNG is never lossy.
  assert.equal(pixelError(smoothRef, await decode(lossless.bytes)).max, 0);
  // Alpha survives both.
  assert.equal(lossy.meta.hasAlpha, true);

  // fl_png32 stays full RGBA (Core and brand templates measure those pixels).
  const rgba32 = await run(flat, "image/png", "c_limit,w_600,f_png,fl_png32", "png");
  assert.equal(rgba32.meta.channels, 4);
  assert.notEqual(rgba32.meta.isPalette, true);
});

test("watermark: bold dark text in the corner, no box behind it on a white logo", async () => {
  const white = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#ffffff" } }).jpeg().toBuffer();
  const chain = `c_limit,w_1080,h_1350,f_jpg,q_auto/${readableMarkLayer("Autumn Lake", "corner", "se")}`;
  const out = await run(white, "image/jpeg", chain, "jpg");
  const { data, info } = await sharp(out.bytes).raw().toBuffer({ resolveWithObject: true });
  let minX = info.width;
  let maxX = 0;
  let minY = info.height;
  let maxY = 0;
  let grey = 0;
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const v = data[(y * info.width + x) * 3];
      if (v < 100) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      } else if (v < 235) grey++;
    }
  }
  // Cloudinary cuts a text layer to its ink, so the dark letters end 24 px from the right edge
  // and their baseline sits 24 px up from the bottom ("Autumn Lake" has no descenders).
  assert.ok(info.width - 1 - maxX >= 24 && info.width - 1 - maxX <= 26, `right margin ${info.width - 1 - maxX}`);
  assert.ok(Math.abs(maxY - (1350 - 1 - 24)) <= 2, `baseline ${maxY}`);
  // Arial Bold 36 px "Autumn Lake" is 228 px of advance (6334/1000 em) and its capitals about
  // 26 px tall (cap height 0.716 em).
  assert.ok(maxX - minX > 215 && maxX - minX < 232, `text width ${maxX - minX}`);
  assert.ok(maxY - minY > 22 && maxY - minY < 30, `cap height ${maxY - minY}`);
  // Only anti-aliased letter edges are mid-grey: no box, pill, or shadow around the text.
  assert.ok(grey < 1500, `${grey} grey pixels`);

  // On a dark photo the white copy follows the letters (Cloudinary's outlined layer), so it does
  // not fill its bounding box the way a rounded pill would.
  const dark = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: "#23405e" } }).jpeg().toBuffer();
  const onDark = await run(dark, "image/jpeg", chain, "jpg");
  const pixelsDark = await sharp(onDark.bytes).raw().toBuffer({ resolveWithObject: true });
  let light = 0;
  let boxArea = 0;
  // The outlined layer is Cloudinary's 287 × 52 box.
  for (let y = 1350 - 24 - 52; y < 1350 - 24; y++) {
    for (let x = 1080 - 24 - 287; x < 1080 - 24; x++) {
      boxArea++;
      if (pixelsDark.data[(y * 1080 + x) * 3] > 180) light++;
    }
  }
  assert.ok(light / boxArea > 0.2 && light / boxArea < 0.8, `white layer covers ${(light / boxArea).toFixed(2)} of its box`);
});

test("logo crop downloads: the six crop sizes of a PNG logo parse, run, and come out PNG at the planned size", async () => {
  // The padded chains Cloudinary once refused with a 400 for big logos, built with the same
  // download builder the routes use (the parity checker that held this list was retired).
  const { buildDownloadUrl } = await import("./download-presets");
  const slugs = ["social-4-5", "social-square", "story-reel", "x-post", "link-linkedin", "hd-16-9"];
  const big = await sharp({ create: { width: 8000, height: 4500, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: Buffer.from(`<svg width="8000" height="4500" xmlns="http://www.w3.org/2000/svg"><rect x="1000" y="1000" width="6000" height="2500" fill="#751c1b"/></svg>`), top: 0, left: 0 }])
    .png()
    .toBuffer();
  for (const slug of slugs) {
    const preset = BUILTIN_DOWNLOAD_SIZES.find((size) => size.slug === slug && size.active);
    assert.ok(preset && preset.format !== "original", slug);
    const url = buildDownloadUrl({
      publicId: "asset-library/x/logo",
      resourceType: "image",
      mime: "image/png",
      title: "Logo",
      filename: "Logo.png",
      cloudName: "demo",
      sourceExtension: "png",
      preset,
      width: 8000,
      height: 4500,
      transparent: true,
      attachment: true,
    });
    assert.ok(url, slug);
    assert.match(url, /fl_attachment:/, slug);
    const parts = parseDeliveryParts(url)!;
    const job = parseCloudinaryChain(parts.chain, { mime: "image/png", extension: parts.extension });
    assert.ok(job, `${slug}: the media route would run it`);
    const out = await runImageJob(big, "image/png", job);
    assert.equal(out.format, "png", slug);
    assert.deepEqual({ width: out.width, height: out.height }, plannedOutputSize(job.steps, { width: 8000, height: 4500 }), slug);
  }
});

test("tiled tree: laid out from the top-left like Cloudinary; x_ and y_ never move the tiles (no growth here)", async () => {
  const { renderTiledMark } = await import("./image-marks");
  const mark = { op: "logo-tile" as const, x: 0, y: 0, widthPercent: 10, opacity: 22, angle: -30 };
  const plain = (await renderTiledMark(1200, 800, mark)).png as Buffer;
  const shifted = (await renderTiledMark(1200, 800, { ...mark, x: 20, y: 30 })).png as Buffer;
  assert.equal(Buffer.compare(plain, shifted), 0);
  // The first tile starts at the top-left corner: ink near (0, 0), as Cloudinary draws it.
  const { data, info } = await sharp(plain).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let inkNearCorner = 0;
  for (let y = 0; y < 120; y++) for (let x = 0; x < 120; x++) if (data[(y * info.width + x) * 4 + 3] > 0) inkNearCorner++;
  assert.ok(inkNearCorner > 0);
});

test("tiled tree: each tile is Cloudinary's square overlay (the tree inset), turned", async () => {
  const { renderTiledMark, TREE_OVERLAY } = await import("./image-marks");
  const { rotatedBox } = await import("./image-text-layout");
  // Cloudinary's overlay is a 4500 × 4500 square; the tree's ink box has the local file's shape.
  const local = await sharp(path.join(process.cwd(), "public/brand/watermark-tree.png")).metadata();
  assert.ok(Math.abs(TREE_OVERLAY.ink.width / TREE_OVERLAY.ink.height - (local.width as number) / (local.height as number)) < 0.001);
  // w_0.10 of 1200 px: a 120 px square, turned 30° into 164 × 164, repeated edge to edge (the
  // tight tree box would repeat every 168 × 171 and drift off Cloudinary's grid).
  const step = rotatedBox({ width: 120, height: 120 }, -30);
  assert.deepEqual(step, { width: 164, height: 164 });
  const png = (await renderTiledMark(1200, 800, { op: "logo-tile", x: 0, y: 0, widthPercent: 10, opacity: 100, angle: -30 })).png as Buffer;
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const alpha = (x: number, y: number) => data[(y * info.width + x) * 4 + 3];
  let same = 0;
  let total = 0;
  for (let y = 20; y < 600; y += 7) {
    for (let x = 0; x < 700; x += 3) {
      total++;
      if (alpha(x, y) === alpha(x + step.width, y) && alpha(x, y) === alpha(x, y + step.height)) same++;
    }
  }
  assert.ok(same / total > 0.99, `the pattern repeats every ${step.width} px (${same} of ${total})`);
});

test("a PDF page is drawn once for several jobs on the same bytes", async () => {
  const { renderPdfPage } = await import("./pdf-preview");
  const doc = pdf();
  const first = renderPdfPage(doc, 1);
  assert.equal(renderPdfPage(doc, 1), first, "same bytes and page: one render");
  assert.notEqual(renderPdfPage(doc, 2), first);
  assert.notEqual(renderPdfPage(Buffer.from(doc), 1), first, "other bytes render on their own");
  const page = await first;
  assert.deepEqual([page.width, page.height], [1275, 1650]);
});
