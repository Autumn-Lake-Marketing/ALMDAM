/** Recolor a PNG buffer to a brand swatch. Palette rewrite when possible; else scanline stream. */

import { deflateSync, inflateSync } from "node:zlib";
import { hexToRgb } from "./svg-tint";
import { recolorRgba } from "./core-recolor";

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

type Chunk = { type: string; data: Buffer };

function parseChunks(input: Buffer): Chunk[] {
  if (input.length < 8 || !input.subarray(0, 8).equals(SIGNATURE)) {
    throw new Error("Not a PNG.");
  }
  const chunks: Chunk[] = [];
  let pos = 8;
  while (pos + 12 <= input.length) {
    const len = input.readUInt32BE(pos);
    const type = input.subarray(pos + 4, pos + 8).toString("ascii");
    const data = input.subarray(pos + 8, pos + 8 + len);
    if (data.length < len) throw new Error("Truncated PNG.");
    chunks.push({ type, data: Buffer.from(data) });
    pos += 12 + len;
    if (type === "IEND") break;
  }
  return chunks;
}

function writeChunk(type: string, data: Buffer): Buffer {
  const header = Buffer.alloc(8);
  header.writeUInt32BE(data.length, 0);
  header.write(type, 4, 4, "ascii");
  const crcSrc = Buffer.concat([header.subarray(4, 8), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcSrc), 0);
  return Buffer.concat([header, data, crc]);
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function unfilter(type: number, cur: Buffer, prev: Buffer, bpp: number): Buffer {
  const out = Buffer.alloc(cur.length);
  for (let i = 0; i < cur.length; i++) {
    const left = i >= bpp ? out[i - bpp] : 0;
    const up = prev[i] ?? 0;
    const upLeft = i >= bpp ? (prev[i - bpp] ?? 0) : 0;
    let x = cur[i];
    if (type === 1) x = (x + left) & 255;
    else if (type === 2) x = (x + up) & 255;
    else if (type === 3) x = (x + ((left + up) >> 1)) & 255;
    else if (type === 4) x = (x + paeth(left, up, upLeft)) & 255;
    else if (type !== 0) throw new Error(`Unsupported PNG filter ${type}.`);
    out[i] = x;
  }
  return out;
}

function ihdrOf(chunks: Chunk[]): {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  interlace: number;
  data: Buffer;
} {
  const ihdr = chunks.find((c) => c.type === "IHDR");
  if (!ihdr || ihdr.data.length < 13) throw new Error("Invalid PNG header.");
  return {
    width: ihdr.data.readUInt32BE(0),
    height: ihdr.data.readUInt32BE(4),
    bitDepth: ihdr.data[8],
    colorType: ihdr.data[9],
    interlace: ihdr.data[12],
    data: ihdr.data,
  };
}

function rebuild(chunks: Chunk[], replacements: Record<string, Buffer | Buffer[] | null>): Buffer {
  const out: Buffer[] = [SIGNATURE];
  const emitted = new Set<string>();
  for (const chunk of chunks) {
    if (chunk.type === "IDAT") {
      if (emitted.has("IDAT")) continue;
      emitted.add("IDAT");
      const idat = replacements.IDAT;
      if (idat == null) continue;
      const parts = Array.isArray(idat) ? idat : [idat];
      for (const part of parts) out.push(writeChunk("IDAT", part));
      continue;
    }
    if (chunk.type in replacements) {
      const next = replacements[chunk.type];
      if (next == null) continue;
      const parts = Array.isArray(next) ? next : [next];
      for (const part of parts) out.push(writeChunk(chunk.type, part));
      continue;
    }
    out.push(writeChunk(chunk.type, chunk.data));
  }
  return Buffer.concat(out);
}

function recolorPalette(chunks: Chunk[], hex: string): Buffer {
  const rgb = hexToRgb(hex);
  if (!rgb) throw new Error("Invalid color.");
  const plte = chunks.find((c) => c.type === "PLTE");
  if (!plte) throw new Error("Indexed PNG is missing a palette.");
  const trnsChunk = chunks.find((c) => c.type === "tRNS");
  const plteOut = Buffer.from(plte.data);
  const trnsOut = trnsChunk ? Buffer.from(trnsChunk.data) : null;
  for (let i = 0; i + 2 < plteOut.length; i += 3) {
    const ink = 1 - (plteOut[i] + plteOut[i + 1] + plteOut[i + 2]) / 765;
    plteOut[i] = rgb.r;
    plteOut[i + 1] = rgb.g;
    plteOut[i + 2] = rgb.b;
    const idx = i / 3;
    if (trnsOut && idx < trnsOut.length) trnsOut[idx] = Math.round(trnsOut[idx] * ink);
  }
  // The pixels (palette indexes) stay as they are; rebuild() writes IDAT only from replacements.
  return rebuild(chunks, {
    PLTE: plteOut,
    tRNS: trnsOut,
    IDAT: chunks.filter((c) => c.type === "IDAT").map((c) => c.data),
  });
}

function samplesPerPixel(colorType: number): number {
  if (colorType === 0) return 1;
  if (colorType === 2) return 3;
  if (colorType === 4) return 2;
  if (colorType === 6) return 4;
  throw new Error(`Unsupported PNG color type ${colorType}.`);
}

/** Bytes per sample: 1 for 8-bit, 2 for 16-bit. Palette files must be 8-bit. */
function bytesPerSampleOf(bitDepth: number, indexed: boolean): number {
  if (bitDepth === 8) return 1;
  if (bitDepth === 16 && !indexed) return 2;
  throw new Error(indexed ? "Only 8-bit palette PNG is supported." : "Only 8-bit and 16-bit PNG is supported.");
}

/** 8-bit sample, or the high byte of a 16-bit sample. PNG samples are big-endian. */
function sample8(row: Buffer, sampleIndex: number, bitDepth: number): number {
  if (bitDepth === 16) return row[sampleIndex * 2] ?? 0;
  return row[sampleIndex] ?? 0;
}

function rowToRgba(row: Buffer, colorType: number, width: number, bitDepth = 8): Buffer {
  const out = Buffer.alloc(width * 4);
  if (colorType === 6 && bitDepth === 8) {
    row.copy(out);
    return out;
  }
  const at = (sampleIndex: number) => sample8(row, sampleIndex, bitDepth);
  for (let x = 0; x < width; x++) {
    let r = 0;
    let g = 0;
    let b = 0;
    let a = 255;
    if (colorType === 0) {
      r = g = b = at(x);
    } else if (colorType === 2) {
      r = at(x * 3);
      g = at(x * 3 + 1);
      b = at(x * 3 + 2);
    } else if (colorType === 4) {
      r = g = b = at(x * 2);
      a = at(x * 2 + 1);
    } else if (colorType === 6) {
      r = at(x * 4);
      g = at(x * 4 + 1);
      b = at(x * 4 + 2);
      a = at(x * 4 + 3);
    }
    out[x * 4] = r;
    out[x * 4 + 1] = g;
    out[x * 4 + 2] = b;
    out[x * 4 + 3] = a;
  }
  return out;
}

function recolorScanlines(chunks: Chunk[], hex: string): Buffer {
  const header = ihdrOf(chunks);
  const bytesPerSample = bytesPerSampleOf(header.bitDepth, false);
  if (header.interlace !== 0) throw new Error("Interlaced PNG is not supported.");
  const bpp = samplesPerPixel(header.colorType) * bytesPerSample;
  const stride = header.width * bpp;
  const idat = Buffer.concat(chunks.filter((c) => c.type === "IDAT").map((c) => c.data));
  const inflated = inflateSync(idat);
  const outRows: Buffer[] = [];
  let prev = Buffer.alloc(stride);
  let offset = 0;
  for (let y = 0; y < header.height; y++) {
    if (offset + stride + 1 > inflated.length) throw new Error("Truncated PNG image data.");
    const filter = inflated[offset];
    const filtered = inflated.subarray(offset + 1, offset + 1 + stride);
    offset += stride + 1;
    const raw = unfilter(filter, filtered, prev, bpp);
    prev = Buffer.from(raw);
    const rgba = rowToRgba(raw, header.colorType, header.width, header.bitDepth);
    recolorRgba(rgba, hex);
    const line = Buffer.alloc(header.width * 4 + 1);
    line[0] = 0;
    rgba.copy(line, 1);
    outRows.push(line);
  }

  const ihdr = Buffer.from(header.data);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return rebuild(chunks, {
    IHDR: ihdr,
    PLTE: null,
    tRNS: null,
    IDAT: deflateSync(Buffer.concat(outRows)),
  });
}

/**
 * Whether a PNG holds a picture (a header and image data). Tints made before the palette fix kept
 * only the header and palette, and are made again instead of reused.
 */
export function pngHasImageData(input: Buffer): boolean {
  try {
    const chunks = parseChunks(input);
    return chunks.some((c) => c.type === "IHDR") && chunks.some((c) => c.type === "IDAT" && c.data.length > 0);
  } catch {
    return false;
  }
}

export function recolorPng(input: Buffer, hex: string): Buffer {
  if (!hexToRgb(hex)) throw new Error("Invalid color.");
  const chunks = parseChunks(input);
  const header = ihdrOf(chunks);
  if (header.colorType === 3) {
    if (header.bitDepth !== 8) throw new Error("Only 8-bit PNG is supported.");
    return recolorPalette(chunks, hex);
  }
  return recolorScanlines(chunks, hex);
}

function paletteToRgba(chunks: Chunk[]): Uint8Array {
  const plte = chunks.find((c) => c.type === "PLTE");
  if (!plte) throw new Error("Indexed PNG is missing a palette.");
  const trns = chunks.find((c) => c.type === "tRNS");
  const count = Math.floor(plte.data.length / 3);
  const out = new Uint8Array(count * 4);
  for (let i = 0; i < count; i++) {
    out[i * 4] = plte.data[i * 3];
    out[i * 4 + 1] = plte.data[i * 3 + 1];
    out[i * 4 + 2] = plte.data[i * 3 + 2];
    out[i * 4 + 3] = trns && i < trns.data.length ? trns.data[i] : 255;
  }
  return out;
}

export type PngContentBox = { width: number; height: number; x: number; y: number; boxWidth: number; boxHeight: number };

type Box = { minX: number; minY: number; maxX: number; maxY: number };

function emptyBox(width: number, height: number): Box {
  return { minX: width, minY: height, maxX: -1, maxY: -1 };
}

function grow(box: Box, x: number, y: number): void {
  if (x < box.minX) box.minX = x;
  if (x > box.maxX) box.maxX = x;
  if (y < box.minY) box.minY = y;
  if (y > box.maxY) box.maxY = y;
}

/**
 * The part of a PNG that has ink: pixels that are not see-through, or (for files with no
 * clear pixel) not the colour of the top-left corner. An RGBA file with no clear pixel
 * (Cloudinary's `fl_png32` output for a JPEG or a logo on white) is read by colour. 8-bit and 16-bit, non-interlaced files only; 16-bit samples use
 * their high byte. Null when the whole image is empty.
 */
export function pngContentBox(input: Buffer): PngContentBox | null {
  const chunks = parseChunks(input);
  const header = ihdrOf(chunks);
  const indexed = header.colorType === 3;
  const bytesPerSample = bytesPerSampleOf(header.bitDepth, indexed);
  if (header.interlace !== 0) throw new Error("Interlaced PNG is not supported.");
  const palette = indexed ? paletteToRgba(chunks) : null;
  const bpp = (indexed ? 1 : samplesPerPixel(header.colorType)) * bytesPerSample;
  const stride = header.width * bpp;
  const inflated = inflateSync(Buffer.concat(chunks.filter((c) => c.type === "IDAT").map((c) => c.data)));
  const alphaChannel =
    header.colorType === 4 || header.colorType === 6 || (indexed && chunks.some((c) => c.type === "tRNS"));
  let prev: Buffer = Buffer.alloc(stride);
  let offset = 0;
  let corner: [number, number, number] | null = null;
  let seeThrough = false;
  const alphaBox = emptyBox(header.width, header.height);
  const colourBox = emptyBox(header.width, header.height);
  for (let y = 0; y < header.height; y++) {
    if (offset + stride + 1 > inflated.length) throw new Error("Truncated PNG image data.");
    const raw = unfilter(inflated[offset], inflated.subarray(offset + 1, offset + 1 + stride), prev, bpp);
    offset += stride + 1;
    prev = raw;
    let rgba: Uint8Array;
    if (palette) {
      rgba = new Uint8Array(header.width * 4);
      for (let x = 0; x < header.width; x++) rgba.set(palette.subarray(raw[x] * 4, raw[x] * 4 + 4), x * 4);
    } else {
      rgba = rowToRgba(raw, header.colorType, header.width, header.bitDepth);
    }
    if (!corner) corner = [rgba[0], rgba[1], rgba[2]];
    for (let x = 0; x < header.width; x++) {
      const i = x * 4;
      if (alphaChannel) {
        if (rgba[i + 3] > 8) grow(alphaBox, x, y);
        else seeThrough = true;
      }
      if (seeThrough) continue;
      const diff = Math.abs(rgba[i] - corner[0]) + Math.abs(rgba[i + 1] - corner[1]) + Math.abs(rgba[i + 2] - corner[2]);
      if (diff > 24) grow(colourBox, x, y);
    }
  }
  // A flat opaque file has no colour edge; its alpha box (the whole image) is the ink.
  const box = seeThrough || (alphaChannel && colourBox.maxX < 0) ? alphaBox : colourBox;
  if (box.maxX < 0) return null;
  return {
    width: header.width,
    height: header.height,
    x: box.minX,
    y: box.minY,
    boxWidth: box.maxX - box.minX + 1,
    boxHeight: box.maxY - box.minY + 1,
  };
}
