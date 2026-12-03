"use client";

import { useEffect, useRef, useState } from "react";
import { Check, File as FileIcon, FileText, Film, Image as ImageIcon } from "lucide-react";
import { filePercent, type ProgressSlice } from "@/lib/upload-progress-text";

const THUMB_TYPES = /^image\/(jpeg|png|webp|gif|avif)$/;
const THUMB_MAX_BYTES = 25 * 1024 * 1024;
const RELEASE_DELAY_MS = 4000;

/*
 * One object URL per picked file, shared by the strip and the open list, released a few seconds after
 * the last tile using it goes away (so opening and closing the list does not decode the image again).
 */
const thumbs = new Map<File, { url: string; refs: number; timer?: ReturnType<typeof setTimeout> }>();

function acquireThumb(file: File): string {
  const entry = thumbs.get(file);
  if (entry) {
    entry.refs += 1;
    if (entry.timer) clearTimeout(entry.timer);
    entry.timer = undefined;
    return entry.url;
  }
  const url = URL.createObjectURL(file);
  thumbs.set(file, { url, refs: 1 });
  return url;
}

function releaseThumb(file: File) {
  const entry = thumbs.get(file);
  if (!entry) return;
  entry.refs -= 1;
  if (entry.refs > 0) return;
  entry.timer = setTimeout(() => {
    URL.revokeObjectURL(entry.url);
    thumbs.delete(file);
  }, RELEASE_DELAY_MS);
}

type TileRow = ProgressSlice & { name: string; file?: File };

function extension(name: string): string {
  const dot = name.lastIndexOf(".");
  if (dot <= 0 || dot === name.length - 1) return "";
  return name.slice(dot + 1).slice(0, 4).toUpperCase();
}

function KindIcon({ row, className }: { row: TileRow; className: string }) {
  const type = row.file?.type ?? "";
  if (type.startsWith("image/") || /\.(jpe?g|png|webp|gif|avif|heic|tiff?|bmp)$/i.test(row.name)) {
    return <ImageIcon className={className} aria-hidden />;
  }
  if (type.startsWith("video/") || /\.(mp4|mov|m4v|webm|avi)$/i.test(row.name)) {
    return <Film className={className} aria-hidden />;
  }
  if (type === "application/pdf" || type.startsWith("text/") || /\.(pdf|docx?|txt|indd|pptx?|xlsx?)$/i.test(row.name)) {
    return <FileText className={className} aria-hidden />;
  }
  return <FileIcon className={className} aria-hidden />;
}

/**
 * A small square for one file: a thumbnail for ordinary images, otherwise a file-type icon with its
 * extension. A badge marks done, failed, or waiting for a duplicate choice. `meter` adds a thin
 * progress line while the file sends (the collapsed strip has no room for text).
 */
export function FileTile({ row, size, meter = false }: { row: TileRow; size: number; meter?: boolean }) {
  const imgRef = useRef<HTMLImageElement>(null);
  const [ready, setReady] = useState(false);
  const file = row.file;
  const thumbable = Boolean(file && THUMB_TYPES.test(file.type) && file.size <= THUMB_MAX_BYTES);

  useEffect(() => {
    const img = imgRef.current;
    if (!img || !file || !thumbable) return;
    img.src = acquireThumb(file);
    return () => {
      img.removeAttribute("src");
      releaseThumb(file);
    };
  }, [file, thumbable]);

  const ext = extension(row.name);
  const showMeter = meter && row.state === "uploading";
  return (
    <span className="upl-tile" data-state={row.state} data-dim={meter ? "" : undefined} style={{ width: size, height: size }}>
      {ready ? null : (
        <span className={`flex flex-col items-center${showMeter ? " -mt-1.5" : ""}`}>
          <KindIcon row={row} className={size >= 40 ? "h-[18px] w-[18px] text-ink-muted" : "h-4 w-4 text-ink-muted"} />
          {ext && !thumbable ? <span className="upl-tile-ext">{ext}</span> : null}
        </span>
      )}
      {thumbable ? (
        // eslint-disable-next-line @next/next/no-img-element -- local object URL thumbnail
        <img
          ref={imgRef}
          alt=""
          decoding="async"
          data-ready={ready ? "true" : "false"}
          onLoad={() => setReady(true)}
          className="upl-tile-img"
        />
      ) : null}
      {showMeter ? (
        <span className="upl-tile-meter">
          <span style={{ transform: `scaleX(${filePercent(row) / 100})` }} />
        </span>
      ) : null}
      {row.state === "done" ? (
        <span className="upl-badge" data-kind="done">
          <Check className="h-2.5 w-2.5" strokeWidth={3.5} aria-hidden />
        </span>
      ) : row.state === "failed" ? (
        <span className="upl-badge" data-kind="failed">
          !
        </span>
      ) : row.state === "duplicate" ? (
        <span className="upl-badge" data-kind="ask">
          ?
        </span>
      ) : null}
    </span>
  );
}
