"use client";

import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { cropAtScale, largestCrop, nudgeCrop, type PixelCrop } from "@/lib/download-crop";

export function CropEditor({
  name,
  imageUrl,
  sourceWidth,
  sourceHeight,
  aspect,
  initial,
  checker,
  onUse,
  onReset,
  onClose,
}: {
  name: string;
  imageUrl: string;
  sourceWidth: number;
  sourceHeight: number;
  aspect: string;
  initial: PixelCrop | null;
  checker: boolean;
  onUse: (crop: PixelCrop) => void;
  onReset: () => void;
  onClose: () => void;
}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const start = largestCrop(sourceWidth, sourceHeight, aspect);
  const [crop, setCrop] = useState<PixelCrop | null>(initial ?? start);
  const [scale, setScale] = useState(() => (start && initial ? clampScale(initial.w / start.w) : 1));

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose();
        return;
      }
      if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
      const step = event.shiftKey ? 24 : 8;
      const delta =
        event.key === "ArrowLeft" ? [-step, 0] : event.key === "ArrowRight" ? [step, 0] : event.key === "ArrowUp" ? [0, -step] : event.key === "ArrowDown" ? [0, step] : null;
      if (!delta || !crop) return;
      event.preventDefault();
      setCrop(nudgeCrop(crop, sourceWidth, sourceHeight, delta[0], delta[1]));
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [crop, onClose, sourceHeight, sourceWidth]);

  function zoomTo(next: number) {
    if (!crop) return;
    const frame = cropAtScale(sourceWidth, sourceHeight, aspect, next, crop.x + crop.w / 2, crop.y + crop.h / 2);
    if (!frame) return;
    setScale(next);
    setCrop(frame);
  }

  function drag(event: ReactPointerEvent<HTMLElement>, direction: 1 | -1) {
    if (!crop || !stageRef.current) return;
    const node = event.currentTarget;
    const box = stageRef.current.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) return;
    const origin = crop;
    const startX = event.clientX;
    const startY = event.clientY;
    node.setPointerCapture(event.pointerId);
    function move(ev: PointerEvent) {
      const dx = ((ev.clientX - startX) / box.width) * sourceWidth * direction;
      const dy = ((ev.clientY - startY) / box.height) * sourceHeight * direction;
      setCrop(nudgeCrop(origin, sourceWidth, sourceHeight, Math.round(dx), Math.round(dy)));
    }
    function up(ev: PointerEvent) {
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerup", up);
      node.removeEventListener("pointercancel", up);
      try {
        node.releasePointerCapture(ev.pointerId);
      } catch {
        /* already released */
      }
    }
    node.addEventListener("pointermove", move);
    node.addEventListener("pointerup", up);
    node.addEventListener("pointercancel", up);
  }

  if (!crop || !start) {
    return createPortal(
      <div className="fixed inset-0 z-[90] flex items-center justify-center bg-scrim/50 p-4" role="presentation" onClick={onClose}>
        <div role="dialog" aria-modal="true" className="card w-full max-w-md p-4" onClick={(event) => event.stopPropagation()}>
          <p className="text-sm text-ink">This shape does not fit the photo.</p>
          <button type="button" className="btn btn-secondary mt-3" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    ,
      document.body,
    );
  }

  const zoom = Math.round(((1 - scale) / 0.8) * 100);

  return createPortal(
    <div className="fixed inset-0 z-[90] flex items-end justify-center bg-scrim/50 p-3 sm:items-center" role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="crop-editor-title"
        className="card flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden shadow-pop"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="border-b border-border px-4 py-3">
          <h2 id="crop-editor-title" className="font-semibold text-ink">
            Adjust crop
          </h2>
          <p className="text-sm text-ink-muted">
            {name}. Drag the frame, or drag the photo to move it. Arrow keys nudge.
          </p>
        </div>
        <div className="min-h-0 flex-1 overflow-auto px-4 py-3">
          <div
            ref={stageRef}
            className={`relative mx-auto overflow-hidden touch-none select-none ${checker ? "alm-checker" : "bg-subtle"}`}
            style={{
              aspectRatio: `${sourceWidth} / ${sourceHeight}`,
              width: `min(100%, calc(60vh * ${sourceWidth} / ${sourceHeight}))`,
            }}
            onPointerDown={(event) => drag(event, -1)}
          >
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={imageUrl} alt="" draggable={false} className="pointer-events-none absolute inset-0 h-full w-full object-contain" />
            <div
              role="application"
              tabIndex={0}
              aria-label="Crop frame. Drag to move. Arrow keys nudge."
              className="absolute cursor-grab border-2 border-white shadow-[0_0_0_9999px_rgba(15,23,42,0.45)] active:cursor-grabbing"
              style={{
                left: `${(crop.x / sourceWidth) * 100}%`,
                top: `${(crop.y / sourceHeight) * 100}%`,
                width: `${(crop.w / sourceWidth) * 100}%`,
                height: `${(crop.h / sourceHeight) * 100}%`,
              }}
              onPointerDown={(event) => {
                event.stopPropagation();
                drag(event, 1);
              }}
            />
          </div>
          <label className="mt-3 block text-sm">
            <span className="field-label">Zoom</span>
            <input
              type="range"
              min={0}
              max={100}
              value={zoom}
              aria-valuetext={zoom === 0 ? "Widest crop" : "Tighter crop"}
              className="mt-1 w-full"
              onChange={(event) => zoomTo(1 - (Number(event.target.value) / 100) * 0.8)}
            />
            <span className="text-xs text-ink-muted">Slide right for a tighter crop.</span>
          </label>
        </div>
        <div className="flex flex-wrap gap-2 border-t border-border px-4 py-3">
          <button type="button" className="btn btn-primary" onClick={() => onUse(crop)}>
            Use this crop
          </button>
          <button
            type="button"
            className="btn btn-secondary"
            onClick={() => {
              onReset();
              onClose();
            }}
          >
            Reset to automatic
          </button>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function clampScale(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.min(1, Math.max(0.2, value));
}
