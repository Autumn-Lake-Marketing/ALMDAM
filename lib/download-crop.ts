/**
 * Explicit crop for a shaped download. Pure. Never accepts a Cloudinary transform string.
 * A crop is x, y, width, and height in source pixels, or the same four values as
 * fractions of the source (0–1). It must sit inside the photo and match the shape.
 */

export type PixelCrop = { x: number; y: number; w: number; h: number };

/** Relative mismatch allowed between the crop and the shape, plus a 2px slack. */
export const CROP_ASPECT_TOLERANCE = 0.02;

const ASPECT_RE = /^[1-9]\d*:[1-9]\d*$/;
const VECTOR_FILE = /\.(pdf|svg|ai|eps|ps)$/i;

export function cropAdjustableFile(mime: string, filename?: string | null): boolean {
  const base = mime.toLowerCase().split(";")[0]?.trim() ?? "";
  if (base === "application/pdf" || base === "image/svg+xml") return false;
  if (VECTOR_FILE.test(filename ?? "")) return false;
  return base.startsWith("image/");
}

/** Aspect a size will crop to. Null means the whole image is kept. */
export function deliveryAspect(preset: {
  format: string;
  crop_aspect?: string | null;
  transform?: string | null;
}): string | null {
  if (preset.format === "original") return null;
  const stored = preset.crop_aspect?.trim() ?? "";
  if (stored && ASPECT_RE.test(stored)) return stored;
  const match = preset.transform?.match(/ar_(\d+:\d+)/);
  return match?.[1] && ASPECT_RE.test(match[1]) ? match[1] : null;
}

export function aspectRatio(aspect: string | null | undefined): number | null {
  if (!aspect || !ASPECT_RE.test(aspect)) return null;
  const [width, height] = aspect.split(":").map(Number);
  if (!width || !height) return null;
  return width / height;
}

