import { once } from "node:events";
import { createDeflate, createInflate, crc32 } from "node:zlib";

/**
 * Full-size 8-bit palette PNGs (`fl_png8,f_png`) of very big PNG originals in a few megabytes
 * (Nov 16, 2026, engine v8). The 16000 × 9000 Core facility logos are 576 MB as RGBA, and both
 * libvips' palette writer and libimagequant need the whole picture in memory: about 1 GB a file
 * even alone in a process, which fails on Vercel's 2 GB Hobby functions once anything else runs
 * beside it (parity run, 15 files `engine_failed`). Here the original is inflated and unfiltered
 * one row at a time with Node's zlib: a first pass counts the colours, the palette is picked from
 * that count, and a second pass maps each row to it and deflates it straight into the new PNG. At
 * most two rows of the picture are held at once.
 *
 * Only plain PNGs take this path (`rowStreamable`): 8 bits per channel, RGB or RGBA, not
 * interlaced, no colour profile or gamma to convert, no `tRNS`. Everything else goes through
 * libvips as before.
 */

export type PngHeader = {
  width: number;
  height: number;
  bitDepth: number;
  colourType: number;
  interlace: number;
  /** Chunk types in file order, each once. */
  chunks: string[];
  /** The IDAT payloads, as views into the file. */
  idat: Buffer[];
};

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** The header and IDAT data of a PNG, or null when the bytes are not a well-formed PNG. */
export function readPngHeader(bytes: Buffer): PngHeader | null {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(SIGNATURE)) return null;
  let at = 8;
  let header: Omit<PngHeader, "chunks" | "idat"> | null = null;
  const chunks: string[] = [];
  const idat: Buffer[] = [];
  while (at + 12 <= bytes.length) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("latin1", at + 4, at + 8);
    const data = at + 8;
    if (data + length + 4 > bytes.length) return null;
    if (type === "IHDR") {
      if (length !== 13) return null;
      header = {
        width: bytes.readUInt32BE(data),
        height: bytes.readUInt32BE(data + 4),
        bitDepth: bytes[data + 8],
        colourType: bytes[data + 9],
        interlace: bytes[data + 12],
      };
    }
    if (type === "IDAT") idat.push(bytes.subarray(data, data + length));
    if (!chunks.includes(type)) chunks.push(type);
    at = data + length + 4;
    if (type === "IEND") break;
  }
  if (!header || chunks[0] !== "IHDR" || idat.length === 0 || header.width === 0 || header.height === 0) return null;
  return { ...header, chunks, idat };
}

/**
 * Chunks that ask for something libvips would do and this path does not: a colour conversion,
 * EXIF orientation (the engine turns pictures upright), or animation (the first frame of an APNG
 * can be in `fdAT`, not `IDAT`).
 */
const UNSUPPORTED_CHUNKS = ["iCCP", "cHRM", "gAMA", "sBIT", "tRNS", "eXIf", "acTL"];

