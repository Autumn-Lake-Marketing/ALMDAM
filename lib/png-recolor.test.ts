import assert from "node:assert/strict";
import test from "node:test";
import { deflateSync, inflateSync } from "node:zlib";
import sharp from "sharp";
import { pngContentBox, pngHasImageData, recolorPng } from "./png-recolor";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let j = 0; j < 8; j++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

function crc32(buf: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length, 0);
  header.write(type, 4, 4, "ascii");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([header.subarray(4, 8), data])), 0);
  return Buffer.concat([header, data, crc]);
}

function rgbaPng(pixels: number[][]): Buffer {
  const height = pixels.length;
  const width = pixels[0].length / 4;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const rows: Buffer[] = [];
  for (const row of pixels) {
    rows.push(Buffer.from([0, ...row]));
  }
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function palettePng(): Buffer {
  // 1x1 black, opaque via tRNS
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 8;
  ihdr[9] = 3;
  const plte = Buffer.from([0, 0, 0, 255, 255, 255]);
  const trns = Buffer.from([255, 0]);
  const raw = Buffer.from([0, 0]); // filter 0, index 0
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("PLTE", plte),
    chunk("tRNS", trns),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function parseIhdr(buf: Buffer): { colorType: number } {
  let pos = 8;
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.subarray(pos + 4, pos + 8).toString("ascii");
    if (type === "IHDR") return { colorType: buf[pos + 8 + 9] };
    pos += 12 + len;
  }
  throw new Error("no IHDR");
}

test("recolor RGBA black+alpha pixel to orange", () => {
  const src = rgbaPng([[0, 0, 0, 255, 0, 0, 0, 128]]);
  const out = recolorPng(src, "#ff6800");
  assert.equal(parseIhdr(out).colorType, 6);
  let pos = 8;
  const idats: Buffer[] = [];
  while (pos + 8 <= out.length) {
    const len = out.readUInt32BE(pos);
    const type = out.subarray(pos + 4, pos + 8).toString("ascii");
    const data = out.subarray(pos + 8, pos + 8 + len);
    if (type === "IDAT") idats.push(data);
    if (type === "IEND") break;
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idats));
  assert.equal(raw[0], 0); // filter
  assert.equal(raw[1], 0xff);
  assert.equal(raw[2], 0x68);
  assert.equal(raw[3], 0x00);
  assert.equal(raw[4], 255);
  assert.equal(raw[5], 0xff);
  assert.equal(raw[6], 0x68);
  assert.equal(raw[7], 0x00);
  assert.equal(raw[8], 128);
});

test("recolor palette PNG keeps alpha and tints ink", () => {
  const out = recolorPng(palettePng(), "#751c1b");
  let pos = 8;
  let plte: Buffer | null = null;
  let trns: Buffer | null = null;
  while (pos + 8 <= out.length) {
    const len = out.readUInt32BE(pos);
    const type = out.subarray(pos + 4, pos + 8).toString("ascii");
    const data = out.subarray(pos + 8, pos + 8 + len);
    if (type === "PLTE") plte = data;
    if (type === "tRNS") trns = data;
    if (type === "IEND") break;
    pos += 12 + len;
  }
  assert.ok(plte);
  assert.equal(plte[0], 0x75);
  assert.equal(plte[1], 0x1c);
  assert.equal(plte[2], 0x1b);
  assert.equal(trns?.[0], 255);
  assert.equal(trns?.[1], 0);
});

