/**
 * Image engine fixes, round 2 (Nov 16, 2026; v7 recheck of the v6 failures): full-size 8-bit
 * copies of the 16000 × 9000 Branding PNGs written row by row and kept in R2 (A), tiled marks
 * that grow a small picture and PDF pages at their rounded size (B), SVGs at their whole-pixel
 * size and cut as vectors (C, D), and `c_pad` laying the whole picture on its colour (E). The
 * parity checker's own rules (transparency, ink fit, Cloudinary side) went with the checker
 * (Nov 22, 2026).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { corePaletteJob, corePaletteKey, prebuildCorePalette } from "./core-palette-prebuild";
import { PALETTE_FULL_MAX_PIXELS, runImageJob, STREAM_MIN_PIXELS } from "./image-engine";
import { svgNominalSize } from "./svg-tint";
import { plannedOutputSize } from "./image-geometry";
import { renderTiledMark } from "./image-marks";
import { CLOUDINARY_GRID, derivativeUrl } from "./cloudinary";
import { guestPreviewUrl } from "./guest-preview";
import { derivedObjectKey, ENGINE_MAX_PIXELS, ENGINE_VERSION, parseCloudinaryChain, parseDeliveryParts, sourceHash } from "./image-ops";
import { measuredPlainBox, rotatedBox, tileGrowth } from "./image-text-layout";
import { CORE_PALETTE_TRANSFORM, WARM_PALETTE_MIN_PIXELS, warmUrlsFor } from "./media-warm-rules";
import { pdfPagePixels, renderPdfPage } from "./pdf-preview";
import {
  colourCounts,
  forEachPngRow,
  PALETTE_STREAM_MAX_COLOURS,
  readPalette,
  readPngHeader,
  rowStreamable,
  TooManyColours,
  weightedSample,
  writePalettePng,
} from "./png-stream";

const source = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

function job(chain: string, mime = "image/png", extension = "png") {
  const parsed = parseCloudinaryChain(chain, { mime, extension });
  assert.ok(parsed, `parses: ${chain}`);
  return parsed;
}

/** A see-through RGBA picture with smooth alpha edges and many colours. */
async function gradientPng(width: number, height: number, options: { rgb?: boolean } = {}): Promise<Buffer> {
  const data = Buffer.alloc(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      data[i] = (x * 7) & 255;
      data[i + 1] = (y * 5) & 255;
      data[i + 2] = (x + y) & 255;
      const dx = x - width / 2;
      const dy = y - height / 2;
      data[i + 3] = Math.max(0, Math.min(255, Math.round(255 - Math.sqrt(dx * dx + dy * dy) * 3 + 120)));
    }
  }
  const image = sharp(data, { raw: { width, height, channels: 4 } });
  return (options.rgb ? image.removeAlpha() : image).png({ adaptiveFiltering: true, compressionLevel: 6 }).toBuffer();
}

test("ENGINE_VERSION is at least 8, so v7 derivatives are made again", () => {
  assert.ok(ENGINE_VERSION >= 8);
});

// ---------------------------------------------------------------------------
// A. Full-size 8-bit copies of huge PNGs
// ---------------------------------------------------------------------------

test("A: rows read here are exactly libvips' pixels, for every PNG filter, RGBA and RGB", async () => {
  for (const rgb of [false, true]) {
    const png = await gradientPng(97, 61, { rgb });
    const header = readPngHeader(png);
    assert.ok(header && rowStreamable(header));
    const expected = await sharp(png).ensureAlpha().raw().toBuffer();
    const rows: Buffer[] = [];
    await forEachPngRow(header, (row) => {
      rows.push(Buffer.from(row));
    });
    assert.equal(rows.length, 61);
    assert.equal(Buffer.compare(Buffer.concat(rows), expected), 0, rgb ? "RGB" : "RGBA");
  }
});

test("A: PNGs that need a colour conversion, interlacing, or 16 bits are not read row by row", async () => {
  const interlaced = readPngHeader(await sharp(await gradientPng(20, 20)).png({ progressive: true }).toBuffer());
  assert.equal(interlaced && rowStreamable(interlaced), false);
  const deep = readPngHeader(await sharp(await gradientPng(20, 20)).toColourspace("rgb16").png().toBuffer());
  assert.equal(deep && rowStreamable(deep), false);
  const tagged = readPngHeader(await sharp(await gradientPng(20, 20)).withIccProfile("p3").png().toBuffer());
  assert.equal(tagged && rowStreamable(tagged), false);
  assert.equal(readPngHeader(Buffer.from("not a png")), null);
});