/** Whether `header` can be read row by row here and come out as libvips would read it. */
export function rowStreamable(header: PngHeader): boolean {
  return (
    header.bitDepth === 8 &&
    (header.colourType === 2 || header.colourType === 6) &&
    header.interlace === 0 &&
    header.width <= ROW_STREAM_MAX_WIDTH &&
    !header.chunks.some((type) => UNSUPPORTED_CHUNKS.includes(type))
  );
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

/** Undo one row's PNG filter in place (`row` without its filter byte, `prev` the row above). */
function unfilter(filter: number, row: Uint8Array, prev: Uint8Array, bpp: number): void {
  const n = row.length;
  switch (filter) {
    case 0:
      return;
    case 1:
      for (let i = bpp; i < n; i++) row[i] = (row[i] + row[i - bpp]) & 255;
      return;
    case 2:
      for (let i = 0; i < n; i++) row[i] = (row[i] + prev[i]) & 255;
      return;
    case 3:
      for (let i = 0; i < n; i++) row[i] = (row[i] + ((i >= bpp ? row[i - bpp] : 0) + prev[i]) / 2) & 255;
      return;
    case 4:
      for (let i = 0; i < n; i++) row[i] = (row[i] + paeth(i >= bpp ? row[i - bpp] : 0, prev[i], i >= bpp ? prev[i - bpp] : 0)) & 255;
      return;
    default:
      throw new Error("This PNG has a row filter that does not exist.");
  }
}

/**
 * Calls `onRow` with each row as RGBA (a view that is reused for the next row: copy it to keep
 * it), top to bottom. Only for headers `rowStreamable` accepts.
 */
export async function forEachPngRow(
  header: PngHeader,
  onRow: (rgba: Uint8Array, y: number) => void | Promise<void>,
): Promise<void> {
  if (!rowStreamable(header)) throw new Error("This PNG cannot be read row by row.");
  const bpp = header.colourType === 6 ? 4 : 3;
  const stride = header.width * bpp;
  let row = new Uint8Array(stride);
  let prev = new Uint8Array(stride);
  const rgba = bpp === 4 ? null : new Uint8Array(header.width * 4);
  let filter = -1;
  let filled = 0;
  let y = 0;
  const inflater = createInflate({ chunkSize: 1 << 20 });
  const feeding = (async () => {
    for (const part of header.idat) {
      if (!inflater.write(part)) await once(inflater, "drain");
    }
    inflater.end();
  })();
  feeding.catch(() => undefined);
  for await (const chunk of inflater as AsyncIterable<Buffer>) {
    let at = 0;
    while (at < chunk.length && y < header.height) {
      if (filter < 0) {
        filter = chunk[at++];
        continue;
      }
      const take = Math.min(stride - filled, chunk.length - at);
      row.set(chunk.subarray(at, at + take), filled);
      filled += take;
      at += take;
      if (filled === stride) {
        unfilter(filter, row, prev, bpp);
        if (rgba) {
          for (let x = 0, s = 0, d = 0; x < header.width; x++, s += 3, d += 4) {
            rgba[d] = row[s];
            rgba[d + 1] = row[s + 1];
            rgba[d + 2] = row[s + 2];
            rgba[d + 3] = 255;
          }
          await onRow(rgba, y);
        } else {
          await onRow(row, y);
        }
        [prev, row] = [row, prev];
        filter = -1;
        filled = 0;
        y++;
      }
    }
  }
  await feeding;
  if (y < header.height) throw new Error("This PNG ends before its last row.");
}

/** RGBA packed in one unsigned 32-bit number. */
function pack(r: number, g: number, b: number, a: number): number {
  return ((r << 24) | (g << 16) | (b << 8) | a) >>> 0;
}

/**
 * Distinct colours past which the row-by-row copy gives up (a photo, not a logo): the colour map
 * and the mapping memo stay a few MB. The caller then uses libvips (and its size limits).
 */
export const PALETTE_STREAM_MAX_COLOURS = 65_536;

export class TooManyColours extends Error {
  constructor() {
    super("Too many colours to map row by row.");
    this.name = "TooManyColours";
  }
}

/**
 * Every colour of the picture with how many pixels have it (runs of one colour counted at once).
 * Throws {@link TooManyColours} past `maxColours`.
 */
export async function colourCounts(header: PngHeader, maxColours = PALETTE_STREAM_MAX_COLOURS): Promise<Map<number, number>> {
  const counts = new Map<number, number>();
  await forEachPngRow(header, (rgba) => {
    let last = -1;
    let run = 0;
    for (let i = 0; i < rgba.length; i += 4) {
      // Every fully clear pixel is the same colour to a palette.
      const colour = rgba[i + 3] === 0 ? 0 : pack(rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]);
      if (colour === last) {
        run++;
        continue;
      }
      if (run > 0) counts.set(last, (counts.get(last) ?? 0) + run);
      if (counts.size > maxColours) throw new TooManyColours();
      last = colour;
      run = 1;
    }
    if (run > 0) counts.set(last, (counts.get(last) ?? 0) + run);
    if (counts.size > maxColours) throw new TooManyColours();
  });
  return counts;
}

export type Palette = { colours: Uint8Array; size: number };

/**
 * Up to `max` colours as a sample picture for a quantiser: each colour repeated in proportion to
 * how many pixels have it (at least once), about `target` pixels in all, so the quantiser weighs
 * colours as the full picture does without holding it.
 */
export function weightedSample(counts: Map<number, number>, target = 1_000_000): { data: Buffer; width: number; height: number } {
  let total = 0;
  for (const count of counts.values()) total += count;
  const entries = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0] - b[0]);
  const repeats = entries.map(([, count]) => Math.max(1, Math.round((count / total) * target)));
  const pixels = repeats.reduce((sum, n) => sum + n, 0);
  const width = Math.min(4096, Math.max(1, pixels));
  const height = Math.ceil(pixels / width);
  const data = Buffer.alloc(width * height * 4);
  let at = 0;
  entries.forEach(([colour], index) => {
    for (let n = 0; n < repeats[index]; n++, at += 4) data.writeUInt32BE(colour, at);
  });
  // Pad the last row with the most common colour so padding does not add a colour.
  for (; at < data.length; at += 4) data.writeUInt32BE(entries[0][0], at);
  return { data, width, height };
}

