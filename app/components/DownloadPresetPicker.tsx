"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useRouter } from "next/navigation";
import { ChevronDown, Download, Scaling } from "lucide-react";
import { CropEditor } from "@/app/components/CropEditor";
import {
  cropAdjustableFile,
  deliveryAspect,
  type PixelCrop,
} from "@/lib/download-crop";
import {
  deliveredDownloadFormat,
  isGraphicForCrop,
  PNG_INSTEAD_HINT,
  SIZE_LIGHTBOX_WIDTH,
  SIZE_PREVIEW_WIDTH,
  type DownloadFormat,
} from "@/lib/download-presets";
import {
  menuSections,
  menuSizeFromPersonal,
  menuSizeFromPreset,
  outputSizeLine,
  parseOneOffDownload,
  SHAPE_PRESETS,
  type MenuSection,
  type MenuSize,
  type PersonalSizeOption,
  type SizeFit,
} from "@/lib/download-sizes";
import { Tooltip } from "@/app/components/ui/Tooltip";

/** `X-Zip-Separate`: base64url JSON of files left out of the ZIP because they are too big. */
function decodeSeparateHeader(value: string | null): { filename: string; url: string }[] {
  if (!value) return [];
  try {
    const pad = value.replace(/-/g, "+").replace(/_/g, "/");
    const binary = atob(pad + "=".repeat((4 - (pad.length % 4)) % 4));
    const parsed = JSON.parse(new TextDecoder().decode(Uint8Array.from(binary, (c) => c.charCodeAt(0)))) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (row): row is { filename: string; url: string } =>
        Boolean(row) && typeof row.filename === "string" && typeof row.url === "string" && row.url.startsWith("/api/assets/"),
    );
  } catch {
    return [];
  }
}

export type DownloadPresetOption = {
  name: string;
  slug: string;
  format: DownloadFormat;
  use?: string | null;
  use_line?: string | null;
  group?: string | null;
  menu_group?: string | null;
  sort?: number;
  sort_order?: number;
  max_width?: number | null;
  max_height?: number | null;
  quality?: number | null;
  crop_aspect?: string | null;
  transform?: string | null;
};

/** Server-signed lightbox URL for this file (`media.full`). Size previews come from the download route. */
export type SizePreviewSource = {
  fullUrl: string;
};

const actionBtn =
  "flex h-8 w-8 items-center justify-center rounded-md border border-border bg-surface/95 text-ink shadow-card backdrop-blur hover:bg-subtle";

function hrefFor(assetId: string, item: MenuSize, personal: boolean, crop?: PixelCrop | null): string {
  const key = personal ? "size" : "preset";
  const href = `/api/assets/${encodeURIComponent(assetId)}/download?${key}=${encodeURIComponent(item.slug)}`;
  return crop ? withCrop(href, crop) : href;
}

/** Same route as the download, with `preview=<width>`: the server checks access, then redirects to a signed preview. */
function withPreview(href: string, width: number): string {
  const url = new URL(href, "http://local");
  url.searchParams.set("preview", String(width));
  return `${url.pathname}${url.search}`;
}

function withCrop(href: string, crop: PixelCrop): string {
  const url = new URL(href, "http://local");
  url.searchParams.set("crop", `${crop.x},${crop.y},${crop.w},${crop.h}`);
  return `${url.pathname}${url.search}`;
}

function sectionsFor(input: {
  presets: readonly DownloadPresetOption[];
  personal: readonly PersonalSizeOption[];
  mimeType: string;
  width?: number | null;
  height?: number | null;
  filename?: string | null;
  title?: string | null;
  tags?: readonly string[];
}): MenuSection[] {
  const mime = input.mimeType.toLowerCase().split(";")[0]?.trim() ?? "";
  const shared =
    mime === "application/pdf"
      ? input.presets.filter((preset) => preset.format === "original")
      : input.presets;
  return menuSections(
    shared.map(menuSizeFromPreset),
    {
      mime: input.mimeType,
      width: input.width,
      height: input.height,
      filename: input.filename,
      title: input.title,
      tags: input.tags,
    },
    input.personal.map(menuSizeFromPersonal),
  );
}

