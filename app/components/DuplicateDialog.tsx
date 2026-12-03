"use client";

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { AssetImage } from "@/app/components/AssetPreview";
import { StatusPill } from "@/app/components/ui/StatusPill";
import { type DuplicateMatch } from "@/lib/content-sha256";
import { hashFile } from "@/app/components/fileHash";

export type { DuplicateMatch };
export type DuplicateChoice = "continue" | "skip" | "version";

/**
 * Hashes picked files two at a time (big files in slices, so memory stays flat).
 * `onProgress` gets the file's index and bytes hashed so far.
 */
export async function hashFiles(
  files: File[],
  onProgress?: (index: number, hashed: number, total: number) => void,
): Promise<{ file: File; content_sha256: string }[]> {
  const out: { file: File; content_sha256: string }[] = new Array(files.length);
  let next = 0;
  async function worker() {
    for (;;) {
      const i = next++;
      if (i >= files.length) return;
      const file = files[i];
      out[i] = { file, content_sha256: await hashFile(file, (hashed, total) => onProgress?.(i, hashed, total)) };
    }
  }
  await Promise.all(Array.from({ length: Math.min(2, files.length) }, () => worker()));
  return out;
}

export async function lookupDuplicates(
  items: { content_sha256: string; file: { name: string } }[],
  uploadLinkToken?: string,
): Promise<Record<string, DuplicateMatch>> {
  if (items.length === 0) return {};
  const res = await fetch("/api/upload/duplicates", {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      hashes: items.map((item) => item.content_sha256),
      filenames: items.map((item) => item.file.name),
      ...(uploadLinkToken ? { upload_link_token: uploadLinkToken } : {}),
    }),
  });
  const data = (await res.json()) as { error?: string; matches?: Record<string, DuplicateMatch> };
  if (!res.ok) throw new Error(data.error ?? "Could not check for duplicates.");
  return data.matches ?? {};
}

export async function applyDuplicateChoices<T extends { file: File; content_sha256: string }>(
  items: T[],
  matches: Record<string, DuplicateMatch>,
  choose: (file: File, match: DuplicateMatch) => Promise<DuplicateChoice>,
  onSkip?: (item: T) => void,
): Promise<{ upload: T[]; versions: { item: T; assetId: string }[]; skipped: T[] }> {
  const upload: T[] = [];
  const versions: { item: T; assetId: string }[] = [];
  const skipped: T[] = [];
  for (const item of items) {
    const match = matches[item.content_sha256];
    if (!match) {
      upload.push(item);
      continue;
    }
    const choice = await choose(item.file, match);
    if (choice === "skip") {
      skipped.push(item);
      onSkip?.(item);
    } else if (choice === "version") versions.push({ item, assetId: match.id });
    else upload.push(item);
  }
  return { upload, versions, skipped };
}

export function useDuplicatePrompt(allowVersion: boolean) {
  const [item, setItem] = useState<{ file: File; match: DuplicateMatch } | null>(null);
  const resolver = useRef<((choice: DuplicateChoice) => void) | null>(null);

  const prompt = useCallback((file: File, match: DuplicateMatch) => {
    return new Promise<DuplicateChoice>((resolve) => {
      resolver.current = resolve;
      setItem({ file, match });
    });
  }, []);

  const onChoose = useCallback((choice: DuplicateChoice) => {
    const resolve = resolver.current;
    resolver.current = null;
    setItem(null);
    resolve?.(choice);
  }, []);

  const dialog = item ? (
    <DuplicateDialog
      file={item.file}
      match={item.match}
      allowVersion={allowVersion}
      onChoose={onChoose}
    />
  ) : null;

  return { prompt, dialog };
}

function isPreviewable(mime: string): boolean {
  return mime.startsWith("image/") || mime.startsWith("video/");
}

function useObjectUrl(file: File): string {
  const [url] = useState(() => URL.createObjectURL(file));
  useEffect(() => () => URL.revokeObjectURL(url), [url]);
  return url;
}

function FilenameFallback({ name, mime }: { name: string; mime: string }) {
  return (
    <div className="flex h-full min-h-32 flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border-strong bg-canvas p-4 text-center">
      <p className="text-sm font-medium break-all">{name}</p>
      {mime ? <p className="text-xs text-ink-muted">{mime}</p> : null}
    </div>
  );
}

function IncomingPreview({ file }: { file: File }) {
  const url = useObjectUrl(file);
  const mime = file.type || "";
  if (mime.startsWith("image/")) {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- local ObjectURL preview
      <img src={url} alt={file.name} className="h-full w-full object-contain" />
    );
  }
  if (mime.startsWith("video/")) {
    return (
      <video
        src={url}
        muted
        playsInline
        preload="metadata"
        className="h-full w-full object-contain"
      />
    );
  }
  return <FilenameFallback name={file.name} mime={mime} />;
}

function DupSide({
  label,
  children,
  caption,
}: {
  label: string;
  children: ReactNode;
  caption: ReactNode;
}) {
  return (
    <div className="min-w-0">
      <p className="eyebrow mb-1.5">{label}</p>
      <div className="aspect-[4/3] overflow-hidden rounded-lg border border-border bg-subtle">{children}</div>
      <div className="mt-1.5 text-sm text-ink">{caption}</div>
    </div>
  );
}

function DuplicateDialog({
  file,
  match,
  allowVersion,
  onChoose,
}: {
  file: File;
  match: DuplicateMatch;
  allowVersion: boolean;
  onChoose: (choice: DuplicateChoice) => void;
}) {
  const incomingName = file.name;
  const sameName = incomingName.toLowerCase() === match.filename.toLowerCase();
  const filenameOnly = match.kind === "filename";

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="dup-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim/70 p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-2xl overflow-hidden rounded-xl border border-border bg-surface shadow-pop">
        <div className="space-y-4 p-5">
          <h2 id="dup-title" className="text-lg font-semibold text-ink">
            {filenameOnly
              ? "Same filename — may be a duplicate"
              : "This file matches an existing asset"}
          </h2>
          <div className="grid grid-cols-2 gap-4">
            <DupSide
              label="Incoming"
              caption={
                <p className="truncate" title={incomingName}>
                  {incomingName}
                </p>
              }
            >
              {isPreviewable(file.type) ? (
                <IncomingPreview file={file} />
              ) : (
                <FilenameFallback name={incomingName} mime={file.type} />
              )}
            </DupSide>
            <DupSide
              label="Existing"
              caption={
                <p className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 truncate" title={match.filename}>
                    {match.filename}
                  </span>
                  <StatusChip status={match.status} />
                </p>
              }
            >
              {/* Outside upload links get no image for matches, only the filename and status. */}
              {match.media?.grid && isPreviewable(match.mime_type) ? (
                <AssetImage
                  src={match.media.grid}
                  alt={match.filename}
                  objectFit="contain"
                  className="h-full w-full"
                />
              ) : (
                <FilenameFallback name={match.filename} mime={match.mime_type} />
              )}
            </DupSide>
          </div>
          {sameName && !filenameOnly ? (
            <p className="text-sm text-ink-muted">Filename also matches.</p>
          ) : null}
          <div className="-mx-5 -mb-5 flex flex-wrap justify-end gap-2 border-t border-border bg-subtle px-5 py-3">
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => onChoose("continue")}
            >
              Upload anyway
            </button>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => onChoose("skip")}
            >
              Skip this file
            </button>
            {allowVersion ? (
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => onChoose("version")}
              >
                Add as new version
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function StatusChip({ status }: { status: DuplicateMatch["status"] }) {
  return <StatusPill status={status} className="shrink-0" />;
}
