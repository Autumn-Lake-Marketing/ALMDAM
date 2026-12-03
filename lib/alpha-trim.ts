/**
 * Trimming the empty, see-through margins around a logo for display (decisions of Oct 25, 2026,
 * item 8). Pure: works on RGBA pixel data, no DOM.
 *
 * Branding PNGs are often an 8000 × 4500 canvas with the logo in the middle third, so a preview box
 * showed mostly nothing. The previews (the Branding studio's stage and layout tiles, the recolor
 * canvas, Expand, and the Library's Branding cards) draw only the box that holds every pixel that is
 * not fully see-through. Any pixel with alpha above 0 counts, so no part of the logo is ever cut.
 * Downloads and stored files are never trimmed: this is only how the picture is shown.
 */

export type PixelBox = { x: number; y: number; width: number; height: number };

/**
 * The smallest box holding every pixel whose alpha is above `threshold` (0 by default: any pixel
 * that is not fully clear), or null when every pixel is clear. `data` is RGBA, row by row.
 */
export function alphaBounds(data: ArrayLike<number>, width: number, height: number, threshold = 0): PixelBox | null {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return null;
  let top = -1;
  for (let y = 0; y < height && top < 0; y += 1) {
    const row = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      if (data[row + x * 4 + 3] > threshold) {
        top = y;
        break;
      }
    }
  }
  if (top < 0) return null;
  let bottom = top;
  for (let y = height - 1; y > top; y -= 1) {
    const row = y * width * 4;
    let hit = false;
    for (let x = 0; x < width; x += 1) {
      if (data[row + x * 4 + 3] > threshold) {
        hit = true;
        break;
      }
    }
    if (hit) {
      bottom = y;
      break;
    }
  }
  let left = width - 1;
  let right = 0;
  for (let y = top; y <= bottom; y += 1) {
    const row = y * width * 4;
    for (let x = 0; x < left; x += 1) {
      if (data[row + x * 4 + 3] > threshold) {
        left = x;
        break;
      }
    }
    for (let x = width - 1; x > right; x -= 1) {
      if (data[row + x * 4 + 3] > threshold) {
        right = x;
        break;
      }
    }
  }
  if (right < left) right = left;
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

/**
 * Scales a box found on a smaller copy back to the full picture, grown by `pad` copy pixels on each
 * side and clamped to the picture, so rounding in the smaller copy never cuts a logo pixel.
 */
export function scaleBox(box: PixelBox, scale: number, fullWidth: number, fullHeight: number, pad = 1): PixelBox {
  const x = Math.max(0, Math.floor((box.x - pad) * scale));
  const y = Math.max(0, Math.floor((box.y - pad) * scale));
  const right = Math.min(fullWidth, Math.ceil((box.x + box.width + pad) * scale));
  const bottom = Math.min(fullHeight, Math.ceil((box.y + box.height + pad) * scale));
  return { x, y, width: Math.max(1, right - x), height: Math.max(1, bottom - y) };
}

/** Whether trimming changes anything (the box is smaller than the picture). */
export function trimsSomething(box: PixelBox | null, width: number, height: number): box is PixelBox {
  return box !== null && (box.x > 0 || box.y > 0 || box.width < width || box.height < height);
}

/** Pictures that can have clear margins worth trimming on screen: PNG, WebP, and GIF. */
export function mayHaveClearMargins(mime: string | null | undefined, filename?: string | null): boolean {
  const m = (mime ?? "").toLowerCase();
  if (m === "image/png" || m === "image/webp" || m === "image/gif") return true;
  return Boolean(filename && /\.(png|webp|gif)$/i.test(filename));
}
