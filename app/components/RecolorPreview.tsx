"use client";

import { useEffect, useRef } from "react";
import { alphaBounds, trimsSomething } from "@/lib/alpha-trim";
import { recolorRgba } from "@/lib/core-recolor";
import { normalizeHex } from "@/lib/svg-tint";

/**
 * Canvas preview of a mono raster recolored to a brand swatch. The empty clear margins around the
 * logo are trimmed for display (`trim`, on by default; lib/alpha-trim.ts), so it fills the box.
 */
export function RecolorPreview({
  src,
  hex,
  alt,
  className,
  canvasClassName,
  trim = true,
}: {
  /** Finished, server-signed URL (a `MediaUrls` variant). */
  src: string;
  hex: string;
  alt: string;
  /** To fit a box, give this the box's size (h-full w-full) and the canvas h-full w-full object-contain. */
  className?: string;
  canvasClassName?: string;
  /** Draw only the box holding the logo's pixels (display only; downloads are untouched). */
  trim?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const color = normalizeHex(hex) || hex;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const img = new Image();
    img.crossOrigin = "anonymous";
    let cancelled = false;
    img.onload = () => {
      if (cancelled) return;
      const max = 1600;
      let w = img.naturalWidth || 1;
      let h = img.naturalHeight || 1;
      if (w > max) {
        h = Math.max(1, Math.round((h * max) / w));
        w = max;
      }
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const recolor = color.toLowerCase() !== "#000000";
      if (!recolor && !trim) return;
      let imageData: ImageData;
      try {
        imageData = ctx.getImageData(0, 0, w, h);
      } catch {
        // Not readable (no CORS): the picture stays as drawn.
        return;
      }
      if (recolor) recolorRgba(imageData.data, color);
      // Every pixel that is not fully clear stays; only the empty margin goes.
      const box = trim ? alphaBounds(imageData.data, w, h) : null;
      if (trimsSomething(box, w, h)) {
        canvas.width = box.width;
        canvas.height = box.height;
        ctx.putImageData(imageData, -box.x, -box.y, box.x, box.y, box.width, box.height);
        canvas.dataset.trimmed = `${box.width}x${box.height}`;
      } else {
        ctx.putImageData(imageData, 0, 0);
        delete canvas.dataset.trimmed;
      }
    };
    img.src = src;
    return () => {
      cancelled = true;
    };
  }, [src, color, trim]);

  return (
    <span className={`relative inline-flex items-center justify-center ${className ?? ""}`}>
      <canvas
        ref={canvasRef}
        aria-label={alt}
        className={canvasClassName ?? "max-h-[24rem] max-w-full object-contain"}
      />
    </span>
  );
}
