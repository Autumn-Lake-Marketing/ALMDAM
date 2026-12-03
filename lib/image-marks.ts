import "server-only";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createCanvas, GlobalFonts, loadImage, type Canvas, type Image, type SKRSContext2D } from "@napi-rs/canvas";
import type { TransformStep } from "./image-ops";
import {
  ARIAL_ASCENT,
  ARIAL_DESCENT,
  boundsSize,
  inkBounds,
  measuredPlainBox,
  outlinedLayerRect,
  rotatedBox,
  tileGrowth,
  tileOrigins,
} from "./image-text-layout";

/**
 * Marks the engine draws over a picture. They mirror the Cloudinary layers in
 * lib/watermark-mark.ts and lib/cloudinary.ts:
 * - text layers, one per `l_text`, made into their own picture cut to the ink and laid over the
 *   image exactly as Cloudinary does (lib/image-text-layout.ts): the readable marks are a white
 *   outlined copy under the dark text, each placed by its own box, each at its own opacity. A
 *   placed layer is returned as its own picture (lib/image-engine.ts lays it on, growing the image
 *   when it reaches past it); a tiled one is drawn over the whole picture;
 * - the tiled tree: tilted, repeated, its width a share of the picture width, white or the colour
 *   `e_colorize:100,co_rgb` gives it (the grey protected mark, Oct 27, 2026, item 9).
 * Arial is not on the server; Liberation Sans Bold (OFL, public/brand/fonts) has Arial's metrics,
 * so text comes out the same size and in the same place.
 */

type TextLayer = Extract<TransformStep, { op: "text" }>;
type LogoTile = Extract<TransformStep, { op: "logo-tile" }>;

const FONT_FAMILY = "AlmdamArialMetric";

const PUBLIC = join(process.cwd(), "public");
let fontReady = false;
let tree: Promise<Image> | null = null;

function ensureFont(): void {
  if (fontReady) return;
  GlobalFonts.registerFromPath(join(PUBLIC, "brand/fonts/liberation-sans-700.ttf"), FONT_FAMILY);
  fontReady = true;
}

function treeImage(): Promise<Image> {
  tree ??= loadImage(readFileSync(join(PUBLIC, "brand/watermark-tree.png")));
  return tree;
}

/** The letters drawn once on a clear canvas with room on every side, with or without the outline. */
function drawLetters(layer: TextLayer, withOutline: boolean): Canvas {
  const font = `${layer.bold ? "bold " : ""}${layer.size}px ${FONT_FAMILY}`;
  const probe = createCanvas(1, 1).getContext("2d");
  probe.font = font;
  const advance = probe.measureText(layer.text).width;
  const margin = Math.ceil(layer.size / 2) + layer.outline + 2;
  const ascent = Math.ceil(layer.size * ARIAL_ASCENT);
  const canvas = createCanvas(Math.ceil(advance) + margin * 2, ascent + Math.ceil(layer.size * ARIAL_DESCENT) + margin * 2);
  const ctx = canvas.getContext("2d");
  ctx.font = font;
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = `#${layer.color}`;
  if (withOutline && layer.outline > 0) {
    // `e_outline:outer:<px>:0`: the letters grown by <px> on every side, hard-edged.
    ctx.lineJoin = "round";
    ctx.lineWidth = layer.outline * 2;
    ctx.strokeStyle = `#${layer.color}`;
    ctx.strokeText(layer.text, margin, margin + ascent);
  }
  ctx.fillText(layer.text, margin, margin + ascent);
  return canvas;
}

function inkOf(canvas: Canvas) {
  return inkBounds(canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height);
}

/**
 * The layer's own picture, made the way Cloudinary makes it (lib/image-text-layout.ts): the
 * letters cut to their ink (the app's fixed marks fitted to Cloudinary's measured box), turned by
 * `a_` into the turned box, then grown by the outline plus one clear pixel. At full strength on a
 * clear background; the caller applies the opacity.
 */