test("A: more than 256 colours: libimagequant's palette from a weighted sample, mapped row by row", async () => {
  const png = await gradientPng(160, 120);
  const header = readPngHeader(png);
  assert.ok(header);
  const counts = await colourCounts(header);
  assert.ok(counts.size > 256);
  const sample = weightedSample(counts, 50_000);
  assert.ok(sample.width * sample.height >= counts.size);
  const quantised = await sharp(sample.data, { raw: { width: sample.width, height: sample.height, channels: 4 } }).png({ palette: true, colours: 256 }).toBuffer();
  const palette = readPalette(quantised);
  assert.ok(palette && palette.size <= 256);
  const out = await writePalettePng(header, palette);
  const meta = await sharp(out).metadata();
  assert.equal(meta.width, 160);
  assert.equal(meta.height, 120);
  assert.ok(readPalette(out), "an 8-bit palette PNG");
  // About as close to the original as libvips' own 8-bit copy of the whole picture (this
  // fixture is close to noise, the worst case for any 256-colour palette).
  const error = async (bytes: Buffer) => {
    const a = await sharp(png).ensureAlpha().raw().toBuffer();
    const b = await sharp(bytes).ensureAlpha().raw().toBuffer();
    let total = 0;
    for (let i = 0; i < a.length; i++) total += Math.abs(a[i] - b[i]);
    return total / a.length;
  };
  const libvips = await sharp(png).png({ palette: true, colours: 256, dither: 0 }).toBuffer();
  const [ours, theirs] = await Promise.all([error(out), error(libvips)]);
  assert.ok(ours <= theirs * 1.5 + 0.5, `mean error ${ours.toFixed(2)} against libvips' ${theirs.toFixed(2)} of 255`);
});

test("A: a huge PNG's full-size fl_png8 copy is written row by row: same pixels, a palette PNG, little memory", async () => {
  // Over STREAM_MIN_PIXELS with a few colours, like the 16000 × 9000 Branding logos.
  const width = 8000;
  const height = Math.ceil((STREAM_MIN_PIXELS + 1) / width);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" shape-rendering="crispEdges"><rect x="1000" y="1000" width="5000" height="3000" fill="#751c1b"/><circle cx="6500" cy="2500" r="900" fill="#ff6800" fill-opacity="0.5"/></svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const header = readPngHeader(png);
  assert.ok(header && (await colourCounts(header)).size <= 256);
  const before = process.memoryUsage().rss;
  const out = await runImageJob(png, "image/png", job(CORE_PALETTE_TRANSFORM));
  const grew = process.memoryUsage().rss - before;
  assert.equal(out.width, width);
  assert.equal(out.height, height);
  assert.equal(out.format, "png");
  assert.ok(readPalette(out.bytes), "an 8-bit palette PNG");
  // ≤ 256 colours: the palette is exact, every pixel the same as the original's.
  const [a, b] = await Promise.all([
    sharp(png, { limitInputPixels: false }).resize(800).ensureAlpha().raw().toBuffer(),
    sharp(out.bytes, { limitInputPixels: false }).resize(800).ensureAlpha().raw().toBuffer(),
  ]);
  assert.equal(Buffer.compare(a, b), 0);
  // The picture is 160 MB as RGBA; this path never holds it.
  assert.ok(grew < 160_000_000, `rss grew ${Math.round(grew / 1e6)} MB`);
});

