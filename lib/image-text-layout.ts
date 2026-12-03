/**
 * Where a Cloudinary `l_text` layer goes, as plain numbers, so the engine's watermarks land where
 * Cloudinary's do. Pure: the only measured input is where the drawn letters' ink is.
 *
 * Cloudinary makes a text layer into its own picture first, cut tight to the ink (the letters
 * themselves, not the font's line box or advance: "Autumn Lake" in Arial Bold 42 is 265 × 30), and
 * with an `e_outline` the outlined letters plus one clear pixel on every side (287 × 52 with a
 * 10 px outline). Then it lays that picture over the image like any overlay: `g_south_east,x_24,
 * y_24` puts the layer's bottom-right corner 24 px in from the image's; `g_center` centres it. A
 * layer that reaches past the image makes the image bigger (the area it adds is clear, white in a
 * JPEG): the guest mark on a 400 × 300 grid tile comes back 1102 × 300. A tiled layer is turned by
 * `a_` first and repeated edge to edge from the top-left corner. Measured on Cloudinary's delivery,
 * October 2026.
 *
 * The marks ask for Arial Bold. The engine draws Liberation Sans Bold, which has Arial's metrics
 * (the same advance widths, ascent, and descent), so the ink boxes come out within a pixel.
 */

import type { MarkGravity } from "./image-ops";

/** Arial's (and Liberation Sans') ascent and descent, in ems: 1854 and 434 of 2048 units. */
export const ARIAL_ASCENT = 1854 / 2048;
export const ARIAL_DESCENT = 434 / 2048;

/** Clear pixels Cloudinary leaves round an outlined layer's ink. */
export const OUTLINE_LAYER_PADDING = 1;

/** Inclusive pixel bounds of the ink on a drawing canvas. */
export type InkBounds = { left: number; top: number; right: number; bottom: number };

export type Rect = { left: number; top: number; width: number; height: number };

/**
 * Cloudinary's plain (no outline, not turned) layer pictures for the text the app always sends
 * (lib/watermark-mark.ts: the guest preview mark, and the default "Autumn Lake" corner and
 * full-cover marks), measured on its delivery in October 2026. Liberation Sans has Arial's
 * advance widths but not quite its letter shapes (its en dash is 5 px narrower at 80 px), so the
 * engine's own ink box can be a few pixels off; for these the engine fits its letters to
 * Cloudinary's box, so a mark that grows the picture (the guest mark on a grid tile) grows it by
 * exactly as much. Other text uses the engine's own ink box.
 */
const MEASURED_PLAIN_BOXES: Record<string, { width: number; height: number }> = {
  [layerKey("Autumn Lake – Preview only", 80, true)]: { width: 1080, height: 76 },
  [layerKey("Autumn Lake – Preview only", 72, true)]: { width: 975, height: 67 },
  [layerKey("Autumn Lake", 42, true)]: { width: 265, height: 30 },
  [layerKey("Autumn Lake", 36, true)]: { width: 227, height: 26 },
  [layerKey("Autumn Lake", 72, true)]: { width: 454, height: 53 },
  [layerKey("Autumn Lake", 64, true)]: { width: 404, height: 47 },
  // The protected mark's two smaller tiled shades (lib/cloudinary.ts WATERMARK_TEXT_SHADES),
  // measured Nov 15, 2026 from the tile step of each layer tiled flat (290 × 35, 215 × 25) and
  // turned -30° (269 × 175, 199 × 129). The engine's own ink was 289 × 34 and 215 × 24, so its
  // tiles drifted a pixel or two per tile off Cloudinary's grid.
  [layerKey("Autumn Lake", 46, true)]: { width: 290, height: 35 },
  [layerKey("Autumn Lake", 34, true)]: { width: 215, height: 25 },
};

function layerKey(text: string, size: number, bold: boolean): string {
  return `${bold ? "b" : "r"}|${size}|${text}`;
}

/** Cloudinary's measured plain ink box for this text, or null (then the drawn ink decides). */
export function measuredPlainBox(text: string, size: number, bold: boolean): { width: number; height: number } | null {
  return MEASURED_PLAIN_BOXES[layerKey(text, size, bold)] ?? null;
}

/** Size of the box of an inclusive ink bounds. */
export function boundsSize(ink: InkBounds): { width: number; height: number } {
  return { width: ink.right - ink.left + 1, height: ink.bottom - ink.top + 1 };
}

/**
 * The layer picture, given the text's plain picture (`plain`: its ink box, or its turned box when
 * `a_` turns it) and where the letters' ink sits in it, grown by `outline` the way `e_outline`
 * grows a layer: the ink spreads `outline` px on every side and the picture becomes the union of
 * the old picture and that ink plus one clear pixel. Measured: "Autumn Lake" Arial Bold 42 is
 * 265 × 30 plain, 287 × 52 with a 10 px outline; turned -30° at 72 px it is 420 × 273 plain and
 * 421 × 278, 426 × 283, 441 × 297 with 5, 10, and 20 px outlines. Coordinates are the plain
 * picture's; `left`/`top` go negative when the outline reaches past it.
 */
export function outlinedLayerRect(plain: { width: number; height: number }, ink: InkBounds | null, outline: number): Rect {
  if (!ink || outline <= 0) return { left: 0, top: 0, width: plain.width, height: plain.height };
  const grow = outline + OUTLINE_LAYER_PADDING;
  const left = Math.min(0, ink.left - grow);
  const top = Math.min(0, ink.top - grow);
  const right = Math.max(plain.width - 1, ink.right + grow);
  const bottom = Math.max(plain.height - 1, ink.bottom + grow);
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}