function textLayerCanvas(layer: TextLayer): Canvas {
  const plainDrawn = drawLetters(layer, false);
  const ink = inkOf(plainDrawn);
  if (!ink) return createCanvas(1, 1);
  const own = boundsSize(ink);
  const box = measuredPlainBox(layer.text, layer.size, layer.bold) ?? own;
  const plain = layer.angle ? rotatedBox(box, layer.angle) : box;
  // Maps the drawn letters onto the plain picture: ink box centre to picture centre, fitted to
  // the box, turned.
  const place = (ctx: SKRSContext2D) => {
    ctx.translate(plain.width / 2, plain.height / 2);
    ctx.rotate((layer.angle * Math.PI) / 180);
    ctx.scale(box.width / own.width, box.height / own.height);
    ctx.translate(-(ink.left + own.width / 2), -(ink.top + own.height / 2));
  };
  let turnedInk = { left: 0, top: 0, right: plain.width - 1, bottom: plain.height - 1 };
  if (layer.angle && layer.outline > 0) {
    // Where the turned letters' ink sits in the turned box: the outline grows from there.
    const room = layer.outline + 2;
    const probe = createCanvas(plain.width + room * 2, plain.height + room * 2);
    const ctx = probe.getContext("2d");
    ctx.translate(room, room);
    place(ctx);
    ctx.drawImage(plainDrawn, 0, 0);
    const found = inkOf(probe);
    if (found) turnedInk = { left: found.left - room, top: found.top - room, right: found.right - room, bottom: found.bottom - room };
  }
  const rect = outlinedLayerRect(plain, turnedInk, layer.outline);
  const picture = createCanvas(rect.width, rect.height);
  const ctx = picture.getContext("2d");
  ctx.translate(-rect.left, -rect.top);
  place(ctx);
  ctx.drawImage(layer.outline > 0 ? drawLetters(layer, true) : plainDrawn, 0, 0);
  return picture;
}

/** A placed (not tiled) text layer as a PNG at its opacity, and its size. */
export function renderTextLayer(layer: TextLayer): { png: Buffer; width: number; height: number } {
  ensureFont();
  const picture = textLayerCanvas(layer);
  const out = createCanvas(picture.width, picture.height);
  const ctx = out.getContext("2d");
  ctx.globalAlpha = layer.opacity / 100;
  ctx.drawImage(picture, 0, 0);
  return { png: out.toBuffer("image/png"), width: picture.width, height: picture.height };
}

/** A tiled text layer: its (turned) picture repeated edge to edge from the top-left corner. */
function drawTiledText(ctx: SKRSContext2D, width: number, height: number, tile: Canvas, layer: TextLayer): void {
  ctx.globalAlpha = layer.opacity / 100;
  for (const at of tileOrigins({ width, height }, tile)) ctx.drawImage(tile, at.left, at.top);
  ctx.globalAlpha = 1;
}

/**
 * The tree overlay as Cloudinary holds it (the Core file `watermarkOverlayId()` names): a
 * 4500 × 4500 square with the tree inset, 376 px clear at the sides and 247 px at the top and
 * bottom. public/brand/watermark-tree.png is the same tree cut to its ink (479 × 512, the same
 * shape as the 3748 × 4006 ink box), so the engine draws it into that box of a square tile.
 */
export const TREE_OVERLAY = { width: 4500, height: 4500, ink: { left: 376, top: 247, width: 3748, height: 4006 } } as const;

/**
 * Width of one tree tile before it is turned: Cloudinary cuts `fl_relative,w_0.14` of the
 * picture's width down to a whole pixel (513 px wide at 14 % is 71, not 72), measured Nov 15,
 * 2026 from the tile step on 1137, 1200, 1600, 513, and 480 px pictures. Rounding drifted the
 * trees a pixel per tile on widths that do not divide evenly. The height still rounds.
 */
export function treeTileWidth(pictureWidth: number, widthPercent: number): number {
  return Math.max(1, Math.floor((pictureWidth * widthPercent) / 100 + 1e-9));
}

/**
 * The tiled tree, as Cloudinary tiles an image overlay: the overlay (the padded square, see
 * {@link TREE_OVERLAY}) scaled to its share of the picture's width (`fl_relative,w_0.10`, cut to
 * a whole pixel), turned
 * by `a_` into its turned box (to the nearest pixel, like a turned text layer), and repeated edge
 * to edge from the top-left corner. `x_` and `y_` move only the first tile Cloudinary uses to decide
 * whether the picture grows (lib/image-text-layout.ts tileGrowth); they never move the tiles.
 */