/** The palette (PLTE and tRNS) of an 8-bit palette PNG, or null when it has none. */
export function readPalette(png: Buffer): Palette | null {
  const header = readPngHeader(png);
  if (!header || header.colourType !== 3) return null;
  let at = 8;
  let plte: Buffer | null = null;
  let trns: Buffer | null = null;
  while (at + 12 <= png.length) {
    const length = png.readUInt32BE(at);
    const type = png.toString("latin1", at + 4, at + 8);
    if (type === "PLTE") plte = png.subarray(at + 8, at + 8 + length);
    if (type === "tRNS") trns = png.subarray(at + 8, at + 8 + length);
    at += 12 + length;
    if (type === "IEND") break;
  }
  if (!plte) return null;
  const size = Math.floor(plte.length / 3);
  const colours = new Uint8Array(size * 4);
  for (let i = 0; i < size; i++) {
    colours[i * 4] = plte[i * 3];
    colours[i * 4 + 1] = plte[i * 3 + 1];
    colours[i * 4 + 2] = plte[i * 3 + 2];
    colours[i * 4 + 3] = trns && i < trns.length ? trns[i] : 255;
  }
  return { colours, size };
}

/** The palette entry nearest a colour, compared premultiplied (clear pixels match any clear entry). */
export function nearestEntry(palette: Palette, r: number, g: number, b: number, a: number): number {
  const c = palette.colours;
  let best = 0;
  let bestDistance = Infinity;
  for (let i = 0; i < palette.size; i++) {
    const pa = c[i * 4 + 3];
    const dr = (r * a - c[i * 4] * pa) / 255;
    const dg = (g * a - c[i * 4 + 1] * pa) / 255;
    const db = (b * a - c[i * 4 + 2] * pa) / 255;
    const da = a - pa;
    const distance = dr * dr + dg * dg + db * db + da * da;
    if (distance < bestDistance) {
      bestDistance = distance;
      best = i;
    }
  }
  return best;
}

function chunk(type: string, data: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(data, crc32(Buffer.from(type, "latin1"))) >>> 0, 0);
  return Buffer.concat([head, data, crc]);
}

/** Bytes of row indices handed to zlib per write (64 rows of a 16000 px picture is about 1 MB). */
const BYTES_PER_WRITE = 1 << 20;

/** Widest picture read row by row (a row is held twice as RGBA: about 0.5 MB at this width). */
export const ROW_STREAM_MAX_WIDTH = 65_535;

/**
 * The picture as an 8-bit palette PNG mapped to `palette` (no dithering), written one row at a
 * time. Same input, same bytes.
 */
export async function writePalettePng(header: PngHeader, palette: Palette): Promise<Buffer> {
  const width = header.width;
  const memo = new Map<number, number>();
  const deflater = createDeflate({ level: 9, memLevel: 9 });
  const compressed: Buffer[] = [];
  deflater.on("data", (part: Buffer) => compressed.push(part));
  const finished = once(deflater, "end");
  const rowsPerWrite = Math.max(1, Math.floor(BYTES_PER_WRITE / (width + 1)));
  let batch = Buffer.alloc((width + 1) * rowsPerWrite);
  let inBatch = 0;
  await forEachPngRow(header, async (rgba) => {
    const base = inBatch * (width + 1);
    batch[base] = 0;
    let last = -1;
    let lastIndex = 0;
    for (let x = 0, i = 0; x < width; x++, i += 4) {
      const colour = rgba[i + 3] === 0 ? 0 : pack(rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]);
      if (colour !== last) {
        let index = memo.get(colour);
        if (index === undefined) {
          index = nearestEntry(palette, rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]);
          memo.set(colour, index);
        }
        last = colour;
        lastIndex = index;
      }
      batch[base + 1 + x] = lastIndex;
    }
    inBatch++;
    if (inBatch === rowsPerWrite) {
      const full = batch;
      batch = Buffer.alloc((width + 1) * rowsPerWrite);
      inBatch = 0;
      // Wait for zlib to catch up, so finished rows never pile up in memory.
      if (!deflater.write(full)) await once(deflater, "drain");
    }
  });
  if (inBatch > 0) deflater.write(batch.subarray(0, inBatch * (width + 1)));
  deflater.end();
  await finished;
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(header.width, 0);
  ihdr.writeUInt32BE(header.height, 4);
  ihdr[8] = 8;
  ihdr[9] = 3;
  const plte = Buffer.alloc(palette.size * 3);
  let lastOpaque = -1;
  for (let i = 0; i < palette.size; i++) {
    plte[i * 3] = palette.colours[i * 4];
    plte[i * 3 + 1] = palette.colours[i * 4 + 1];
    plte[i * 3 + 2] = palette.colours[i * 4 + 2];
    if (palette.colours[i * 4 + 3] !== 255) lastOpaque = i;
  }
  const parts = [SIGNATURE, chunk("IHDR", ihdr), chunk("PLTE", plte)];
  if (lastOpaque >= 0) {
    const trns = Buffer.alloc(lastOpaque + 1);
    for (let i = 0; i <= lastOpaque; i++) trns[i] = palette.colours[i * 4 + 3];
    parts.push(chunk("tRNS", trns));
  }
  parts.push(chunk("IDAT", Buffer.concat(compressed)), chunk("IEND", Buffer.alloc(0)));
  return Buffer.concat(parts);
}