function matchesAspect(width: number, height: number, ratio: number): boolean {
  if (width < 1 || height < 1) return false;
  const got = width / height;
  if (Math.abs(got - ratio) / ratio <= CROP_ASPECT_TOLERANCE) return true;
  if (Math.abs(width - height * ratio) <= 2) return true;
  if (Math.abs(height - width / ratio) <= 2) return true;
  return false;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Largest centered rectangle of `aspect` that fits in the photo. */
export function largestCrop(sourceWidth: number, sourceHeight: number, aspect: string): PixelCrop | null {
  const ratio = aspectRatio(aspect);
  if (!ratio || !Number.isInteger(sourceWidth) || !Number.isInteger(sourceHeight)) return null;
  if (sourceWidth < 1 || sourceHeight < 1 || sourceWidth > 30000 || sourceHeight > 30000) return null;
  let w: number;
  let h: number;
  if (sourceWidth / sourceHeight > ratio) {
    h = sourceHeight;
    w = Math.round(h * ratio);
  } else {
    w = sourceWidth;
    h = Math.round(w / ratio);
  }
  w = clamp(w, 1, sourceWidth);
  h = clamp(h, 1, sourceHeight);
  if (!matchesAspect(w, h, ratio)) {
    if (w / h > ratio) w = clamp(Math.round(h * ratio), 1, sourceWidth);
    else h = clamp(Math.round(w / ratio), 1, sourceHeight);
  }
  if (!matchesAspect(w, h, ratio)) return null;
  const x = clamp(Math.round((sourceWidth - w) / 2), 0, sourceWidth - w);
  const y = clamp(Math.round((sourceHeight - h) / 2), 0, sourceHeight - h);
  return { x, y, w, h };
}

/**
 * A tighter frame. `scale` is 1 for the largest crop and smaller for a tighter one.
 * The center stays put, then the frame is pushed back inside the photo.
 */
export function cropAtScale(
  sourceWidth: number,
  sourceHeight: number,
  aspect: string,
  scale: number,
  centerX: number,
  centerY: number,
): PixelCrop | null {
  const max = largestCrop(sourceWidth, sourceHeight, aspect);
  const ratio = aspectRatio(aspect);
  if (!max || !ratio || !Number.isFinite(scale) || !Number.isFinite(centerX) || !Number.isFinite(centerY)) return null;
  const clamped = clamp(scale, 0.2, 1);
  let w = clamp(Math.round(max.w * clamped), 1, sourceWidth);
  let h = clamp(Math.round(max.h * clamped), 1, sourceHeight);
  if (w / h > ratio) w = clamp(Math.round(h * ratio), 1, sourceWidth);
  else h = clamp(Math.round(w / ratio), 1, sourceHeight);
  if (!matchesAspect(w, h, ratio)) return null;
  const x = clamp(Math.round(centerX - w / 2), 0, sourceWidth - w);
  const y = clamp(Math.round(centerY - h / 2), 0, sourceHeight - h);
  return { x, y, w, h };
}

/** Move a crop by whole pixels. Width and height stay put. */
export function nudgeCrop(
  crop: PixelCrop,
  sourceWidth: number,
  sourceHeight: number,
  dx: number,
  dy: number,
): PixelCrop {
  const x = clamp(Math.round(crop.x + dx), 0, Math.max(0, sourceWidth - crop.w));
  const y = clamp(Math.round(crop.y + dy), 0, Math.max(0, sourceHeight - crop.h));
  return { ...crop, x, y };
}

function emptyCrop(input: unknown): boolean {
  if (input == null || input === "") return true;
  if (typeof input !== "object" || Array.isArray(input)) return false;
  const row = input as Record<string, unknown>;
  return ["x", "y", "w", "h"].every((key) => row[key] == null || String(row[key]).trim() === "");
}

function quadFrom(input: unknown): { ok: true; nums: number[]; raws: string[] } | { ok: false; error: string } | null {
  if (emptyCrop(input)) return null;
  let raws: string[];
  if (typeof input === "string") {
    if (/[a-z]/i.test(input)) return { ok: false, error: "Send the crop as x, y, width, and height." };
    raws = input.split(",").map((part) => part.trim());
  } else if (input && typeof input === "object" && !Array.isArray(input)) {
    const row = input as Record<string, unknown>;
    if ("transform" in row || typeof row.crop === "string") {
      return { ok: false, error: "Send the crop as x, y, width, and height." };
    }
    raws = ["x", "y", "w", "h"].map((key) => (row[key] == null ? "" : String(row[key]).trim()));
  } else {
    return { ok: false, error: "Send the crop as x, y, width, and height." };
  }
  if (raws.length !== 4 || raws.some((part) => part === "")) {
    return { ok: false, error: "Crop needs x, y, width, and height." };
  }
  if (raws.some((part) => !/^\d+(?:\.\d+)?$/.test(part))) {
    return { ok: false, error: "Send the crop as x, y, width, and height." };
  }
  const nums = raws.map(Number);
  if (nums.some((n) => !Number.isFinite(n) || n < 0)) {
    return { ok: false, error: "Send the crop as x, y, width, and height." };
  }
  return { ok: true, nums, raws };
}

function toPixels(
  nums: number[],
  raws: string[],
  sourceWidth: number,
  sourceHeight: number,
): PixelCrop | null {
  const fraction =
    nums.every((n) => n <= 1) && (nums.some((n) => !Number.isInteger(n)) || raws.some((raw) => raw.includes(".")));
  const x = fraction ? nums[0] * sourceWidth : nums[0];
  const y = fraction ? nums[1] * sourceHeight : nums[1];
  const w = fraction ? nums[2] * sourceWidth : nums[2];
  const h = fraction ? nums[3] * sourceHeight : nums[3];
  const X = Math.round(x);
  const Y = Math.round(y);
  let W = Math.round(w);
  let H = Math.round(h);
  if (W < 1 || H < 1 || X < 0 || Y < 0) return null;
  if (X > 30000 || Y > 30000 || W > 30000 || H > 30000) return null;
  if (X + W > sourceWidth) {
    if (X + W > sourceWidth + 1) return null;
    W = sourceWidth - X;
  }
  if (Y + H > sourceHeight) {
    if (Y + H > sourceHeight + 1) return null;
    H = sourceHeight - Y;
  }
  if (W < 1 || H < 1) return null;
  return { x: X, y: Y, w: W, h: H };
}

/**
 * Validate a crop for one size. No crop means keep automatic placement.
 * Fractions are values in 0–1 with a decimal. Whole numbers are source pixels.
 */
export function parseCropRectangle(
  input: unknown,
  source: { width: number | null; height: number | null },
  aspect: string | null,
): { ok: true; crop: PixelCrop | null } | { ok: false; error: string } {
  const quad = quadFrom(input);
  if (quad == null) return { ok: true, crop: null };
  if (!quad.ok) return quad;
  if (!aspect || !aspectRatio(aspect)) return { ok: false, error: "This size does not use a crop." };
  const width = source.width;
  const height = source.height;
  if (width == null || height == null || width < 1 || height < 1) {
    return { ok: false, error: "This photo has no size on file, so a crop cannot be applied." };
  }
  const crop = toPixels(quad.nums, quad.raws, width, height);
  if (!crop) return { ok: false, error: "That crop sits outside the photo." };
  const ratio = aspectRatio(aspect);
  if (!ratio || !matchesAspect(crop.w, crop.h, ratio)) {
    return { ok: false, error: "That crop does not match this shape." };
  }
  return { ok: true, crop };
}

/** `c_crop` token. Digits only, so a caller cannot sneak in a transform. */
export function explicitCropToken(crop: PixelCrop): string | null {
  const values = [crop.x, crop.y, crop.w, crop.h];
  if (!values.every((n) => Number.isInteger(n) && n >= 0 && n <= 30000)) return null;
  if (crop.w < 1 || crop.h < 1) return null;
  return `c_crop,x_${crop.x},y_${crop.y},w_${crop.w},h_${crop.h}`;
}

/**
 * Put `c_crop` first and keep the resize cap. Replaces an automatic fill or pad.
 * Returns null when the crop is not a safe pixel rectangle.
 */
export function placeExplicitCrop(parts: readonly string[], crop: PixelCrop): string[] | null {
  const token = explicitCropToken(crop);
  if (!token) return null;
  if (parts.length > 0 && /^c_(?:fill|lfill|pad|crop),/.test(parts[0])) {
    return [token, ...parts.slice(1)];
  }
  // Graphics cap first and pad second (lib/download-presets.ts orderAspectAndCap): the explicit
  // crop replaces that pad the same way.
  if (parts.length > 1 && parts[0].startsWith("c_limit,") && /^c_pad,b_white,ar_/.test(parts[1])) {
    return [token, parts[0], ...parts.slice(2)];
  }
  return [token, ...parts];
}