test("A: a huge PNG with more than 256 colours: a quantised palette that looks the same, clear pixels kept clear", async () => {
  const width = 8000;
  const height = Math.ceil((STREAM_MIN_PIXELS + 1) / width);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect x="1000" y="1000" width="5000" height="3000" fill="#751c1b"/><circle cx="6500" cy="2500" r="900" fill="#ff6800" fill-opacity="0.5"/></svg>`;
  const png = await sharp(Buffer.from(svg)).png().toBuffer();
  const header = readPngHeader(png);
  assert.ok(header && (await colourCounts(header)).size > 256);
  const out = await runImageJob(png, "image/png", job(CORE_PALETTE_TRANSFORM));
  assert.ok(readPalette(out.bytes));
  const [a, b] = await Promise.all([
    sharp(png, { limitInputPixels: false }).resize(800).ensureAlpha().raw().toBuffer(),
    sharp(out.bytes, { limitInputPixels: false }).resize(800).ensureAlpha().raw().toBuffer(),
  ]);
  let total = 0;
  for (let i = 0; i < a.length; i++) total += Math.abs(a[i] - b[i]);
  assert.ok(total / a.length < 0.5, `mean error ${(total / a.length).toFixed(3)} of 255`);
  const corner = await sharp(out.bytes, { limitInputPixels: false }).extract({ left: 0, top: 0, width: 1, height: 1 }).ensureAlpha().raw().toBuffer();
  assert.deepEqual([...corner], [0, 0, 0, 0]);
});

test("A: a full-size 8-bit copy that cannot be read row by row and is too big fails with a plain error", async () => {
  assert.equal(PALETTE_FULL_MAX_PIXELS, 100_000_000);
  // An interlaced PNG over the limit (header only matters: the limit is checked before decoding).
  const width = 11_000;
  const height = 10_000;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="10" height="10"/></svg>`;
  const png = await sharp(Buffer.from(svg), { limitInputPixels: false }).png({ progressive: true, compressionLevel: 1 }).toBuffer();
  await assert.rejects(runImageJob(png, "image/png", job(CORE_PALETTE_TRANSFORM)), /too big for a full-size 8-bit copy/);
});