export function DownloadPresetPicker({
  assetId,
  filename,
  mimeType,
  presets,
  variant,
  width = null,
  height = null,
  title = null,
  tags = [],
  personal = [],
  canSave = false,
  transparent = null,
  preview = null,
  originalOnly = false,
  otherSizes = true,
}: {
  assetId: string;
  filename: string;
  mimeType: string;
  presets: readonly DownloadPresetOption[];
  variant: "card" | "detail";
  width?: number | null;
  height?: number | null;
  title?: string | null;
  tags?: readonly string[];
  personal?: readonly PersonalSizeOption[];
  canSave?: boolean;
  transparent?: boolean | null;
  preview?: SizePreviewSource | null;
  /** The image engine cannot make sizes of this file (a type it does not draw, or over 150 MB): Download only. */
  originalOnly?: boolean;
  /** Detail only: false leaves out the Other sizes button (the file page's sticky strip). */
  otherSizes?: boolean;
}) {
  const [fetchedPixels, setFetchedPixels] = useState<{ width: number; height: number } | null>(null);
  const knownWidth = width ?? fetchedPixels?.width ?? null;
  const knownHeight = height ?? fetchedPixels?.height ?? null;
  const sections = sectionsFor({
    presets,
    personal,
    mimeType,
    width: knownWidth,
    height: knownHeight,
    filename,
    title,
    tags,
  });
  const [open, setOpen] = useState(false);
  const original = `/api/assets/${encodeURIComponent(assetId)}/download?preset=original`;
  const pngHint = deliveredDownloadFormat("jpg", mimeType, transparent).pngHint;

  return (
    <>
      {variant === "card" ? (
        <div className="flex items-center gap-1">
          <Tooltip label="Download" ariaLabel={`Download ${filename}`}>
            <a href={original} className={actionBtn}>
              <Download className="h-4 w-4" aria-hidden />
            </a>
          </Tooltip>
          {originalOnly ? null : (
            <Tooltip label="Other sizes" ariaLabel={`Other sizes of ${filename}`}>
              <button type="button" className={actionBtn} onClick={() => setOpen(true)}>
                <Scaling className="h-4 w-4" aria-hidden />
              </button>
            </Tooltip>
          )}
        </div>
      ) : (
        <div className="inline-flex items-stretch">
          <a
            className={`btn btn-primary ${originalOnly || !otherSizes ? "" : "rounded-r-none"}`}
            href={original}
            aria-label={`Download ${filename}`}
          >
            <Download aria-hidden />
            Download
          </a>
          {originalOnly || !otherSizes ? null : (
            <Tooltip label="Other sizes and formats" ariaLabel={`Other sizes and formats of ${filename}`}>
              <button
                type="button"
                className="btn btn-primary download-split-chevron"
                aria-haspopup="dialog"
                onClick={() => setOpen(true)}
              >
                <ChevronDown aria-hidden />
              </button>
            </Tooltip>
          )}
        </div>
      )}
      {open && !originalOnly ? (
        <OtherSizesDialog
          assetId={assetId}
          filename={filename}
          mimeType={mimeType}
          sections={sections}
          canSave={canSave}
          pngHint={pngHint}
          preview={preview}
          width={knownWidth}
          height={knownHeight}
          onPixels={setFetchedPixels}
          title={title}
          tags={tags}
          transparent={transparent}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}

type SizePick = {
  key: string;
  label: string;
  caption: string;
  item: {
    preset?: string;
    size?: string;
    w?: string;
    h?: string;
    fit?: string;
    fmt?: string;
    crop?: PixelCrop;
  };
  href: string;
};

type Lightbox = { src: string; alt: string; checker: boolean };

function OtherSizesDialog({
  assetId,
  filename,
  mimeType,
  sections,
  canSave,
  pngHint,
  preview,
  width,
  height,
  title,
  tags,
  transparent,
  onPixels,
  onClose,
}: {
  assetId: string;
  filename: string;
  mimeType: string;
  sections: MenuSection[];
  canSave: boolean;
  pngHint: boolean;
  preview: SizePreviewSource | null;
  width: number | null;
  height: number | null;
  title: string | null;
  tags: readonly string[];
  transparent: boolean | null;
  onPixels: (pixels: { width: number; height: number }) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const [picked, setPicked] = useState<SizePick[]>([]);
  const [crops, setCrops] = useState<Record<string, PixelCrop>>({});
  const [error, setError] = useState<string | null>(null);
  const [separate, setSeparate] = useState<{ filename: string; url: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [lightbox, setLightbox] = useState<Lightbox | null>(null);
  const [editor, setEditor] = useState<{ key: string; name: string; aspect: string; checker: boolean } | null>(null);
  const [customCropOpen, setCustomCropOpen] = useState(false);
  const [cropError, setCropError] = useState<string | null>(null);
  const [readingSize, setReadingSize] = useState(false);
  const picture: PreviewBase | null = preview ? { assetId } : null;
  const showPicture = mimeType.toLowerCase().startsWith("image/");

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      if (editor || customCropOpen) return;
      if (lightbox) setLightbox(null);
      else onClose();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose, lightbox, editor, customCropOpen]);

  function togglePick(pick: SizePick) {
    setPicked((current) =>
      current.some((item) => item.key === pick.key) ? current.filter((item) => item.key !== pick.key) : [...current, pick],
    );
  }

  function addCustom(pick: SizePick) {
    setPicked((current) => [...current.filter((item) => item.key !== pick.key), pick]);
  }

  const imageUrl = preview?.fullUrl || null;

  async function ensurePixels(): Promise<{ width: number; height: number } | null> {
    if (width && height) return { width, height };
    setReadingSize(true);
    setCropError(null);
    try {
      const res = await fetch(`/api/assets/${encodeURIComponent(assetId)}/dimensions`, { method: "POST" });
      const data = (await res.json().catch(() => ({}))) as { width?: number; height?: number; error?: string };
      if (!res.ok || !data.width || !data.height) {
        setCropError(data.error ?? "This photo has no size on file, so the crop can't be adjusted.");
        return null;
      }
      const next = { width: data.width, height: data.height };
      onPixels(next);
      router.refresh();
      return next;
    } catch {
      setCropError("This photo has no size on file, so the crop can't be adjusted.");
      return null;
    } finally {
      setReadingSize(false);
    }
  }

  async function openCrop(target: { key: string; name: string; aspect: string; checker: boolean }) {
    if (!imageUrl || !cropAdjustableFile(mimeType, filename)) return;
    const size = await ensurePixels();
    if (!size) return;
    setEditor(target);
  }

  function sized(pick: SizePick): SizePick {
    const crop = crops[pick.key] ?? pick.item.crop ?? null;
    if (!crop) return pick;
    return { ...pick, href: withCrop(pick.href, crop), item: { ...pick.item, crop } };
  }

  async function finish() {
    const ready = picked.map(sized);
    if (ready.length === 0) return;
    if (ready.length === 1) {
      window.location.href = ready[0].href;
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/assets/${encodeURIComponent(assetId)}/download/bundle`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ items: ready.map((pick) => pick.item) }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(data.error ?? "Could not download those sizes.");
        return;
      }
      if ((res.headers.get("content-type") ?? "").includes("application/json")) {
        // Only originals too big for a ZIP were picked: offer them one at a time.
        const data = (await res.json().catch(() => ({}))) as { separate?: { filename: string; url: string }[] };
        setSeparate(data.separate ?? []);
        return;
      }
      const tooBig = decodeSeparateHeader(res.headers.get("x-zip-separate"));
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "almdam-download.zip";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      if (tooBig.length > 0) setSeparate(tooBig);
      else onClose();
    } catch {
      setError("Could not download those sizes.");
    } finally {
      setBusy(false);
    }
  }

  // Portaled to <body>: inside a card, the card's hover layer is its own stacking context,
  // so other cards' select boxes would draw through the dialog.
  return createPortal(
    <div className="fixed inset-0 z-[80] flex items-end justify-center bg-scrim/40 p-3 sm:items-center" role="presentation" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="download-sizes-title"
        className="card flex max-h-[90vh] w-full max-w-5xl flex-col overflow-hidden shadow-pop"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-4 py-3">
          <div>
            <h2 id="download-sizes-title" className="font-semibold text-ink">
              Download sizes
            </h2>
            <p className="text-sm text-ink-muted">Pick one or more sizes for {filename}.</p>
          </div>
          <button type="button" className="btn btn-ghost btn-sm" onClick={onClose}>
            Close
          </button>
        </div>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
          {pngHint ? <p className="text-sm text-ink-muted">{PNG_INSTEAD_HINT}</p> : null}
          {sections.map((section) => (
            <section key={section.id}>
              <h3 className="text-xs font-medium text-ink-muted">{section.label}</h3>
              <ul className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3">
                {section.items.map((item) => {
                  const personal = section.id === "mine";
                  const key = `${personal ? "size" : "preset"}:${item.slug}`;
                  const checked = picked.some((pick) => pick.key === key);
                  const sizeLine = sizeCaption(item, mimeType, { width, height, filename, title, tags, transparent });
                  const checker = checkerboard(item, mimeType, transparent);
                  const aspect = deliveryAspect(item);
                  const adjustable = Boolean(imageUrl) && !item.oversized && cropAdjustableFile(mimeType, filename) && aspect != null;
                  const crop = crops[key] ?? null;
                  const caption = crop ? croppedOutputLine(crop, item) : sizeLine;
                  const thumb = showPicture ? sizedPreviewUrl(picture, item, personal, SIZE_PREVIEW_WIDTH, crop) : null;
                  const large = showPicture ? sizedPreviewUrl(picture, item, personal, SIZE_LIGHTBOX_WIDTH, crop) : null;
                  return (
                    <li key={key} className={`relative overflow-hidden rounded-lg border border-border bg-surface ${item.oversized ? "opacity-70" : ""}`}>
                      <input
                        type="checkbox"
                        className="absolute right-2 top-2 z-10 h-4 w-4"
                        checked={checked}
                        disabled={item.oversized}
                        aria-label={item.name}
                        onChange={() =>
                          togglePick({
                            key,
                            label: item.name,
                            caption,
                            href: hrefFor(assetId, item, personal),
                            item: personal ? { size: item.slug } : { preset: item.slug },
                          })
                        }
                      />
                      <button
                        type="button"
                        className={`flex h-36 w-full items-center justify-center ${checker ? "alm-checker" : "bg-subtle"}`}
                        disabled={!large}
                        aria-label={`Preview ${item.name}`}
                        onClick={() => large && setLightbox({ src: large, alt: item.name, checker })}
                      >
                        <PreviewThumb
                          src={thumb}
                          fallback={item.format === "original" ? "Original file" : "No preview"}
                          className="max-h-36 max-w-full object-contain"
                        />
                      </button>
                      <div className="space-y-0.5 p-2">
                        <p className="pr-5 text-sm font-medium text-ink">{item.name}</p>
                        {item.use ? <p className="text-xs text-ink-muted">{item.use}</p> : null}
                        <p className="text-xs text-ink-muted">{caption}</p>
                        {adjustable && aspect ? (
                          <button
                            type="button"
                            className="link text-xs"
                            disabled={readingSize}
                            onClick={() => void openCrop({ key, name: item.name, aspect, checker })}
                          >
                            {crop ? "Crop adjusted" : "Adjust crop"}
                          </button>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          <CustomSizing
            assetId={assetId}
            mimeType={mimeType}
            canSave={canSave}
            picture={picture}
            width={width}
            height={height}
            filename={filename}
            title={title}
            tags={tags}
            transparent={transparent}
            imageUrl={imageUrl}
            adjustable={cropAdjustableFile(mimeType, filename)}
            ensurePixels={ensurePixels}
            onCropEditor={setCustomCropOpen}
            onAdd={(pick) => addCustom(pick)}
          />
          {picked.length > 0 ? (
            <section>
              <h3 className="text-xs font-medium text-ink-muted">Your picks</h3>
              <ul className="mt-1 space-y-1">
                {picked.map((pick) => (
                  <li key={pick.key} className="flex items-center justify-between gap-2 text-sm">
                    <span>
                      {pick.label}
                      {pick.caption ? <span className="text-ink-muted"> · {pick.caption}</span> : null}
                      {crops[pick.key] || pick.item.crop ? <span className="text-ink-muted"> · Crop adjusted</span> : null}
                    </span>
                    <button type="button" className="btn btn-ghost btn-xs" onClick={() => togglePick(pick)} aria-label={`Remove ${pick.label}`}>
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {cropError ? <p className="text-sm text-danger">{cropError}</p> : null}
          {error ? <p className="text-sm text-danger">{error}</p> : null}
          {separate.length > 0 ? (
            <div className="text-sm" role="status">
              <p className="text-ink-muted">The original is too large for a ZIP. Download it on its own:</p>
              <ul className="mt-1 space-y-1">
                {separate.map((file) => (
                  <li key={file.url}>
                    <a className="link" href={file.url}>
                      {file.filename}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        {editor && imageUrl && width && height ? (
          <CropEditor
            name={editor.name}
            imageUrl={imageUrl}
            sourceWidth={width}
            sourceHeight={height}
            aspect={editor.aspect}
            initial={crops[editor.key] ?? null}
            checker={editor.checker}
            onUse={(crop) => {
              setCrops((current) => ({ ...current, [editor.key]: crop }));
              setEditor(null);
            }}
            onReset={() => {
              setCrops((current) => {
                const next = { ...current };
                delete next[editor.key];
                return next;
              });
            }}
            onClose={() => setEditor(null)}
          />
        ) : null}
        {lightbox ? (
          <div className="fixed inset-0 z-[90] flex items-center justify-center bg-scrim/70 p-4" role="presentation" onClick={() => setLightbox(null)}>
            <button type="button" className="btn btn-secondary absolute right-4 top-4" onClick={() => setLightbox(null)}>
              Close
            </button>
            <div className={`max-h-[85vh] max-w-5xl ${lightbox.checker ? "alm-checker" : "bg-surface"}`} onClick={(event) => event.stopPropagation()}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={lightbox.src} alt={lightbox.alt} className="max-h-[85vh] max-w-full object-contain" />
            </div>
          </div>
        ) : null}
        <div className="border-t border-border px-4 py-3">
          <button type="button" className="btn btn-primary w-full" disabled={picked.length === 0 || busy} onClick={() => void finish()}>
            {busy ? "Preparing…" : `Done — download ${picked.length} ${picked.length === 1 ? "file" : "files"}`}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}


const CUSTOM_SHAPES = [
  { id: "original", label: "Original shape" },
  ...SHAPE_PRESETS.map((item) =>
    item.id === "9:16"
      ? { ...item, label: "Story 9:16" }
      : item.id === "1200:630"
        ? { ...item, label: "Link preview 1.91:1" }
        : item.id === "4:5"
          ? { ...item, label: "4:5" }
          : item.id === "1:1"
            ? { ...item, label: "Square" }
            : item,
  ),
  { id: "custom", label: "Custom width × height" },
] as const;

function defaultDownloadFormat(mimeType: string): DownloadFormat {
  const mime = mimeType.toLowerCase();
  if (mime.includes("png") || mime.includes("svg")) return "png";
  return "jpg";
}

function CustomSizing({
  assetId,
  mimeType,
  canSave,
  picture,
  width: sourceWidth,
  height: sourceHeight,
  filename,
  title,
  tags,
  transparent,
  imageUrl,
  adjustable,
  ensurePixels,
  onCropEditor,
  onAdd,
}: {
  assetId: string;
  mimeType: string;
  canSave: boolean;
  picture: PreviewBase | null;
  width: number | null;
  height: number | null;
  filename: string;
  title: string | null;
  tags: readonly string[];
  transparent: boolean | null;
  imageUrl: string | null;
  adjustable: boolean;
  ensurePixels: () => Promise<{ width: number; height: number } | null>;
  onCropEditor: (open: boolean) => void;
  onAdd?: (pick: SizePick) => void;
}) {
  const router = useRouter();
  const pdf = mimeType.toLowerCase().split(";")[0]?.trim() === "application/pdf";
  const [open, setOpen] = useState(Boolean(onAdd));
  const [shape, setShape] = useState("original");
  const [fit, setFit] = useState<SizeFit>("fill");
  const [format, setFormat] = useState<DownloadFormat>(defaultDownloadFormat(mimeType));
  const [width, setWidth] = useState("");
  const [height, setHeight] = useState("");
  const [save, setSave] = useState(false);
  const [name, setName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [live, setLive] = useState<{ key: string; src: string | null } | null>(null);
  const [crop, setCrop] = useState<PixelCrop | null>(null);
  const [cropOpen, setCropOpen] = useState(false);
  const [editorSize, setEditorSize] = useState<{ width: number; height: number } | null>(null);

  const known = SHAPE_PRESETS.find((item) => item.id === shape);
  const original = shape === "original";
  const pixelWidth = original || shape === "custom" ? width.trim() : String(known?.width ?? "");
  const pixelHeight = original ? "" : shape === "custom" ? height.trim() : String(known?.height ?? "");
  const ready = /^\d+$/.test(pixelWidth) && (original || /^\d+$/.test(pixelHeight));
  const customLine = customSizeLine({
    ready,
    original,
    pixelWidth,
    pixelHeight,
    fit,
    format,
    mimeType,
    sourceWidth,
    sourceHeight,
    filename,
    title,
    tags,
    transparent,
  });
  const checker = format === "png" || transparent === true;
  const cropAspect = !original && fit === "fill" && ready ? (known?.id ?? `${Number(pixelWidth)}:${Number(pixelHeight)}`) : null;
  const cropLabel = crop ? `${crop.x},${crop.y},${crop.w},${crop.h}` : "";
  const liveKey = `${shape}|${fit}|${format}|${pixelWidth}|${pixelHeight}|${cropLabel}`;
  const liveSrc =
    open && ready && picture && mimeType.toLowerCase().startsWith("image/") && live?.key === liveKey ? live.src : null;

  useEffect(() => {
    if (!open || !ready || !picture || !mimeType.toLowerCase().startsWith("image/")) return;
    const key = liveKey;
    const handle = window.setTimeout(() => {
      const parsed = parseOneOffDownload({
        w: pixelWidth,
        h: original ? undefined : pixelHeight,
        fit: original ? undefined : fit === "fill" ? "fill" : "fit",
        fmt: format,
      });
      if (!parsed.ok) {
        setLive({ key, src: null });
        return;
      }
      const params = new URLSearchParams({ w: pixelWidth, fmt: format });
      if (!original) {
        params.set("h", pixelHeight);
        params.set("fit", fit === "fill" ? "fill" : "fit");
      }
      let href = `/api/assets/${encodeURIComponent(picture.assetId)}/download?${params.toString()}`;
      if (fit === "fill" && crop) href = withCrop(href, crop);
      setLive({ key, src: withPreview(href, SIZE_PREVIEW_WIDTH) });
    }, 300);
    return () => window.clearTimeout(handle);
  }, [open, ready, picture, mimeType, pixelWidth, pixelHeight, original, fit, format, shape, crop, liveKey]);

  if (pdf) return null;

  async function download() {
    if (!ready) {
      setError(original ? "Enter a max width." : "Enter a width and a height.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (save) {
        if (!canSave) {
          setError("Saving a size needs a contributor account.");
          return;
        }
        const res = await fetch("/api/me/download-sizes", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            name,
            shape,
            width: pixelWidth,
            height: pixelHeight,
            format,
            fit: original ? "limit" : fit,
          }),
        });
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        if (!res.ok) {
          setError(data.error ?? "Could not save that size.");
          return;
        }
        router.refresh();
      }
      const params = new URLSearchParams();
      params.set("w", pixelWidth);
      if (!original) params.set("h", pixelHeight);
      if (!original) params.set("fit", fit === "fill" ? "fill" : "fit");
      params.set("fmt", format);
      const chosen = !original && fit === "fill" ? crop : null;
      if (chosen) params.set("crop", `${chosen.x},${chosen.y},${chosen.w},${chosen.h}`);
      const href = `/api/assets/${encodeURIComponent(assetId)}/download?${params.toString()}`;
      if (onAdd) {
        onAdd({
          key: `custom:${params.toString()}`,
          label: name.trim() || "Custom size",
          caption: original ? `${pixelWidth} px wide` : `${pixelWidth} × ${pixelHeight}`,
          href,
          item: {
            w: pixelWidth,
            h: original ? undefined : pixelHeight,
            fit: original ? undefined : fit === "fill" ? "fill" : "fit",
            fmt: format,
            crop: chosen ?? undefined,
          },
        });
        setOpen(false);
        return;
      }
      const link = document.createElement("a");
      link.href = href;
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch {
      setError("Could not download that size.");
    } finally {
      setBusy(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        className="px-2.5 py-1 text-left text-xs font-medium text-ink-muted hover:text-ink"
        onClick={() => setOpen(true)}
      >
        Custom sizing…
      </button>
    );
  }

  function closeCrop() {
    setCropOpen(false);
    onCropEditor(false);
  }

  return (
    <div className="space-y-2 border-t border-border px-2.5 py-2">
      <p className="text-xs font-medium text-ink">Custom sizing</p>
      <div className={`flex h-36 items-center justify-center overflow-hidden rounded-lg ${checker ? "alm-checker" : "bg-subtle"}`}>
        {liveSrc ? (
          <PreviewThumb src={liveSrc} fallback="No preview" className="max-h-36 max-w-full object-contain" />
        ) : (
          <span className="text-xs text-ink-muted">
            {ready && mimeType.toLowerCase().startsWith("image/") ? "Preview updating…" : "Enter a size to preview it"}
          </span>
        )}
      </div>
      {customLine ? <p className="text-xs text-ink-muted">{customLine}</p> : null}
      <label className="block text-xs">
        <span className="field-label">Shape</span>
        <select
          className="field mt-1 w-full"
          value={shape}
          onChange={(event) => {
            setShape(event.target.value);
            setCrop(null);
          }}
        >
          {CUSTOM_SHAPES.map((item) => (
            <option key={item.id} value={item.id}>
              {item.label}
            </option>
          ))}
        </select>
      </label>
      {original ? (
        <label className="block text-xs">
          <span className="field-label">Max width</span>
          <input className="field mt-1 w-full" inputMode="numeric" value={width} onChange={(event) => setWidth(event.target.value)} />
        </label>
      ) : null}
      {shape === "custom" ? (
        <div className="grid grid-cols-2 gap-2">
          <label className="text-xs">
            <span className="field-label">Width</span>
            <input
              className="field mt-1 w-full"
              inputMode="numeric"
              value={width}
              onChange={(event) => {
                setWidth(event.target.value);
                setCrop(null);
              }}
            />
          </label>
          <label className="text-xs">
            <span className="field-label">Height</span>
            <input
              className="field mt-1 w-full"
              inputMode="numeric"
              value={height}
              onChange={(event) => {
                setHeight(event.target.value);
                setCrop(null);
              }}
            />
          </label>
        </div>
      ) : null}
      {original ? null : (
        <label className="block text-xs">
          <span className="field-label">How it&apos;s cut</span>
          <select
            className="field mt-1 w-full"
            value={fit}
            onChange={(event) => {
              setFit(event.target.value === "limit" ? "limit" : "fill");
              setCrop(null);
            }}
          >
            <option value="fill">Crop to fill the shape</option>
            <option value="limit">Fit the whole image</option>
          </select>
        </label>
      )}
      {cropAspect && adjustable && imageUrl ? (
        <div className="space-y-1">
          <button
            type="button"
            className="link text-xs"
            onClick={() => {
              void (async () => {
                const size =
                  sourceWidth && sourceHeight ? { width: sourceWidth, height: sourceHeight } : await ensurePixels();
                if (!size) return;
                setEditorSize(size);
                setCropOpen(true);
                onCropEditor(true);
              })();
            }}
          >
            {crop ? "Crop adjusted" : "Adjust crop"}
          </button>
          {crop ? <p className="text-xs text-ink-muted">This crop is for this download. Save for later keeps the size only.</p> : null}
        </div>
      ) : null}
      <label className="block text-xs">
        <span className="field-label">File type</span>
        <select className="field mt-1 w-full" value={format} onChange={(event) => setFormat(event.target.value as DownloadFormat)}>
          <option value="jpg">JPG</option>
          <option value="png">PNG</option>
          <option value="webp">WebP</option>
        </select>
      </label>
      {canSave ? (
        <label className="flex items-center gap-2 text-xs text-ink">
          <input type="checkbox" checked={save} onChange={(event) => setSave(event.target.checked)} />
          Save for later
        </label>
      ) : null}
      {save ? (
        <label className="block text-xs">
          <span className="field-label">Name</span>
          <input className="field mt-1 w-full" value={name} maxLength={80} onChange={(event) => setName(event.target.value)} />
        </label>
      ) : null}
      {error ? <p className="text-xs text-danger">{error}</p> : null}
      <div className="flex gap-2">
        <button
          type="button"
          className="btn btn-primary btn-xs"
          disabled={busy || !ready || (save && !name.trim())}
          onClick={() => void download()}
        >
          {busy ? "Working…" : onAdd ? "Add this size" : "Download"}
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          disabled={busy}
          onClick={() => {
            setOpen(false);
            closeCrop();
          }}
        >
          Cancel
        </button>
      </div>
      {cropOpen && editorSize && cropAspect && imageUrl ? (
        <CropEditor
          name="Custom size"
          imageUrl={imageUrl}
          sourceWidth={editorSize.width}
          sourceHeight={editorSize.height}
          aspect={cropAspect}
          initial={crop}
          checker={checker}
          onUse={(next) => {
            setCrop(next);
            closeCrop();
          }}
          onReset={() => setCrop(null)}
          onClose={closeCrop}
        />
      ) : null}
    </div>
  );
}

type PreviewBase = { assetId: string };

/** Size preview image. A size the file can't make (the route answers 4xx) shows the fallback text. */
function PreviewThumb({ src, fallback, className }: { src: string | null; fallback: string; className: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (!src || failed === src) {
    return <span className="px-2 text-center text-xs text-ink-muted">{fallback}</span>;
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- signed redirect from the download route
    <img src={src} alt="" loading="lazy" decoding="async" className={className} onError={() => setFailed(src)} />
  );
}

function croppedOutputLine(crop: PixelCrop, item: MenuSize): string {
  let scale = 1;
  if (item.max_width != null && crop.w > item.max_width) scale = Math.min(scale, item.max_width / crop.w);
  if (item.max_height != null && crop.h > item.max_height) scale = Math.min(scale, item.max_height / crop.h);
  const width = Math.max(1, Math.round(crop.w * scale));
  const height = Math.max(1, Math.round(crop.h * scale));
  return `${width} × ${height} px`;
}

function sizedPreviewUrl(
  picture: PreviewBase | null,
  item: MenuSize,
  personal: boolean,
  cap: number,
  crop: PixelCrop | null,
): string | null {
  if (!picture) return null;
  return withPreview(hrefFor(picture.assetId, item, personal, crop), cap);
}

function sizeCaption(
  item: MenuSize,
  mimeType: string,
  subject: {
    width: number | null;
    height: number | null;
    filename: string;
    title: string | null;
    tags: readonly string[];
    transparent: boolean | null;
  },
): string {
  return outputSizeLine({
    format: item.format,
    maxWidth: item.max_width,
    maxHeight: item.max_height,
    cropAspect: item.crop_aspect ?? aspectFromTransform(item.transform),
    sourceWidth: subject.width,
    sourceHeight: subject.height,
    graphic: isGraphicForCrop({
      mime: mimeType,
      width: subject.width,
      height: subject.height,
      transparent: subject.transparent,
      tags: subject.tags,
      filename: subject.filename,
      title: subject.title,
    }),
  });
}

function aspectFromTransform(transform: string | null | undefined): string | null {
  const match = transform?.match(/ar_(\d+:\d+)/);
  return match?.[1] ?? null;
}

function checkerboard(item: MenuSize, mimeType: string, transparent: boolean | null): boolean {
  const delivered = deliveredDownloadFormat(item.format === "original" ? "jpg" : item.format, mimeType, transparent);
  if (item.format === "original") {
    const mime = mimeType.toLowerCase();
    return mime.includes("png") || mime.includes("svg") || transparent === true;
  }
  return delivered.format === "png";
}

function customSizeLine(input: {
  ready: boolean;
  original: boolean;
  pixelWidth: string;
  pixelHeight: string;
  fit: SizeFit;
  format: DownloadFormat;
  mimeType: string;
  sourceWidth: number | null;
  sourceHeight: number | null;
  filename: string;
  title: string | null;
  tags: readonly string[];
  transparent: boolean | null;
}): string | null {
  if (!input.ready) return null;
  const width = Number(input.pixelWidth);
  const height = input.original ? null : Number(input.pixelHeight);
  const aspect = !input.original && input.fit === "fill" && height ? `${width}:${height}` : null;
  return outputSizeLine({
    format: input.format,
    maxWidth: width,
    maxHeight: height,
    cropAspect: aspect,
    sourceWidth: input.sourceWidth,
    sourceHeight: input.sourceHeight,
    graphic:
      input.fit === "fill" &&
      isGraphicForCrop({
        mime: input.mimeType,
        width: input.sourceWidth,
        height: input.sourceHeight,
        transparent: input.transparent,
        tags: input.tags,
        filename: input.filename,
        title: input.title,
      }),
  });
}
