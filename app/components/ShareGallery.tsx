"use client";

import { useEffect, useId, useState } from "react";
import { ChevronDown, Download, X } from "lucide-react";
import { shareDownloadActions, type ShareDownload } from "@/lib/share-gallery";
import { SIZE_GROUP_LABEL, type SizeGroup } from "@/lib/download-sizes";

export type ShareGalleryAsset = {
  id: string;
  filename: string;
  previewUrl: string | null;
  downloads: ShareDownload[];
};

function groupShareExtras(extras: ShareDownload[]): { label: string; items: ShareDownload[] }[] {
  const order: string[] = [];
  const groups = new Map<string, ShareDownload[]>();
  for (const item of extras) {
    const label =
      item.group && (Object.keys(SIZE_GROUP_LABEL) as SizeGroup[]).includes(item.group as SizeGroup)
        ? SIZE_GROUP_LABEL[item.group as SizeGroup]
        : "";
    const bucket = groups.get(label);
    if (bucket) bucket.push(item);
    else {
      order.push(label);
      groups.set(label, [item]);
    }
  }
  return order.map((label) => ({ label, items: groups.get(label) ?? [] }));
}

function DownloadActions({ downloads }: { downloads: ShareDownload[] }) {
  const { primary, extras } = shareDownloadActions(downloads);
  const [open, setOpen] = useState(false);
  const menuId = useId();
  if (!primary) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <a href={primary.href} className="btn btn-secondary btn-xs" title={primary.name}>
        <Download aria-hidden />
        Download
      </a>
      {extras.length > 0 ? (
        <div className="relative">
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            aria-expanded={open}
            aria-haspopup="menu"
            aria-controls={menuId}
            onClick={() => setOpen((current) => !current)}
          >
            Download options
            <ChevronDown aria-hidden />
          </button>
          {open ? (
            <ul
              id={menuId}
              role="menu"
              className="absolute left-0 z-20 mt-1 min-w-52 rounded-md border border-border bg-surface p-1 shadow-raised"
            >
              {groupShareExtras(extras).map((section) => (
                <li key={section.label || "sizes"} role="none">
                  {section.label ? (
                    <p className="px-2 pb-1 pt-2 text-[11px] font-medium text-ink-muted">{section.label}</p>
                  ) : null}
                  <ul>
                    {section.items.map((item) => (
                      <li key={item.href} role="none">
                        <a
                          role="menuitem"
                          href={item.href}
                          className="block rounded px-2 py-1.5 text-xs font-medium text-ink hover:bg-subtle"
                        >
                          {item.name}
                          {item.detail ? <span className="mt-0.5 block font-normal text-ink-muted">{item.detail}</span> : null}
                        </a>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

export function ShareGallery({
  title,
  description,
  note,
  assets,
  eyebrow = "Shared collection",
}: {
  title: string;
  description: string | null;
  note: string | null;
  assets: ShareGalleryAsset[];
  /** "Shared file" for a link made in a file's Share dialog (batch 10-28, item 5). */
  eyebrow?: string;
}) {
  const [preview, setPreview] = useState<ShareGalleryAsset | null>(null);

  useEffect(() => {
    if (!preview) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") setPreview(null);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [preview]);

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <p className="eyebrow">{eyebrow}</p>
        <h1 className="page-title">{title}</h1>
        {description ? <p className="whitespace-pre-wrap text-sm text-ink-muted">{description}</p> : null}
        <p className="text-xs text-ink-faint">
          {assets.length} {assets.length === 1 ? "file" : "files"}
        </p>
        {note ? <p className="text-sm text-ink-muted">{note}</p> : null}
      </div>
      {assets.length === 0 ? (
        <div className="empty-state">
          <p className="text-sm font-semibold text-ink">This collection has no files to share.</p>
        </div>
      ) : (
        <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
          {assets.map((asset) => (
            <li key={asset.id} className="card">
              <button
                type="button"
                className="block w-full overflow-hidden bg-subtle text-left"
                aria-label={`Preview ${asset.filename}`}
                onClick={() => setPreview(asset)}
              >
                {asset.previewUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element -- the image engine already serves sized derivatives
                  <img src={asset.previewUrl} alt="" className="aspect-[4/3] w-full object-cover" />
                ) : (
                  <span className="flex aspect-[4/3] w-full items-center justify-center text-xs text-ink-faint">
                    No preview
                  </span>
                )}
              </button>
              <div className="space-y-2 border-t border-border p-3">
                <p className="truncate text-xs font-medium text-ink" title={asset.filename}>
                  {asset.filename}
                </p>
                <DownloadActions downloads={asset.downloads} />
              </div>
            </li>
          ))}
        </ul>
      )}
      {preview ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-scrim/50 p-4"
          role="dialog"
          aria-modal="true"
          aria-label={preview.filename}
          onClick={() => setPreview(null)}
        >
          <div
            className="card max-h-[90vh] w-full max-w-4xl overflow-auto bg-surface p-4"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-3">
              <p className="min-w-0 truncate text-sm font-medium text-ink">{preview.filename}</p>
              <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPreview(null)}>
                <X aria-hidden />
                Close
              </button>
            </div>
            {preview.previewUrl ? (
              // eslint-disable-next-line @next/next/no-img-element -- the image engine already serves sized derivatives
              <img src={preview.previewUrl} alt="" className="max-h-[70vh] w-full object-contain" />
            ) : (
              <p className="text-sm text-ink-muted">No preview for this file.</p>
            )}
            <div className="mt-3">
              <DownloadActions downloads={preview.downloads} />
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