test("A: the prebuild stores the copy at the media route's own key, once; dry run, small, and non-PNG files are left alone", async () => {
  const width = 8000;
  const height = Math.ceil((WARM_PALETTE_MIN_PIXELS + 1) / width);
  const big = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect x="10" y="10" width="4000" height="2000"/></svg>`)).png().toBuffer();
  const small = await gradientPng(40, 30);
  const originals = new Map<string, Buffer>([
    ["originals/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", big],
    ["originals/cccccccc-cccc-4ccc-8ccc-cccccccccccc/dddddddd-dddd-4ddd-8ddd-dddddddddddd", small],
  ]);
  const store = new Map<string, Buffer>();
  const ports = {
    exists: async (key: string) => store.has(key),
    readOriginal: async (key: string) => originals.get(key) as Buffer,
    render: (bytes: Buffer, mime: string, j: ReturnType<typeof corePaletteJob>) => runImageJob(bytes, mime, j),
    put: async (key: string, bytes: Buffer) => {
      store.set(key, bytes);
    },
  };
  const [bigKey, smallKey] = [...originals.keys()];
  const targets = [
    { label: "big", r2Key: bigKey, mime: "image/png" },
    { label: "small", r2Key: smallKey, mime: "image/png" },
    { label: "pdf", r2Key: smallKey, mime: "application/pdf" },
  ];
  const dry = await prebuildCorePalette(targets, ports, { apply: false });
  assert.deepEqual(dry.map((r) => r.outcome), ["would_make", "skipped_small", "skipped_not_png"]);
  assert.equal(store.size, 0);
  const first = await prebuildCorePalette(targets, ports, { apply: true });
  assert.deepEqual(first.map((r) => r.outcome), ["made", "skipped_small", "skipped_not_png"]);
  // The key the media route and Branding look up: the original's key and the parsed chain.
  const routeKey = derivedObjectKey(sourceHash(bigKey), job("fl_png8,f_png"));
  assert.equal(corePaletteKey(bigKey), routeKey);
  assert.deepEqual([...store.keys()], [routeKey]);
  assert.match(routeKey, /^derived\/[0-9a-f]{40}\/[0-9a-f]{64}\.png$/);
  const second = await prebuildCorePalette(targets, ports, { apply: true });
  assert.equal(second[0].outcome, "exists");
  assert.equal(store.size, 1);
});

test("A: uploads of big PNGs also make the full-size 8-bit copy; Branding asks for the same chain", () => {
  const url = "https://res.cloudinary.com/demo/image/upload/v1/asset-library/x/logo.png";
  const chains = (input: Parameters<typeof warmUrlsFor>[0]) => warmUrlsFor(input).map((u) => u.split("/upload/")[1].split("/v1/")[0]);
  assert.deepEqual(chains({ cloudinaryUrl: url, mime: "image/png", width: 16000, height: 9000, brandingKit: true }), ["t_almdam_grid", "t_almdam_detail", "fl_png8,f_png"]);
  assert.deepEqual(chains({ cloudinaryUrl: url, mime: "image/png", width: 4000, height: 3000, brandingKit: true }), ["t_almdam_grid", "t_almdam_detail"]);
  assert.deepEqual(chains({ cloudinaryUrl: url, mime: "image/png" }), ["t_almdam_grid", "t_almdam_detail"]);
  assert.deepEqual(chains({ cloudinaryUrl: url.replace(".png", ".jpg"), mime: "image/jpeg", width: 16000, height: 9000 }), ["t_almdam_grid", "t_almdam_detail"]);
  assert.match(source("lib/core-generate.ts"), /cloudinaryTransform\(master\.cloudinary_url, CORE_PALETTE_TRANSFORM\)/);
  assert.equal(WARM_PALETTE_MIN_PIXELS, STREAM_MIN_PIXELS);
});

// ---------------------------------------------------------------------------
// B, C. Tiled marks bigger than the picture, PDF page size, SVG size
// ---------------------------------------------------------------------------

test("B: tile growth as measured on Cloudinary: grown to the tile, centred, halves rounded down", () => {
  // 64 px "Autumn Lake" turned -30° on a 92 × 87 picture (orioles head - Copy.pdf at 150 dpi).
  assert.deepEqual(tileGrowth({ width: 92, height: 87 }, { width: 373, height: 243 }), { left: 140, top: 78, right: 141, bottom: 78 });
  assert.deepEqual(tileGrowth({ width: 300, height: 40 }, { width: 404, height: 47 }), { left: 52, top: 3, right: 52, bottom: 4 });
  // The tree at 16 % of 1200 turned -30° (262 tall; Nov 17: centres as whole pixels).
  const tile = { width: 262, height: 262 };
  assert.deepEqual(tileGrowth({ width: 1200, height: 191 }, tile), { left: 0, top: 36, right: 0, bottom: 35 });
  assert.deepEqual(tileGrowth({ width: 1200, height: 189 }, tile), { left: 0, top: 37, right: 0, bottom: 36 });
  assert.deepEqual(tileGrowth({ width: 1200, height: 192 }, tile), { left: 0, top: 35, right: 0, bottom: 35 });
  assert.deepEqual(tileGrowth({ width: 1200, height: 800 }, tile), { left: 0, top: 0, right: 0, bottom: 0 });
});

test("B: a tiled text layer bigger than the picture grows it, picture centred, tile from the corner", async () => {
  const base = await sharp({ create: { width: 92, height: 87, channels: 4, background: "#ff0000" } }).png().toBuffer();
  const out = await runImageJob(base, "image/png", job("l_text:Arial_64_bold:Autumn%20Lake,co_rgb:000000,a_-30,fl_tiled/f_png"));
  const box = rotatedBox(measuredPlainBox("Autumn Lake", 64, true) ?? { width: 0, height: 0 }, -30);
  assert.deepEqual({ width: out.width, height: out.height }, { width: 373, height: 243 });
  assert.deepEqual(box, { width: 373, height: 243 });
  const { data, info } = await sharp(out.bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
  // The red picture sits at 140, 78 (Cloudinary's place), the grown area is clear.
  assert.deepEqual(at(140 + 2, 78 + 2).slice(0, 1), [255]);
  assert.equal(at(139, 78 + 40)[3] === 0 || at(139, 78 + 40)[0] < 100, true);
  assert.equal(at(0, 242)[3], 0);
});

test("B, C: the protected mark on a small PDF page and on a wide, short logo comes out at Cloudinary's size", async () => {
  // AL_Tagline_Orange.svg after c_limit,w_1200: 1200 × 190. The tree at 16 % grows it to 262.
  const wide = await sharp({ create: { width: 1200, height: 190, channels: 4, background: "#f36329" } }).png().toBuffer();
  const tree = await renderTiledMark(1200, 190, { op: "logo-tile", x: 0, y: 0, widthPercent: 16, opacity: 60, angle: -30, color: "9ca3af" });
  assert.deepEqual(tree.grow, { left: 0, top: 36, right: 0, bottom: 36 });
  const marked = await runImageJob(
    wide,
    "image/png",
    job(
      "l_asset-library:corporate:a22b1bb3-6429-433f-918b-201ca6d46f21,e_colorize:100,co_rgb:9ca3af,fl_relative,w_0.16,o_60,a_-30,x_34,y_9,fl_tiled/l_text:Arial_64_bold:Autumn%20Lake,co_rgb:111111,o_45,a_-30,fl_tiled/f_png",
    ),
  );
  assert.deepEqual({ width: marked.width, height: marked.height }, { width: 1200, height: 262 });
  // A later layer's relative width uses the grown picture (Cloudinary: ⌊373 × 0.1⌋ = 37 px trees).
  const small = await sharp({ create: { width: 92, height: 87, channels: 4, background: "#ffffff" } }).png().toBuffer();
  const both = await runImageJob(
    small,
    "image/png",
    job("l_text:Arial_64_bold:Autumn%20Lake,co_rgb:111111,o_45,a_-30,fl_tiled/l_asset-library:corporate:a22b1bb3-6429-433f-918b-201ca6d46f21,fl_relative,w_0.1,a_-30,fl_tiled/f_png"),
  );
  assert.deepEqual({ width: both.width, height: both.height }, { width: 373, height: 243 });
});

/** One page of `width` × `height` points, filled solid. */
function pagePdf(width: number, height: number): Buffer {
  const body = `0.95 0.39 0.16 rg 0 0 ${width} ${height} re f`;
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0.0 0.0 ${width} ${height}] /CropBox [0.0 0.0 ${width} ${height}] /TrimBox [0.0 0.0 ${width} ${height}] /Rotate 0 /Contents 4 0 R /Resources << >> >>`,
    `<< /Length ${body.length} >>\nstream\n${body}\nendstream`,
  ];
  let out = "%PDF-1.4\n";
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(out));
    out += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, "latin1");
}

