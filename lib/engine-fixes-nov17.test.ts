/**
 * Image engine fixes, round 3 (Nov 17, 2026; v8 recheck run 6f42a70d): a tiled layer's first tile
 * is placed as Cloudinary places it (whole-pixel centres, moved by the layer's `x_` / `y_`) and the
 * picture grows wherever that tile reaches past it (AL_Tagline_Orange.svg: tiled share mark 262 px
 * tall, restricted mark with the picture 27 px down).
 */
import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { runImageJob } from "./image-engine";
import { renderTiledMark } from "./image-marks";
import { ENGINE_VERSION, parseCloudinaryChain } from "./image-ops";
import { tileGrowth } from "./image-text-layout";

const TREE = "l_asset-library:corporate:a22b1bb3-6429-433f-918b-201ca6d46f21,e_colorize:100,co_rgb:9ca3af";
const TEXT =
  "l_text:Arial_64_bold:Autumn%20Lake,co_rgb:111111,o_45,a_-30,fl_tiled/l_text:Arial_46_bold:Autumn%20Lake,co_rgb:57534e,o_50,a_-30,fl_tiled/l_text:Arial_34_bold:Autumn%20Lake,co_rgb:d6d3d1,o_65,a_-30,fl_tiled";

function job(chain: string, mime = "image/png", extension = "png") {
  const parsed = parseCloudinaryChain(chain, { mime, extension });
  assert.ok(parsed, `parses: ${chain}`);
  return parsed;
}

async function solid(width: number, height: number, colour = "#f47734"): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 4, background: colour } }).png().toBuffer();
}

/** First and last rows whose alpha is solid in column `x` (where the picture sits after growing). */
async function solidRows(png: Buffer, x: number): Promise<{ first: number; last: number }> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let first = -1;
  let last = -1;
  for (let y = 0; y < info.height; y++) {
    if (data[(y * info.width + x) * 4 + 3] === 255) {
      if (first < 0) first = y;
      last = y;
    }
  }
  return { first, last };
}

test("ENGINE_VERSION is 9, so v8 derivatives (and v8 Branding palette copies) are made again", () => {
  assert.equal(ENGINE_VERSION, 9);
});

// ---------------------------------------------------------------------------
// Tile growth with the layer's offset (measured on Cloudinary's demo cloud, Nov 17, 2026)
// ---------------------------------------------------------------------------

test("tile growth: whole-pixel centres moved by x_/y_, growing wherever the first tile reaches past", () => {
  // AL_Tagline_Orange.svg, tiled share mark: the 12 % tree (186 px, 254 turned) with y_13 on
  // 1551 × 245 sits at 8..262: the picture grows 17 px at the bottom only (Cloudinary 1551 × 262).
  assert.deepEqual(tileGrowth({ width: 1551, height: 245 }, { width: 254, height: 254 }, { x: 27, y: 13 }), { left: 0, top: 0, right: 0, bottom: 17 });
  // Without the offset it would be 254 tall, the picture 5 px down (what v8 made).
  assert.deepEqual(tileGrowth({ width: 1551, height: 245 }, { width: 254, height: 254 }), { left: 0, top: 5, right: 0, bottom: 4 });
  // Its restricted mark: the 16 % tree (262) with y_9 on 1200 × 190 puts the picture 27 px down, not 36.
  assert.deepEqual(tileGrowth({ width: 1200, height: 190 }, { width: 262, height: 262 }, { x: 34, y: 9 }), { left: 0, top: 27, right: 0, bottom: 45 });
  // A tile smaller than the picture still grows it when the offset pushes it out (400 × 300, 273 tile).
  assert.deepEqual(tileGrowth({ width: 400, height: 300 }, { width: 273, height: 273 }, { x: 0, y: 13 }), { left: 0, top: 0, right: 0, bottom: 0 });
  assert.deepEqual(tileGrowth({ width: 400, height: 300 }, { width: 273, height: 273 }, { x: 0, y: 20 }), { left: 0, top: 0, right: 0, bottom: 7 });
  assert.deepEqual(tileGrowth({ width: 400, height: 300 }, { width: 273, height: 273 }, { x: 0, y: 40 }), { left: 0, top: 0, right: 0, bottom: 27 });
  assert.deepEqual(tileGrowth({ width: 400, height: 300 }, { width: 273, height: 273 }, { x: 0, y: -40 }), { left: 0, top: 26, right: 0, bottom: 0 });
  // Sideways, the same: a 123 px tile on 100 × 400.
  assert.deepEqual(tileGrowth({ width: 100, height: 400 }, { width: 123, height: 123 }, { x: 0, y: 0 }), { left: 11, top: 0, right: 12, bottom: 0 });
  assert.deepEqual(tileGrowth({ width: 100, height: 400 }, { width: 123, height: 123 }, { x: 20, y: 0 }), { left: 0, top: 0, right: 32, bottom: 0 });
  assert.deepEqual(tileGrowth({ width: 100, height: 400 }, { width: 123, height: 123 }, { x: -20, y: 0 }), { left: 31, top: 0, right: 0, bottom: 0 });
  // Integer half-sizes: 273 over 100 puts the picture 86 down (not 87), 262 over 191 at 36.
  assert.deepEqual(tileGrowth({ width: 400, height: 100 }, { width: 273, height: 273 }), { left: 0, top: 86, right: 0, bottom: 87 });
  assert.deepEqual(tileGrowth({ width: 1200, height: 191 }, { width: 262, height: 262 }), { left: 0, top: 36, right: 0, bottom: 35 });
});

