"use client";

import {
  initialReduceAttempt,
  nextReduceAttempt,
  REDUCE_MAX_ATTEMPTS,
  REDUCED_MAX_PIXELS,
  REDUCED_TARGET_BYTES,
  reducedFilename,
  reducedMime,
  type ReduceAttempt,
} from "@/lib/large-upload";

export type ReducedImage = {
  file: File;
  sourceWidth: number;
  sourceHeight: number;
  hasAlpha: boolean;
};

let webpSupport: boolean | null = null;

/** Whether this browser (page or worker) can write WebP. Remembered after the first check. */
async function canEncodeWebp(): Promise<boolean> {
  if (webpSupport != null) return webpSupport;
  try {
    if (typeof document !== "undefined") {
      const canvas = document.createElement("canvas");
      canvas.width = 1;
      canvas.height = 1;
      webpSupport = canvas.toDataURL("image/webp").startsWith("data:image/webp");
    } else if (typeof OffscreenCanvas !== "undefined") {
      // In a worker (no document): a 1 × 1 WebP comes back as WebP only when it can be written.
      const canvas = new OffscreenCanvas(1, 1);
      canvas.getContext("2d");
      webpSupport = (await canvas.convertToBlob({ type: "image/webp" })).type === "image/webp";
    } else {
      webpSupport = false;
    }
  } catch {
    webpSupport = false;
  }
  return webpSupport;
}

type Surface = { canvas: OffscreenCanvas | HTMLCanvasElement; ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D };

function surface(width: number, height: number): Surface | null {
  if (typeof OffscreenCanvas !== "undefined") {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext("2d");
    return ctx ? { canvas, ctx } : null;
  }
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  return ctx ? { canvas, ctx } : null;
}

async function toBlob(canvas: OffscreenCanvas | HTMLCanvasElement, mime: string, quality: number): Promise<Blob | null> {
  if ("convertToBlob" in canvas) {
    try {
      return await canvas.convertToBlob({ type: mime, quality });
    } catch {
      return null;
    }
  }
  return new Promise((resolve) => (canvas as HTMLCanvasElement).toBlob(resolve, mime, quality));
}

/** True when any pixel of a small sample is see-through. */
function sampleHasAlpha(bitmap: ImageBitmap): boolean {
  const scale = Math.min(1, 256 / Math.max(bitmap.width, bitmap.height));
  const w = Math.max(1, Math.round(bitmap.width * scale));
  const h = Math.max(1, Math.round(bitmap.height * scale));
  const s = surface(w, h);
  if (!s) return false;
  s.ctx.drawImage(bitmap, 0, 0, w, h);
  const data = s.ctx.getImageData(0, 0, w, h).data;
  for (let i = 3; i < data.length; i += 4) if (data[i] < 255) return true;
  return false;
}

async function encode(bitmap: ImageBitmap, attempt: ReduceAttempt, mime: string): Promise<Blob | null> {
  const s = surface(attempt.width, attempt.height);
  if (!s) return null;
  s.ctx.imageSmoothingEnabled = true;
  s.ctx.imageSmoothingQuality = "high";
  s.ctx.drawImage(bitmap, 0, 0, attempt.width, attempt.height);
  return toBlob(s.canvas, mime, attempt.quality);
}

/**
 * A copy of a big photo that fits under the Cloudinary limit, as large as it can be. Photos
 * become JPEG; pictures with see-through areas become WebP (PNG where WebP can't be made).
 * Null when the browser can't read the picture or can't get it small enough; the caller then
 * keeps only the original.
 */
export async function reduceImage(file: File): Promise<ReducedImage | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  try {
    const mayHaveAlpha = !/^image\/(jpe?g|pjpeg|bmp)$/i.test(file.type);
    const hasAlpha = mayHaveAlpha && sampleHasAlpha(bitmap);
    const mime = reducedMime(hasAlpha, await canEncodeWebp());
    let attempt = initialReduceAttempt(bitmap.width, bitmap.height, REDUCED_MAX_PIXELS, file.size);
    for (let n = 0; attempt && n < REDUCE_MAX_ATTEMPTS; n++) {
      const blob = await encode(bitmap, attempt, mime);
      if (!blob) {
        // The canvas was too big for this browser: try smaller.
        attempt = nextReduceAttempt(attempt, REDUCED_TARGET_BYTES * 2);
        continue;
      }
      if (blob.size <= REDUCED_TARGET_BYTES) {
        return {
          file: new File([blob], reducedFilename(file.name, mime), { type: mime, lastModified: file.lastModified }),
          sourceWidth: bitmap.width,
          sourceHeight: bitmap.height,
          hasAlpha,
        };
      }
      attempt = nextReduceAttempt(attempt, blob.size);
    }
    return null;
  } finally {
    bitmap.close();
  }
}
