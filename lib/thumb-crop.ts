/** Card thumbnails are a centred 4:3 crop (`almdam_grid`, c_fill 400×300 in lib/cloudinary.ts). */
export const THUMB_ASPECT = 4 / 3;

export type CropBox = { left: number; top: number; width: number; height: number };

/**
 * Where a centred `thumbAspect` crop sits inside the whole picture, as percentages of the picture's
 * box, so the card thumbnail lines up with the large preview when that fades in over it.
 * Wider pictures lose their sides (full height); taller ones lose top and bottom (full width).
 */
export function thumbCropBox(pictureAspect: number, thumbAspect = THUMB_ASPECT): CropBox {
  if (!(pictureAspect > 0) || !(thumbAspect > 0) || !Number.isFinite(pictureAspect)) {
    return { left: 0, top: 0, width: 100, height: 100 };
  }
  if (pictureAspect >= thumbAspect) {
    const width = (thumbAspect / pictureAspect) * 100;
    return { left: (100 - width) / 2, top: 0, width, height: 100 };
  }
  const height = (pictureAspect / thumbAspect) * 100;
  return { left: 0, top: (100 - height) / 2, width: 100, height };
}
