"use client";

import { useEffect, useRef, useState } from "react";
import { alphaBounds, scaleBox, trimsSomething, type PixelBox } from "@/lib/alpha-trim";

/** Pixels read to find the logo's box; bigger pictures are measured on a smaller copy (1 px margin). */
const MEASURE_MAX_PIXELS = 4_000_000;

type Shown = { src: string; box: PixelBox | null } | { src: string; failed: true };

/**
 * A see-through logo (PNG, WebP, GIF) shown without its empty clear margins, so the logo fills the
 * box (decisions of Oct 25, 2026, item 8). Display only: the picture is drawn on a canvas from the
 * same signed URL, cropped to the box holding every pixel that is not fully clear (lib/alpha-trim.ts),
 * and fitted keeping its shape. Downloads and stored files are untouched. If the picture cannot be
 * read (no CORS), it is shown as a plain image instead.
 */
export function TrimmedLogo({
  src,
  alt,
  className,
  canvasClassName = "block h-full w-full object-contain",
  onAspect,
}: {
  /** Finished, server-signed URL (a `MediaUrls` variant). */
  src: string;
  alt: string;
  /** The box: give it a size (h-full w-full, h-16 w-full, ...). */
  className?: string;
  canvasClassName?: string;
  /** Called with the shape (width / height) of what is drawn: the logo's box, or the whole picture. */
  onAspect?: (aspect: number) => void;
}) {
  const onAspectRef = useRef(onAspect);
  useEffect(() => {
    onAspectRef.current = onAspect;
  });
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [shown, setShown] = useState<Shown | null>(null);

  useEffect(() => {
    if (!src) return;
    let cancelled = false;
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.decoding = "async";
    img.onload = () => {
      if (cancelled) return;
      const canvas = canvasRef.current;
      const w = img.naturalWidth;
      const h = img.naturalHeight;
      if (!canvas || w <= 0 || h <= 0) return;
      let box: PixelBox | null = null;
      try {
        const scale = Math.max(1, Math.sqrt((w * h) / MEASURE_MAX_PIXELS));
        const mw = Math.max(1, Math.round(w / scale));
        const mh = Math.max(1, Math.round(h / scale));
        const measure = document.createElement("canvas");
        measure.width = mw;
        measure.height = mh;
        const mctx = measure.getContext("2d", { willReadFrequently: true });
        if (!mctx) throw new Error("no canvas");
        mctx.drawImage(img, 0, 0, mw, mh);
        const found = alphaBounds(mctx.getImageData(0, 0, mw, mh).data, mw, mh);
        box = found ? (scale === 1 ? found : scaleBox(found, w / mw, w, h)) : null;
      } catch {
        // A picture without CORS taints the canvas: show it whole.
        setShown({ src, failed: true });
        onAspectRef.current?.(w / h);
        return;
      }
      const crop = trimsSomething(box, w, h) ? box : { x: 0, y: 0, width: w, height: h };
      canvas.width = crop.width;
      canvas.height = crop.height;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      ctx.clearRect(0, 0, crop.width, crop.height);
      ctx.drawImage(img, crop.x, crop.y, crop.width, crop.height, 0, 0, crop.width, crop.height);
      setShown({ src, box: crop });
      onAspectRef.current?.(crop.width / crop.height);
    };
    img.onerror = () => {
      if (!cancelled) setShown({ src, failed: true });
    };
    img.src = src;
    return () => {
      cancelled = true;
    };
  }, [src]);

  const current = shown && shown.src === src ? shown : null;
  const failed = current !== null && "failed" in current;
  return (
    <span className={`relative flex items-center justify-center ${current ? "" : "asset-skeleton"} ${className ?? ""}`}>
      {failed ? (
        // eslint-disable-next-line @next/next/no-img-element -- signed preview that could not be read for trimming
        <img src={src} alt={alt} className={canvasClassName} />
      ) : null}
      {/* Always mounted, so a new src can draw into it after a fallback. */}
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={alt}
        hidden={failed}
        data-trimmed={current && !failed && current.box ? `${current.box.width}x${current.box.height}` : undefined}
        className={`${canvasClassName} ${current ? "" : "invisible"}`}
      />
    </span>
  );
}