/** The tree tile's size for a picture `pictureWidth` wide: before turning, and turned. */
function logoTileSize(pictureWidth: number, mark: LogoTile) {
  const width = treeTileWidth(pictureWidth, mark.widthPercent);
  const height = Math.max(1, Math.round((width * TREE_OVERLAY.height) / TREE_OVERLAY.width));
  return { width, height, turned: rotatedBox({ width, height }, mark.angle) };
}

async function logoTile(pictureWidth: number, mark: LogoTile): Promise<Canvas> {
  const image = await treeImage();
  const { width: tileWidth, height: tileHeight, turned } = logoTileSize(pictureWidth, mark);
  const scale = tileWidth / TREE_OVERLAY.width;
  const tile = createCanvas(turned.width, turned.height);
  const tileCtx = tile.getContext("2d");
  tileCtx.translate(turned.width / 2, turned.height / 2);
  tileCtx.rotate((mark.angle * Math.PI) / 180);
  const ink = TREE_OVERLAY.ink;
  tileCtx.drawImage(image, -tileWidth / 2 + ink.left * scale, -tileHeight / 2 + ink.top * (tileHeight / TREE_OVERLAY.height), ink.width * scale, ink.height * (tileHeight / TREE_OVERLAY.height));
  if (mark.color) {
    // `e_colorize:100,co_rgb:<hex>`: every pixel of the tree takes the colour; its alpha stays.
    tileCtx.setTransform(1, 0, 0, 1, 0, 0);
    tileCtx.globalCompositeOperation = "source-in";
    tileCtx.fillStyle = `#${mark.color}`;
    tileCtx.fillRect(0, 0, turned.width, turned.height);
    tileCtx.globalCompositeOperation = "source-over";
  }
  return tile;
}

export type TiledMark = {
  /**
   * Transparent PNG of the (grown) picture's size with the tiles drawn on it; null when the grown
   * picture would be over `maxPixels` (checked before the tree tile or the canvas is drawn; a text
   * tile, at most a few hundred pixels, is drawn first to learn its size).
   */
  png: Buffer | null;
  /** Clear pixels the picture gains on each side first (lib/image-text-layout.ts tileGrowth). */
  grow: { left: number; top: number; right: number; bottom: number };
};

/**
 * A tiled mark (tiled text or the tree) for a `width` × `height` picture. The tree's size is a
 * share of this width. When the first tile (centred, moved by the layer's `x_` / `y_`) reaches
 * past the picture, the picture grows to hold it first (`grow`), as on Cloudinary, and the tiles
 * are drawn over the grown picture from its top-left corner.
 */
export async function renderTiledMark(
  width: number,
  height: number,
  mark: TextLayer | LogoTile,
  maxPixels = Number.POSITIVE_INFINITY,
): Promise<TiledMark> {
  ensureFont();
  let tile: Canvas | null = null;
  let size: { width: number; height: number };
  if (mark.op === "text") {
    tile = textLayerCanvas(mark);
    size = { width: tile.width, height: tile.height };
  } else {
    size = logoTileSize(width, mark).turned;
  }
  const grow = tileGrowth({ width, height }, size, { x: mark.x, y: mark.y });
  const outWidth = width + grow.left + grow.right;
  const outHeight = height + grow.top + grow.bottom;
  if (outWidth * outHeight > maxPixels) return { png: null, grow };
  tile ??= await logoTile(width, mark as LogoTile);
  const canvas = createCanvas(outWidth, outHeight);
  const ctx = canvas.getContext("2d");
  if (mark.op === "text") drawTiledText(ctx, outWidth, outHeight, tile, mark);
  else {
    ctx.globalAlpha = mark.opacity / 100;
    for (const at of tileOrigins({ width: outWidth, height: outHeight }, tile)) ctx.drawImage(tile, at.left, at.top);
    ctx.globalAlpha = 1;
  }
  return { png: await canvas.encode("png"), grow };
}