test("a recolored palette PNG still holds its picture (the Branding orange download)", async () => {
  // Cloudinary's fl_png8 answer is a palette PNG like this: a black mark on a clear page.
  const source = await sharp({ create: { width: 400, height: 200, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: { create: { width: 200, height: 80, channels: 4, background: "#000000" } }, left: 120, top: 70 }])
    .png({ palette: true })
    .toBuffer();
  assert.equal(parseIhdr(source).colorType, 3, "the fixture is a palette PNG");
  const out = recolorPng(source, "#ff6800");
  const { data, info } = await sharp(out).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([info.width, info.height], [400, 200]);
  const at = (x: number, y: number) => [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
  assert.deepEqual(at(220, 110), [0xff, 0x68, 0x00, 255], "the mark is orange");
  assert.equal(at(5, 5)[3], 0, "the page stays clear");
  assert.deepEqual(pngContentBox(out), pngContentBox(source), "nothing is cropped or moved");
  assert.equal(pngHasImageData(out), true);
  // What the palette path used to keep (header, palette, no pixels) is not reused as a tint.
  const headerOnly = Buffer.concat([out.subarray(0, 8), chunk("IHDR", Buffer.alloc(13)), chunk("IEND", Buffer.alloc(0))]);
  assert.equal(pngHasImageData(headerOnly), false);
  assert.equal(pngHasImageData(Buffer.from("not a png")), false);
});

function rgbPng(pixels: number[][]): Buffer {
  const height = pixels.length;
  const width = pixels[0].length / 3;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows = pixels.map((row) => Buffer.from([0, ...row]));
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(rows))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

test("pngContentBox finds the inked area of a see-through PNG", () => {
  const clear = [0, 0, 0, 0];
  const ink = [243, 99, 41, 255];
  const png = rgbaPng([
    [...clear, ...clear, ...clear, ...clear],
    [...clear, ...ink, ...ink, ...clear],
    [...clear, ...clear, ...ink, ...clear],
    [...clear, ...clear, ...clear, ...clear],
  ]);
  assert.deepEqual(pngContentBox(png), { width: 4, height: 4, x: 1, y: 1, boxWidth: 2, boxHeight: 2 });
});

test("pngContentBox uses the corner colour when there is no transparency", () => {
  const white = [255, 255, 255];
  const ink = [117, 28, 27];
  const png = rgbPng([
    [...white, ...white, ...white],
    [...white, ...white, ...ink],
  ]);
  assert.deepEqual(pngContentBox(png), { width: 3, height: 2, x: 2, y: 1, boxWidth: 1, boxHeight: 1 });
});

/** 16-bit PNG from 16-bit samples per row, each row written with the given filter. */
function png16(colorType: 2 | 6, rows: number[][], filter: 0 | 1 = 0): Buffer {
  const channels = colorType === 6 ? 4 : 3;
  const width = rows[0].length / channels;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(rows.length, 4);
  ihdr[8] = 16;
  ihdr[9] = colorType;
  const bpp = channels * 2;
  const lines = rows.map((samples) => {
    const raw = Buffer.alloc(samples.length * 2);
    samples.forEach((v, i) => raw.writeUInt16BE(v, i * 2));
    const line = Buffer.alloc(raw.length + 1);
    line[0] = filter;
    for (let i = 0; i < raw.length; i++) line[i + 1] = filter === 1 ? (raw[i] - (i >= bpp ? raw[i - bpp] : 0)) & 0xff : raw[i];
    return line;
  });
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.concat(lines))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function decodeRgba8(png: Buffer): { bitDepth: number; colorType: number; pixels: number[] } {
  let pos = 8;
  let bitDepth = 0;
  let colorType = 0;
  const idats: Buffer[] = [];
  while (pos + 8 <= png.length) {
    const len = png.readUInt32BE(pos);
    const type = png.subarray(pos + 4, pos + 8).toString("ascii");
    const data = png.subarray(pos + 8, pos + 8 + len);
    if (type === "IHDR") {
      bitDepth = data[8];
      colorType = data[9];
    }
    if (type === "IDAT") idats.push(data);
    pos += 12 + len;
  }
  const raw = inflateSync(Buffer.concat(idats));
  return { bitDepth, colorType, pixels: [...raw.subarray(1)] };
}

test("pngContentBox reads a 16-bit PNG from its high bytes", () => {
  // First pixel clear, second opaque red.
  const png = png16(6, [[0, 0, 0, 0, 0xffff, 0, 0, 0xffff]]);
  assert.deepEqual(pngContentBox(png), { width: 2, height: 1, x: 1, y: 0, boxWidth: 1, boxHeight: 1 });
});

test("pngContentBox unfilters 16-bit rows by bytes per pixel", () => {
  const white = [0xffff, 0xffff, 0xffff];
  const ink = [0x7500, 0x1c00, 0x1b00];
  const png = png16(
    2,
    [
      [...white, ...white, ...white],
      [...white, ...ink, ...white],
    ],
    1,
  );
  assert.deepEqual(pngContentBox(png), { width: 3, height: 2, x: 1, y: 1, boxWidth: 1, boxHeight: 1 });
});

test("pngContentBox reads an opaque RGBA PNG by its corner colour", () => {
  // Cloudinary's fl_png32 turns a logo on white into RGBA with every pixel opaque.
  const white = [255, 255, 255, 255];
  const ink = [117, 28, 27, 255];
  const png = rgbaPng([
    [...white, ...white, ...white, ...white],
    [...white, ...ink, ...ink, ...white],
    [...white, ...white, ...white, ...white],
  ]);
  assert.deepEqual(pngContentBox(png), { width: 4, height: 3, x: 1, y: 1, boxWidth: 2, boxHeight: 1 });
});

test("pngContentBox still uses alpha when only some pixels are clear", () => {
  const clear = [255, 255, 255, 0];
  const white = [255, 255, 255, 255];
  const png = rgbaPng([
    [...clear, ...clear, ...clear],
    [...clear, ...white, ...clear],
  ]);
  assert.deepEqual(pngContentBox(png), { width: 3, height: 2, x: 1, y: 1, boxWidth: 1, boxHeight: 1 });
});

test("recolorPng turns a 16-bit PNG into an 8-bit tinted RGBA", () => {
  const out = recolorPng(png16(6, [[0, 0, 0, 0xffff, 0, 0, 0, 0]]), "#ff6800");
  const decoded = decodeRgba8(out);
  assert.equal(decoded.bitDepth, 8);
  assert.equal(decoded.colorType, 6);
  assert.deepEqual(decoded.pixels, [0xff, 0x68, 0x00, 255, 0xff, 0x68, 0x00, 0]);
});

test("PNG bit depths other than 8 and 16 are refused plainly", () => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(1, 0);
  ihdr.writeUInt32BE(1, 4);
  ihdr[8] = 4;
  ihdr[9] = 0;
  const png = Buffer.concat([
    SIGNATURE,
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(Buffer.from([0, 0]))),
    chunk("IEND", Buffer.alloc(0)),
  ]);
  assert.throws(() => pngContentBox(png), /Only 8-bit and 16-bit PNG/);
  assert.throws(() => recolorPng(png, "#ff6800"), /Only 8-bit and 16-bit PNG/);
});

test("pngContentBox reads palette PNGs and returns null when empty", () => {
  assert.deepEqual(pngContentBox(palettePng()), { width: 1, height: 1, x: 0, y: 0, boxWidth: 1, boxHeight: 1 });
  const clear = [0, 0, 0, 0];
  assert.equal(pngContentBox(rgbaPng([[...clear, ...clear]])), null);
});
