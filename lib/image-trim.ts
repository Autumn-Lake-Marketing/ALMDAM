/**
 * `e_trim` as Cloudinary does it: ImageMagick's trim with a fuzz of `tolerance` % (default 10).
 * Pure: works on 8-bit RGBA pixels and returns the box to keep.
 *
 * A pixel is background when it matches a corner within the fuzz, the way ImageMagick compares
 * colours with transparency: the alpha difference must be within the fuzz, and the colour
 * difference counts in proportion to how opaque both pixels are (two nearly clear pixels match
 * whatever their colour). The left and top edges compare with the top-left corner, the right edge
 * with the top-right corner, and the bottom edge with the bottom-left corner.
 */

export type TrimBox = { left: number; top: number; width: number; height: number };

/** Cloudinary's default `e_trim` tolerance, in % of full scale. */
export const TRIM_TOLERANCE = 10;

export function trimBox(data: Uint8Array, width: number, height: number, tolerance = TRIM_TOLERANCE): TrimBox | null {
  if (width < 1 || height < 1 || data.length < width * height * 4) return null;
  const fuzz = Math.max((tolerance / 100) * 255, Math.SQRT1_2) ** 2;
  const corner = (x: number, y: number) => data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4);
  const topLeft = corner(0, 0);
  const topRight = corner(width - 1, 0);
  const bottomLeft = corner(0, height - 1);
  const differs = (at: number, target: Uint8Array) => {
    const alpha = data[at + 3] - target[3];
    let distance = alpha * alpha;
    if (distance > fuzz) return true;
    const scale = (data[at + 3] / 255) * (target[3] / 255);
    if (scale <= 1e-12) return false;
    distance *= 3;
    const limit = fuzz * 3;
    for (let channel = 0; channel < 3; channel++) {
      const d = data[at + channel] - target[channel];
      distance += scale * d * d;
      if (distance > limit) return true;
    }
    return false;
  };
  const column = (x: number, target: Uint8Array) => {
    for (let y = 0; y < height; y++) if (differs((y * width + x) * 4, target)) return true;
    return false;
  };
  const row = (y: number, target: Uint8Array) => {
    for (let x = 0; x < width; x++) if (differs((y * width + x) * 4, target)) return true;
    return false;
  };
  let left = 0;
  while (left < width && !column(left, topLeft)) left++;
  if (left === width) return null;
  let right = width - 1;
  while (right > 0 && !column(right, topRight)) right--;
  let top = 0;
  while (top < height && !row(top, topLeft)) top++;
  let bottom = height - 1;
  while (bottom > 0 && !row(bottom, bottomLeft)) bottom--;
  if (top === height || right < left || bottom < top) return null;
  return { left, top, width: right - left + 1, height: bottom - top + 1 };
}