/** Inclusive bounds of every pixel whose alpha is above zero in RGBA `data`, or null. */
export function inkBounds(data: Uint8Array | Uint8ClampedArray, width: number, height: number): InkBounds | null {
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    const row = y * width * 4;
    for (let x = 0; x < width; x++) {
      if (data[row + x * 4 + 3] === 0) continue;
      if (x < left) left = x;
      if (x > right) right = x;
      if (y < top) top = y;
      if (y > bottom) bottom = y;
    }
  }
  return right < 0 ? null : { left, top, right, bottom };
}

/**
 * How far the image grows on each side so a layer placed at `at` fits, as Cloudinary does (an
 * overlay that reaches past the image enlarges it). Zero on every side when it already fits.
 */
export function layerGrowth(
  canvas: { width: number; height: number },
  box: { width: number; height: number },
  at: { left: number; top: number },
): { left: number; top: number; right: number; bottom: number } {
  return {
    left: Math.max(0, -at.left),
    top: Math.max(0, -at.top),
    right: Math.max(0, at.left + box.width - canvas.width),
    bottom: Math.max(0, at.top + box.height - canvas.height),
  };
}

/** Top-left corner of a layer of `box` on a `canvas`, for a gravity and Cloudinary's x/y offsets. */
export function placeLayer(
  canvas: { width: number; height: number },
  box: { width: number; height: number },
  gravity: MarkGravity,
  x: number,
  y: number,
): { left: number; top: number } {
  if (gravity === "center") {
    return { left: Math.floor((canvas.width - box.width) / 2) + x, top: Math.floor((canvas.height - box.height) / 2) + y };
  }
  const east = gravity === "ne" || gravity === "se";
  const south = gravity === "se" || gravity === "sw";
  return {
    left: east ? canvas.width - box.width - x : x,
    top: south ? canvas.height - box.height - y : y,
  };
}

/**
 * Size of a `box` turned by `degrees`, to the nearest pixel, as Cloudinary sizes a turned layer
 * (404 × 47 turned -30° is 373.4 × 242.7: Cloudinary's layer is 373 × 243).
 */
export function rotatedBox(box: { width: number; height: number }, degrees: number): { width: number; height: number } {
  const radians = (degrees * Math.PI) / 180;
  const cos = Math.abs(Math.cos(radians));
  const sin = Math.abs(Math.sin(radians));
  return {
    width: Math.max(1, Math.round(box.width * cos + box.height * sin)),
    height: Math.max(1, Math.round(box.width * sin + box.height * cos)),
  };
}

/**
 * How a tiled layer grows the picture, as Cloudinary does (measured on its delivery, Nov 16 and
 * Nov 17, 2026). Cloudinary places the layer's first tile like a placed overlay: centred, the two
 * centres worked out as whole pixels (half of each size, rounded down), then moved by the layer's
 * own `x_` / `y_`. Wherever that one tile reaches past the picture, the picture grows to hold it
 * (the new area clear); then the tiles are laid from the grown picture's top-left corner. When
 * the tile stays inside, nothing grows and the offset changes nothing (the tiles start at the
 * top-left corner either way).
 *
 * Measured: a 64 px "Autumn Lake" turned -30° (373 × 243) on a 92 × 87 picture puts it at 140, 78;
 * a 404 × 47 tile on 300 × 40 at 52, 3; a square tile at 16 % of 1200 turned -30° (262 tall) on
 * 1200 × 191 at 0, 36 and on 1200 × 189 at 0, 37. With an offset (the app's tree carries one,
 * `tileJitter`): the 254 px tree tile at 12 % with `y_13` on 1551 × 245 grows it to 1551 × 262 with
 * the picture at the top (it was 254 with the picture 5 px down, and the tagline's tiled share
 * mark came out 8 px short); the 262 px tile with `y_9` on 1200 × 190 puts the picture 27 px down,
 * not 36 (the tagline's restricted mark looked 9 px off); a 273 px tile on 400 × 300 (smaller than
 * the picture) grows it to 307 with `y_20`, to 327 with `y_40`, and to 326, picture 26 px down,
 * with `y_-40`; `x_` does the same sideways. Wide banners and tiny PDF pages are where it shows.
 */
export function tileGrowth(
  canvas: { width: number; height: number },
  tile: { width: number; height: number },
  offset: { x: number; y: number } = { x: 0, y: 0 },
): { left: number; top: number; right: number; bottom: number } {
  const side = (base: number, size: number, shift: number) => {
    const start = Math.floor(base / 2) - Math.floor(size / 2) + shift;
    return [Math.max(0, -start), Math.max(0, start + size - base)] as const;
  };
  const [left, right] = side(canvas.width, tile.width, offset.x);
  const [top, bottom] = side(canvas.height, tile.height, offset.y);
  return { left, top, right, bottom };
}

/** Top-left corners of every tile of a `tile`-sized picture laid edge to edge from (0, 0). */
export function tileOrigins(
  canvas: { width: number; height: number },
  tile: { width: number; height: number },
): { left: number; top: number }[] {
  const out: { left: number; top: number }[] = [];
  for (let top = 0; top < canvas.height; top += tile.height) {
    for (let left = 0; left < canvas.width; left += tile.width) out.push({ left, top });
  }
  return out;
}