test("B: a PDF page with a fractional size is drawn at the rounded pixel size, whole, not squeezed", async () => {
  // orioles head - Copy.pdf: MediaBox = CropBox = TrimBox = [0 0 44.2178 41.8051], no rotation.
  assert.deepEqual(pdfPagePixels(44.2178, 41.8051, 150 / 72), { width: 92, height: 87 });
  // US Letter is unchanged.
  assert.deepEqual(pdfPagePixels(612, 792, 150 / 72), { width: 1275, height: 1650 });
  const page = await renderPdfPage(pagePdf(44.2178, 41.8051), 1);
  assert.deepEqual({ width: page.width, height: page.height }, { width: 92, height: 87 });
  // The page is filled edge to edge: the last row and column are ink (the old render floored the
  // page to 44 × 41 pt and squeezed it into 91 × 85).
  const alpha = (x: number, y: number) => page.data[(y * page.width + x) * 4 + 3];
  assert.equal(alpha(91, 86), 255);
  assert.equal(alpha(0, 0), 255);
  const detail = await runImageJob(pagePdf(44.2178, 41.8051), "application/pdf", job("c_limit,w_1600,f_auto,q_auto:good", "application/pdf", "pdf"));
  assert.deepEqual({ width: detail.width, height: detail.height }, { width: 92, height: 87 });
});

