"use client";

import { useEffect, useState } from "react";

function fileExt(name: string): string {
  const i = name.lastIndexOf(".");
  if (i <= 0 || i === name.length - 1) return "";
  return name.slice(i + 1).toUpperCase();
}

function useObjectUrl(file: File): string {
  const [url] = useState(() => URL.createObjectURL(file));
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return url;
}

function FileFallback({ name, mime }: { name: string; mime: string }) {
  const ext = fileExt(name);
  return (
    <div className="flex h-full flex-col items-center justify-center gap-1 bg-canvas px-2 text-center">
      <svg
        viewBox="0 0 24 24"
        aria-hidden="true"
        className="h-8 w-8 text-ink-muted"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.5"
      >
        <path d="M7 3.75h6.75L19.5 9.5V20.25A1.5 1.5 0 0 1 18 21.75H7a1.5 1.5 0 0 1-1.5-1.5V5.25A1.5 1.5 0 0 1 7 3.75Z" />
        <path d="M13.5 3.75V9.5H19.5" />
      </svg>
      <span className="text-xs font-medium text-ink-muted">{ext || "FILE"}</span>
      {mime ? <span className="max-w-full truncate text-[10px] text-ink-faint">{mime}</span> : null}
    </div>
  );
}

function SelectionTile({
  file,
  onRemove,
  disabled,
}: {
  file: File;
  onRemove: () => void;
  disabled?: boolean;
}) {
  const url = useObjectUrl(file);
  const mime = file.type || "";
  const isImage = mime.startsWith("image/");
  const isVideo = mime.startsWith("video/");

  return (
    <li className="relative overflow-hidden rounded-md border border-border bg-canvas">
      <div className="aspect-square">
        {isImage ? (
          // eslint-disable-next-line @next/next/no-img-element -- local ObjectURL preview
          <img src={url} alt="" className="h-full w-full object-cover" />
        ) : isVideo ? (
          <video
            src={url}
            muted
            playsInline
            preload="metadata"
            className="h-full w-full object-cover"
          />
        ) : (
          <FileFallback name={file.name} mime={mime} />
        )}
      </div>
      <p className="truncate px-1.5 py-1 text-xs" title={file.name}>
        {file.name}
      </p>
      <button
        type="button"
        disabled={disabled}
        aria-label={`Remove ${file.name}`}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          onRemove();
        }}
        className="absolute right-1 top-1 flex h-6 w-6 items-center justify-center rounded-full bg-scrim/80 text-xs leading-none text-white hover:bg-scrim disabled:cursor-not-allowed disabled:opacity-50"
      >
        ✕
      </button>
    </li>
  );
}

export function SelectionPreview({
  files,
  onRemove,
  disabled,
}: {
  files: File[];
  onRemove: (file: File) => void;
  disabled?: boolean;
}) {
  if (files.length === 0) return null;
  return (
    <div className="mt-2">
      <p className="mb-2 text-sm text-ink-muted">
        {files.length} {files.length === 1 ? "file" : "files"}
      </p>
      <ul
        className="grid max-h-[min(40vh,22rem)] gap-2 overflow-y-auto"
        style={{ gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))" }}
      >
        {files.map((file, i) => (
          <SelectionTile
            key={`${file.name}:${file.size}:${file.lastModified}:${i}`}
            file={file}
            disabled={disabled}
            onRemove={() => onRemove(file)}
          />
        ))}
      </ul>
    </div>
  );
}
