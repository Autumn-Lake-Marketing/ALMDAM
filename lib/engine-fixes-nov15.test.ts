/**
 * Image engine fixes of Nov 15, 2026 (parity run ed650a52): PDF previews on Cloudinary (A), the
 * protected tiled mark on Cloudinary's grid (B), and the 16000 × 9000 Core logo PNGs (C). The
 * parity checker's own tests (D, E) went with the checker (Nov 22, 2026).
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import sharp from "sharp";
import { WATERMARK_TEXT_SHADES } from "./cloudinary";
import { runImageJob, STREAM_MIN_PIXELS } from "./image-engine";
import { treeTileWidth } from "./image-marks";
import { ENGINE_VERSION, parseCloudinaryChain } from "./image-ops";
import { measuredPlainBox, rotatedBox } from "./image-text-layout";
import { warmUrlsFor } from "./media-warm-rules";

const source = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

test("A: warm-up and analytics thumbnails of PDFs ask Cloudinary for a picture", () => {
  const urls = warmUrlsFor({ cloudinaryUrl: "https://res.cloudinary.com/demo/image/upload/v1/a/flyer.pdf", mime: "application/pdf", filename: "flyer.pdf" });
  assert.deepEqual(
    urls.map((url) => url.split("/upload/")[1].split("/v1/")[0]),
    ["t_almdam_grid/f_auto", "t_almdam_detail/f_auto"],
  );
  // Analytics builds its thumbnails with derivativeUrl and the file name, so it gets the same fix.
  assert.match(source("lib/analytics.ts"), /derivativeUrl\(row\.cloudinary_url, row\.mime_type, CLOUDINARY_GRID, row\.filename\)/);
  const photos = warmUrlsFor({ cloudinaryUrl: "https://res.cloudinary.com/demo/image/upload/v1/a/p.jpg", mime: "image/jpeg", filename: "p.jpg" });
  assert.deepEqual(photos.map((url) => url.split("/upload/")[1].split("/v1/")[0]), ["t_almdam_grid", "t_almdam_detail"]);
});

test("B: the mark's text layers use Cloudinary's measured boxes, so tiles step as Cloudinary's do", () => {
  // Measured on Cloudinary's delivery (Nov 15, 2026): tile step flat and turned -30°.
  const expected: Record<number, { flat: [number, number]; turned: [number, number] }> = {
    64: { flat: [404, 47], turned: [373, 243] },
    46: { flat: [290, 35], turned: [269, 175] },
    34: { flat: [215, 25], turned: [199, 129] },
  };
  for (const shade of WATERMARK_TEXT_SHADES) {
    const box = measuredPlainBox("Autumn Lake", shade.size, true);
    assert.ok(box, `measured box for ${shade.size}`);
    assert.deepEqual([box.width, box.height], expected[shade.size].flat);
    const turned = rotatedBox(box, -30);
    assert.deepEqual([turned.width, turned.height], expected[shade.size].turned);
  }
});

test("B: the tree tile's width is cut to a whole pixel, as Cloudinary cuts fl_relative widths", () => {
  assert.equal(treeTileWidth(513, 14), 71);
  assert.equal(treeTileWidth(1137, 16), 181);
  assert.equal(treeTileWidth(1137, 14), 159);
  assert.equal(treeTileWidth(1200, 14), 168);
  assert.equal(treeTileWidth(1600, 12), 192);
  assert.equal(treeTileWidth(3, 12), 1);
});

test("B: a tiled 46 px layer repeats every 290 px across and 35 px down, as on Cloudinary", async () => {
  const white = await sharp({ create: { width: 900, height: 160, channels: 3, background: "#ffffff" } }).png().toBuffer();
  const job = parseCloudinaryChain("l_text:Arial_46_bold:Autumn%20Lake,co_rgb:000000,fl_tiled", { mime: "image/png", extension: "png" });
  assert.ok(job);
  const out = await runImageJob(white, "image/png", job);
  const { data, info } = await sharp(out.bytes).greyscale().raw().toBuffer({ resolveWithObject: true });
  const dark = (x: number, y: number) => data[y * info.width + x] < 100;
  const agreement = (dx: number, dy: number) => {
    let same = 0;
    let total = 0;
    for (let y = 0; y + dy < info.height; y++) {
      for (let x = 0; x + dx < info.width; x++) {
        if (dark(x, y) || dark(x + dx, y + dy)) {
          total++;
          if (dark(x, y) && dark(x + dx, y + dy)) same++;
        }
      }
    }
    return same / total;
  };
  assert.equal(agreement(290, 0), 1);
  assert.equal(agreement(0, 35), 1);
  assert.ok(agreement(289, 0) < 0.9 && agreement(0, 34) < 0.9);
});

test("C: c_fit and c_scale shrink while decoding; full-size jobs on huge originals stream with the same pixels", async () => {
  assert.ok(ENGINE_VERSION >= 8);
  assert.match(source("lib/image-engine.ts"), /first\.op === "limit" \|\| first\.op === "fill" \|\| first\.op === "fit" \|\| first\.op === "scale"/);
  // Just over the streaming threshold: a flat picture with an orange square (compresses to little).
  const width = 7000;
  const height = Math.ceil((STREAM_MIN_PIXELS + 1) / width);
  const square = await sharp({ create: { width: 500, height: 500, channels: 4, background: { r: 243, g: 99, b: 41, alpha: 1 } } }).png().toBuffer();
  const big = await sharp({ create: { width, height, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: square, left: 3000, top: 2000 }])
    .png({ compressionLevel: 1 })
    .toBuffer();
  const png8 = parseCloudinaryChain("fl_png8,f_png", { mime: "image/png", extension: "png" });
  assert.ok(png8);
  const out = await runImageJob(big, "image/png", png8);
  assert.deepEqual([out.width, out.height, out.format], [width, height, "png"]);
  const meta = await sharp(out.bytes, { limitInputPixels: false }).metadata();
  assert.equal(meta.isPalette, true, "an 8-bit palette, as fl_png8 asks");
  const pixel = async (left: number, top: number) =>
    [...(await sharp(out.bytes, { limitInputPixels: false }).ensureAlpha().extract({ left, top, width: 1, height: 1 }).raw().toBuffer())];
  assert.deepEqual(await pixel(3200, 2200), [243, 99, 41, 255]);
  assert.equal((await pixel(10, 10))[3], 0, "clear areas stay clear");
  const fit = parseCloudinaryChain("c_fit,w_400,h_300,f_auto,q_auto:good", { mime: "image/png", extension: "png" });
  assert.ok(fit);
  const thumb = await runImageJob(big, "image/png", fit);
  // 7000 × 5715 fits 400 × 300 at its height.
  assert.deepEqual([thumb.width, thumb.height], [Math.round((300 * width) / height), 300]);
});