test("C: an SVG's own size is its width and height, else its viewBox, cut to whole pixels (engine and Branding studio alike)", async () => {
  assert.deepEqual(svgNominalSize('<svg id="Layer_2" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1551.98 245.86">'), { width: 1551, height: 245 });
  assert.deepEqual(svgNominalSize('<svg xmlns="http://www.w3.org/2000/svg" width="120.7px" height="80.2" viewBox="0 0 10 10">'), { width: 120, height: 80 });
  assert.equal(svgNominalSize('<svg xmlns="http://www.w3.org/2000/svg" width="12cm" height="8cm">'), null);
  assert.deepEqual(svgNominalSize('<svg xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" viewBox="0 0 10.6 10.6">'), { width: 10, height: 10 });
  assert.equal(svgNominalSize("<html></html>"), null);
  assert.match(source("lib/image-engine.ts"), /const own = svgNominalSize\(/);
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1551.98 245.86"><rect x="10" y="10" width="1500" height="200" fill="#f36329"/></svg>');
  const detail = await runImageJob(svg, "image/svg+xml", job("c_limit,w_1600,f_auto,q_auto:good", "image/svg+xml", "svg"));
  assert.deepEqual({ width: detail.width, height: detail.height }, { width: 1551, height: 245 });
  const capped = await runImageJob(svg, "image/svg+xml", job("c_limit,w_1200,q_auto:low,f_png", "image/svg+xml", "svg"));
  assert.deepEqual({ width: capped.width, height: capped.height }, { width: 1200, height: 190 });
  // Every first step works on the cut picture, crops included (the grid tile, its large copy, the
  // guest mark on the grid tile, a pad, a trim).
  for (const [chain, size] of [
    ["c_fill,w_400,h_300,f_auto,q_auto:good", { width: 400, height: 300 }],
    ["c_fill,w_800,h_600,f_auto,q_auto:good", { width: 800, height: 600 }],
    ["c_fill,g_auto,ar_9:16/c_limit,w_1080,h_1920,f_jpg,q_auto", { width: 138, height: 245 }],
    ["c_pad,b_white,ar_1:1/f_png", { width: 1551, height: 1551 }],
    ["e_trim/f_png", { width: 1500, height: 200 }],
  ] as const) {
    const out = await runImageJob(svg, "image/svg+xml", job(chain, "image/svg+xml", "svg"));
    assert.deepEqual({ width: out.width, height: out.height }, size, chain);
  }
  // The guest mark on the grid tile (the chain the Library builds), grown by its text layer.
  const guestUrl = derivativeUrl(guestPreviewUrl("https://res.cloudinary.com/demo/image/upload/v1/x/tagline.svg", "image/svg+xml"), "image/jpeg", CLOUDINARY_GRID);
  const parts = parseDeliveryParts(guestUrl);
  assert.ok(parts);
  const guest = await runImageJob(svg, "image/svg+xml", job(parts.chain, "image/svg+xml", parts.extension ?? "svg"));
  assert.deepEqual({ width: guest.width, height: guest.height }, { width: 1102, height: 300 });
});

test("D: an SVG is cut as a vector (9:16 of 1920 × 1080 keeps 608), a raster by Cloudinary's area rule (607)", async () => {
  const chain = "c_fill,g_auto,ar_9:16/c_limit,w_1080,h_1920,f_jpg,q_auto";
  const steps = job(chain, "image/jpeg", "jpg").steps;
  assert.deepEqual(plannedOutputSize(steps, { width: 1920, height: 1080 }), { width: 607, height: 1080 });
  assert.deepEqual(plannedOutputSize(steps, { width: 1920, height: 1080 }, 1, { vector: true }), { width: 608, height: 1080 });
  // A step that draws makes it a raster again.
  const drawn = job("e_trim/c_fill,g_auto,ar_9:16", "image/svg+xml", "svg").steps;
  assert.deepEqual(plannedOutputSize(drawn, { width: 1920, height: 1080 }, 1, { vector: true }), { width: 607, height: 1080 });
  const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1920 1080"><rect x="900" y="100" width="120" height="800" fill="#751c1b"/></svg>');
  const out = await runImageJob(svg, "image/svg+xml", job(chain, "image/svg+xml", "svg"));
  assert.deepEqual({ width: out.width, height: out.height }, { width: 608, height: 1080 });
});

test("E (engine): c_pad lays the whole picture on its colour, as Cloudinary does, also with no margin to add", async () => {
  const logo = await gradientPng(200, 100);
  for (const chain of ["c_limit,w_1080,h_1080,f_png,q_auto/c_pad,b_white,ar_1:1/cs_srgb", "c_pad,b_white,ar_2:1/f_png", "c_pad,b_rgb:751c1b,w_300,h_300/f_png"]) {
    const out = await runImageJob(logo, "image/png", job(chain));
    const { data } = await sharp(out.bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    let clear = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] < 255) clear++;
    assert.equal(clear, 0, chain);
  }
  // Corner of a padded logo whose own corner is clear: the pad colour, solid.
  const out = await runImageJob(logo, "image/png", job("c_pad,b_rgb:751c1b,ar_1:1/f_png"));
  const { data } = await sharp(out.bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([...data.subarray(0, 4)], [0x75, 0x1c, 0x1b, 255]);
});

// ---------------------------------------------------------------------------
// D, E, F. The checker
// ---------------------------------------------------------------------------

test("A (review): a photo-like PNG with too many colours is not mapped row by row; libvips makes it as before", async () => {
  // Noise: more than PALETTE_STREAM_MAX_COLOURS colours within the first rows.
  const width = 8000;
  const height = Math.ceil((STREAM_MIN_PIXELS + 1) / width);
  const noise = Buffer.alloc(width * 64 * 4);
  let seed = 2463534242;
  for (let i = 0; i < noise.length; i++) {
    seed ^= seed << 13;
    seed ^= seed >>> 17;
    seed ^= seed << 5;
    noise[i] = seed & 255;
  }
  const band = await sharp(noise, { raw: { width, height: 64, channels: 4 } }).png({ compressionLevel: 1 }).toBuffer();
  const png = await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: band, left: 0, top: 0 }])
    .png({ compressionLevel: 1 })
    .toBuffer();
  const header = readPngHeader(png);
  assert.ok(header && rowStreamable(header));
  await assert.rejects(colourCounts(header), TooManyColours);
  assert.equal(PALETTE_STREAM_MAX_COLOURS, 65_536);
  const out = await runImageJob(png, "image/png", job(CORE_PALETTE_TRANSFORM));
  assert.deepEqual({ width: out.width, height: out.height }, { width, height });
  assert.ok(readPalette(out.bytes), "still an 8-bit palette PNG (libvips)");
});