test("tiled share mark on the tagline's shape: 1551 × 262, the picture at the top", async () => {
  const out = await runImageJob(await solid(1551, 245), "image/png", job(`${TREE},fl_relative,w_0.12,o_60,a_-30,x_27,y_13,fl_tiled/${TEXT}/f_png`));
  assert.deepEqual({ width: out.width, height: out.height }, { width: 1551, height: 262 });
  assert.deepEqual(await solidRows(out.bytes, 1000), { first: 0, last: 244 });
});

test("restricted mark on the tagline's shape: 1200 × 262, the picture 27 px down", async () => {
  const out = await runImageJob(await solid(1200, 190), "image/png", job(`${TREE},fl_relative,w_0.16,o_60,a_-30,x_34,y_9,fl_tiled/${TEXT}/f_png`));
  assert.deepEqual({ width: out.width, height: out.height }, { width: 1200, height: 262 });
  assert.deepEqual(await solidRows(out.bytes, 600), { first: 27, last: 216 });
  // A grown area stays clear: never a solid band that could hide or replace the picture.
  const { data, info } = await sharp(out.bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.ok(data[(5 * info.width + 600) * 4 + 3] < 255);
});

test("the offset never moves the tiles: a mark that does not grow the picture is the same with or without it", async () => {
  const plain = await renderTiledMark(1200, 800, { op: "logo-tile", x: 0, y: 0, widthPercent: 16, opacity: 60, angle: -30, color: "9ca3af" });
  const moved = await renderTiledMark(1200, 800, { op: "logo-tile", x: 34, y: 9, widthPercent: 16, opacity: 60, angle: -30, color: "9ca3af" });
  assert.deepEqual(moved.grow, { left: 0, top: 0, right: 0, bottom: 0 });
  assert.ok(plain.png && moved.png && plain.png.equals(moved.png));
});

test("a wide banner grows when the tree's offset pushes its first tile out, as on Cloudinary", async () => {
  // 1200 × 300 with a 262 px tree and y_40: 150 - 131 + 40 = 59, ends at 321.
  const out = await runImageJob(await solid(1200, 300), "image/png", job(`${TREE},fl_relative,w_0.16,o_60,a_-30,x_0,y_40,fl_tiled/f_png`));
  assert.deepEqual({ width: out.width, height: out.height }, { width: 1200, height: 321 });
  // The same banner with a small offset is unchanged in size.
  const small = await runImageJob(await solid(1200, 300), "image/png", job(`${TREE},fl_relative,w_0.16,o_60,a_-30,x_0,y_10,fl_tiled/f_png`));
  assert.deepEqual({ width: small.width, height: small.height }, { width: 1200, height: 300 });
});

test("the guest and restricted marks still never carry a picture unmarked: every layer is drawn on the grown picture", async () => {
  const out = await runImageJob(await solid(1200, 190, "#ffffff"), "image/png", job(`${TREE},fl_relative,w_0.16,o_60,a_-30,x_34,y_9,fl_tiled/${TEXT}/f_png`));
  const { data, info } = await sharp(out.bytes).flatten({ background: "#ffffff" }).raw().toBuffer({ resolveWithObject: true });
  // Within the picture's rows, a good share of pixels carry the mark (not white).
  let marked = 0;
  let total = 0;
  for (let y = 27; y <= 216; y++) {
    for (let x = 0; x < info.width; x++) {
      total++;
      const i = (y * info.width + x) * info.channels;
      if (data[i] < 245 || data[i + 1] < 245 || data[i + 2] < 245) marked++;
    }
  }
  assert.ok(marked / total > 0.15, `mark covers ${((100 * marked) / total).toFixed(1)} %`);
});