test("A (review): EXIF orientation, APNG, and headers over the engine's pixel limit never take the row-by-row path", async () => {
  const plain = await gradientPng(40, 30);
  const tagged = await sharp(plain).withMetadata({ orientation: 6 }).png().toBuffer();
  const header = readPngHeader(tagged);
  assert.ok(header && header.chunks.includes("eXIf"));
  assert.equal(rowStreamable(header), false);
  assert.equal(rowStreamable({ ...(readPngHeader(plain) as NonNullable<ReturnType<typeof readPngHeader>>), chunks: ["IHDR", "acTL", "IDAT", "IEND"] }), false);
  // A tiny file whose header claims more than ENGINE_MAX_PIXELS is refused before any row is read.
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(20_000, 0);
  ihdr.writeUInt32BE(20_000, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const chunk = (type: string, data: Buffer) => {
    const head = Buffer.alloc(8);
    head.writeUInt32BE(data.length, 0);
    head.write(type, 4, "latin1");
    return Buffer.concat([head, data, Buffer.alloc(4)]);
  };
  const huge = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", Buffer.from([0x78, 0x9c, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01])), chunk("IEND", Buffer.alloc(0))]);
  assert.ok(20_000 * 20_000 > ENGINE_MAX_PIXELS);
  await assert.rejects(runImageJob(huge, "image/png", job(CORE_PALETTE_TRANSFORM)), (error: Error) => error.name === "EngineError");
});

test("B (review): a tile that would grow the picture past the engine's limit is refused before anything is drawn", async () => {
  const mark = await renderTiledMark(32_767, 1, { op: "logo-tile", x: 0, y: 0, widthPercent: 16, opacity: 60, angle: -30 }, ENGINE_MAX_PIXELS);
  assert.equal(mark.png, null);
  assert.ok(mark.grow.top + mark.grow.bottom > 6000);
});

test("A (review): the upload warm-up makes the 8-bit copy only for Branding kit files", () => {
  const url = "https://res.cloudinary.com/demo/image/upload/v1/asset-library/x/logo.png";
  const chains = (brandingKit: boolean) =>
    warmUrlsFor({ cloudinaryUrl: url, mime: "image/png", width: 16000, height: 9000, brandingKit }).map((u) => u.split("/upload/")[1].split("/v1/")[0]);
  assert.deepEqual(chains(false), ["t_almdam_grid", "t_almdam_detail"]);
  assert.deepEqual(chains(true), ["t_almdam_grid", "t_almdam_detail", "fl_png8,f_png"]);
  assert.match(source("lib/media-warm.ts"), /core_kit_variants k where k\.asset_id = a\.id\) as in_kit/);
});

test("A (review 2): very wide PNGs are not read row by row; the prebuild names files it cannot make", async () => {
  const header = readPngHeader(await gradientPng(40, 30));
  assert.ok(header);
  assert.equal(rowStreamable({ ...header, width: 70_000 }), false);
  const store = new Map<string, Buffer>();
  const results = await prebuildCorePalette(
    [{ label: "not a png", r2Key: "originals/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", mime: "image/png" }],
    {
      exists: async () => false,
      readOriginal: async () => Buffer.from("%PDF-1.4 not a png"),
      render: () => Promise.reject(new Error("not called")),
      put: async (key, bytes) => void store.set(key, bytes),
    },
    { apply: true },
  );
  assert.deepEqual(results, [{ label: "not a png", outcome: "failed", reason: "not_a_png" }]);
  assert.equal(store.size, 0);
  assert.match(source("scripts/prebuild-core-palette.ts"), /core_kit_variants k where k\.asset_id = a\.id/);
});
