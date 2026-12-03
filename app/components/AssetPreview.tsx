"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { createPortal, preload } from "react-dom";
import { ChevronLeft, ChevronRight, FileArchive, FileAudio, FileImage, FileText, FileVideo } from "lucide-react";
import { fileTypeCard } from "@/lib/file-type-card";
import { needsBrowserRaster } from "@/lib/cloudinary";
import { isPagedPdf, pdfWindowFor } from "@/lib/pdf-pages-rules";
import dynamic from "next/dynamic";
import type { MediaUrls } from "@/lib/media";
import { thumbCropBox } from "@/lib/thumb-crop";
import { useClosing } from "@/app/components/ui/useClosing";
import { VideoPlayer } from "@/app/components/VideoPlayer";

// The full-screen PDF reader loads when a PDF is opened, not with every file page (item 14).
const PdfViewer = dynamic(() => import("@/app/components/PdfViewer").then((m) => m.PdfViewer), { ssr: false });

const emptySubscribe = () => () => {};

const MATTES = ["checker", "white", "black"] as const;
export type Matte = (typeof MATTES)[number];
const MATTE_KEY = "alm-matte";
const MATTE_LABEL: Record<Matte, string> = {
  checker: "Checker",
  white: "White",
  black: "Black",
};
const MATTE_CLASS: Record<Matte, string> = {
  checker: "alm-checker",
  white: "alm-matte-white",
  black: "alm-matte-black",
};

export type ImageMatte = Matte | "canvas" | "orange" | "maroon" | "subtle";

function matteClassName(matte: ImageMatte): string {
  if (matte === "canvas") return "bg-canvas";
  // Neutral grey around a picture shown whole (object-fit: contain), in both themes.
  if (matte === "subtle") return "bg-subtle";
  if (matte === "orange") return "alm-matte-orange";
  if (matte === "maroon") return "alm-matte-maroon";
  return MATTE_CLASS[matte];
}

const ALPHA_MIMES = new Set([
  "image/png",
  "image/webp",
  "image/gif",
  "image/svg+xml",
  "image/avif",
  "image/tiff",
]);
const ALPHA_EXTS = new Set(["png", "webp", "gif", "svg", "avif", "tif", "tiff"]);

export function hasAlpha(mime: string, filename: string): boolean {
  if (ALPHA_MIMES.has(mime.toLowerCase())) return true;
  const i = filename.lastIndexOf(".");
  if (i <= 0 || i === filename.length - 1) return false;
  return ALPHA_EXTS.has(filename.slice(i + 1).toLowerCase());
}

const matteListeners = new Set<() => void>();

function isMatte(v: string | null): v is Matte {
  return v === "checker" || v === "white" || v === "black";
}

function readMatte(): Matte {
  try {
    const v = sessionStorage.getItem(MATTE_KEY);
    return isMatte(v) ? v : "checker";
  } catch {
    return "checker";
  }
}

function subscribeMatte(onStoreChange: () => void) {
  matteListeners.add(onStoreChange);
  return () => {
    matteListeners.delete(onStoreChange);
  };
}

function writeMatte(next: Matte) {
  try {
    sessionStorage.setItem(MATTE_KEY, next);
  } catch {
    /* ignore quota / private-mode */
  }
  matteListeners.forEach((fn) => fn());
}

export function useImageMatte(): [Matte, (m: Matte) => void] {
  const matte = useSyncExternalStore(subscribeMatte, readMatte, (): Matte => "checker");
  return [matte, writeMatte];
}

export function MatteToggle({
  matte,
  onChange,
}: {
  matte: Matte;
  onChange: (m: Matte) => void;
}) {
  return (
    <div role="radiogroup" aria-label="Image matte" className="segmented">
      {MATTES.map((m) => (
        <button
          key={m}
          type="button"
          role="radio"
          aria-checked={matte === m}
          onClick={() => onChange(m)}
        >
          {MATTE_LABEL[m]}
        </button>
      ))}
    </div>
  );
}

function decodeSrc(src: string, onReady: () => void): () => void {
  let cancelled = false;
  const img = new Image();
  img.decoding = "async";
  img.src = src;
  const done = () => {
    if (!cancelled) onReady();
  };
  if (typeof img.decode === "function") {
    img.decode().then(done, done);
  } else if (img.complete) {
    done();
  } else {
    img.onload = done;
    img.onerror = done;
  }
  return () => {
    cancelled = true;
  };
}

/** The file name as plain text. The extension stays in the name; it is not a separate type pill. */
export function AssetName({
  filename,
  className,
  oneLine = false,
}: {
  filename: string;
  className?: string;
  /** One line: the name is cut with an ellipsis (the sticky strip). */
  oneLine?: boolean;
}) {
  return (
    <span className={oneLine ? `flex min-w-0 items-center ${className ?? ""}` : className}>
      <span className={oneLine ? "min-w-0 truncate" : "break-all"}>{filename}</span>
    </span>
  );
}

/**
 * Purpose-sized picture from the image engine. Skeleton while loading — no LQ/BlurHash overlay.
 * `src` is a finished, server-signed URL (one of `MediaUrls`); never add transforms here.
 */
const CARD_ICONS = { image: FileImage, video: FileVideo, audio: FileAudio, archive: FileArchive, document: FileText } as const;

/**
 * Icon, extension, and type for a file with no preview picture (a type the image engine cannot
 * draw, or a file over its size cap). Download still gives the original.
 */
export function FileTypeTile({ name }: { name: string }) {
  const card = fileTypeCard(name);
  const Icon = CARD_ICONS[card.kind];
  return (
    <span className="absolute inset-0 flex flex-col items-center justify-center gap-1 px-2 text-center">
      <Icon className="h-8 w-8 text-ink-muted" aria-hidden />
      <span className="text-xs font-medium text-ink-muted">{card.ext || "FILE"}</span>
      <span className="text-[10px] text-ink-faint">{card.label} · no preview</span>
    </span>
  );
}

/** A small picture of the same file shown under a contained preview until the preview is ready. */
export type ThumbPlaceholderSource = {
  /** Signed card thumbnail (`media.grid`), usually already in the browser cache. */
  src: string;
  width: number | null;
  height: number | null;
  /** See-through files: no blurred backdrop behind them. */
  alpha?: boolean;
};

/**
 * Fills a positioned box with the card thumbnail laid out exactly where the contained picture will
 * be drawn: the crop the card shows in its true place, and a blurred copy filling the edges it cut.
 */
export function ThumbPlaceholder({ source }: { source: ThumbPlaceholderSource }) {
  const aspect = source.width && source.height ? source.width / source.height : null;
  const crop = aspect ? thumbCropBox(aspect) : null;
  return (
    <span aria-hidden className="pointer-events-none absolute inset-0 flex items-center justify-center [container-type:size]">
      <span
        className="relative block overflow-hidden"
        style={
          aspect
            ? { width: `min(100cqw, calc(100cqh * ${aspect}))`, height: `min(100cqh, calc(100cqw / ${aspect}))` }
            : { width: "100%", height: "100%" }
        }
      >
        {!crop ? (
          /* Size unknown: the thumbnail as it is, centred. */
          /* eslint-disable-next-line @next/next/no-img-element -- same signed thumbnail the card used */
          <img src={source.src} alt="" className="absolute inset-0 h-full w-full object-contain" />
        ) : source.alpha ? null : (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={source.src} alt="" className="absolute inset-0 h-full w-full scale-110 object-cover blur-xl" />
        )}
        {crop ? (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img
            src={source.src}
            alt=""
            className="absolute object-cover"
            style={{ left: `${crop.left}%`, top: `${crop.top}%`, width: `${crop.width}%`, height: `${crop.height}%` }}
          />
        ) : null}
      </span>
    </span>
  );
}

export function AssetImage({
  src,
  alt,
  filename,
  className,
  objectFit = "cover",
  matte = "white",
  placeholder = null,
  onReady,
  priority = false,
  style,
  srcSet,
  sizes,
}: {
  src: string;
  /** Grid tiles: the 400 and 800 px thumbnails, picked by `sizes` (item 4). */
  srcSet?: string;
  sizes?: string;
  alt: string;
  /** Named on the file-type card when there is no picture (alt is often "" next to a visible name). */
  filename?: string;
  className?: string;
  /** Inline sizing (the file page's fitted preview box). */
  style?: CSSProperties;
  objectFit?: "cover" | "contain";
  matte?: ImageMatte;
  /** Contained previews only: the card thumbnail to show until `src` has decoded. */
  placeholder?: ThumbPlaceholderSource | null;
  /** Called once `src` has decoded. */
  onReady?: () => void;
  /** Above-the-fold picture. Grid tiles stay lazy so they do not compete with navigation. */
  priority?: boolean;
}) {
  const fit = objectFit === "contain" ? "object-contain" : "object-cover";
  const [loadedSrc, setLoadedSrc] = useState<string | null>(null);
  const [shownSrc, setShownSrc] = useState<string | null>(null);
  const ready = loadedSrc === src;
  const matteClass = matteClassName(matte);
  const showPlaceholder = Boolean(placeholder?.src) && shownSrc !== src;

  const onReadyRef = useRef(onReady);
  useEffect(() => {
    onReadyRef.current = onReady;
  });
  useEffect(() => {
    if (!ready) return;
    onReadyRef.current?.();
    // Keep the thumbnail under the preview while it fades in, then drop it (see-through files).
    const timer = window.setTimeout(() => setShownSrc(src), 260);
    return () => window.clearTimeout(timer);
  }, [ready, src]);

  useEffect(() => {
    if (!src || !priority) return;
    return decodeSrc(src, () => setLoadedSrc(src));
  }, [priority, src]);

  if (priority && src) preload(src, { as: "image", fetchPriority: "high" });

  // No picture to show (a big file kept only in Storage): a file-type card instead.
  if (!src) {
    return (
      <span className={`relative block overflow-hidden bg-canvas ${className ?? ""}`} style={style}>
        <FileTypeTile name={filename || alt} />
      </span>
    );
  }

  return (
    <span
      className={`${matteClass} relative block overflow-hidden ${ready || showPlaceholder ? "" : "asset-skeleton"} ${className ?? ""}`}
      style={style}
    >
      {showPlaceholder && placeholder ? <ThumbPlaceholder source={placeholder} /> : null}
      {/* eslint-disable-next-line @next/next/no-img-element -- the image engine already serves sized derivatives */}
      <img
        src={src}
        srcSet={srcSet}
        sizes={srcSet ? sizes : undefined}
        alt={alt}
        decoding="async"
        loading={priority ? "eager" : "lazy"}
        fetchPriority={priority ? "high" : "auto"}
        ref={(node) => {
          if (node?.complete && node.naturalWidth > 0) setLoadedSrc(src);
        }}
        onLoad={() => setLoadedSrc(src)}
        className={`absolute inset-0 h-full w-full ${fit} transition-opacity duration-150 ease-out motion-reduce:transition-none ${
          ready ? "opacity-100" : "opacity-0"
        }`}
      />
    </span>
  );
}

export function AssetViewer({
  src: fullSrc,
  mime,
  filename,
  source,
  caption,
  onClose: onCloseNow,
  onPrev,
  onNext,
  fileHref,
}: {
  /** Finished, server-signed URL (usually `media.full`). */
  src: string;
  mime: string;
  filename: string;
  source?: string;
  /** A short line under the name, such as "Page 2 of 12" for a PDF. */
  caption?: string;
  onClose: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  fileHref?: string;
}) {
  // A short fade in and out (item 18).
  const { closing, close: onClose } = useClosing(onCloseNow);
  const [loadedFull, setLoadedFull] = useState<string | null>(null);
  const [matte, setMatte] = useImageMatte();
  const fullReady = Boolean(fullSrc) && loadedFull === fullSrc;
  const alpha = hasAlpha(mime, filename);
  const matteClass = alpha ? MATTE_CLASS[matte] : "bg-canvas";

  useEffect(() => (fullSrc ? decodeSrc(fullSrc, () => setLoadedFull(fullSrc)) : undefined), [fullSrc]);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
      if (e.key === "ArrowLeft") onPrev?.();
      if (e.key === "ArrowRight") onNext?.();
    }
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose, onPrev, onNext]);

  if (fullSrc) preload(fullSrc, { as: "image", fetchPriority: "high" });

  return createPortal(
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="asset-viewer-title"
      data-closing={closing ? "" : undefined}
      className="overlay-motion fixed inset-0 z-50 flex items-center justify-center bg-scrim/85 p-4 backdrop-blur-sm"
      onClick={() => onClose()}
    >
      <div
        className="overlay-panel-motion flex max-h-[92vh] w-full max-w-6xl flex-col overflow-hidden rounded-xl bg-surface shadow-pop"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3">
          <div className="min-w-0 flex-1">
            <p id="asset-viewer-title" className="font-semibold text-ink">
              <AssetName filename={filename} />
            </p>
            {caption ? <p className="text-sm text-ink-muted" aria-live="polite">{caption}</p> : null}
            {source ? <p className="text-sm text-ink-muted">source {source}</p> : null}
          </div>
          {alpha ? <MatteToggle matte={matte} onChange={setMatte} /> : null}
          {onPrev ? (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onPrev}>
              Previous
            </button>
          ) : null}
          {onNext ? (
            <button type="button" className="btn btn-secondary btn-sm" onClick={onNext}>
              Next
            </button>
          ) : null}
          {fileHref ? (
            <a href={fileHref} className="btn btn-ghost btn-sm">
              Open file page
            </a>
          ) : null}
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
            Close <span className="kbd ml-1">Esc</span>
          </button>
        </div>
        <div className={`flex min-h-0 flex-1 items-center justify-center overflow-auto ${matteClass}`}>
          {fullReady ? (
            /* eslint-disable-next-line @next/next/no-img-element */
            <img
              src={fullSrc}
              alt={filename}
              decoding="async"
              fetchPriority="high"
              className="max-h-[75vh] max-w-full object-contain"
            />
          ) : fullSrc ? (
            <div className="asset-skeleton m-8 min-h-64 min-w-64 rounded-md" />
          ) : (
            // No picture of this type of file: its file card, never an endless skeleton.
            <span className="relative m-8 block h-64 w-64">
              <FileTypeTile name={filename} />
            </span>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * Size of the file page's preview box when the picture's shape is unknown. The loading placeholder
 * uses it too, so nothing moves. Smaller since batch 10-29b (item 10), so the header, the preview, and
 * the start of the details fit on one screen.
 */
export const HERO_BOX_CLASS = "h-[var(--hero-max-h)] w-full";

/**
 * Fitted preview box (item 11): exactly the picture's shape. Its frame (`.hero-fitted-frame` with
 * `heroFittedStyle`) sets the width: at most --hero-max-h tall and the column wide.
 */
export const HERO_FITTED_CLASS = "hero-fitted-box";

export function heroFittedStyle(aspect: number): CSSProperties {
  return { "--hero-ar": String(aspect) } as CSSProperties;
}

/** Full-size preview for the current (or selected) version. Images stay in-app. */
/** One page of a PDF from GET /api/assets/[id]/pdf-pages (signed on the server). */
type PdfPage = { page: number; detail: string; full: string };

/**
 * Every page of a PDF on the file page (Oct 27, 2026, item 10). Page 1 is the preview the page
 * already has; the other pages' signed pictures are asked for once the preview is in.
 */
function usePdfPages(href: string | null): {
  pages: PdfPage[];
  count: number | null;
  capped: boolean;
  loaded: boolean;
  /** Ask for the window holding this page, when its picture is not here yet (item 6). */
  need: (page: number) => void;
} {
  type State = { href: string | null; byPage: Map<number, PdfPage>; shown: number; count: number | null; capped: boolean };
  const [state, setState] = useState<State>({ href: null, byPage: new Map(), shown: 0, count: null, capped: false });
  const asked = useRef(new Set<string>());
  const hrefRef = useRef(href);
  const load = useCallback((target: string, from: number, signal?: AbortSignal) => {
    const window = pdfWindowFor(from);
    const key = `${target}#${window.from}`;
    if (asked.current.has(key)) return;
    asked.current.add(key);
    void fetch(`${target}?from=${window.from}&limit=${window.limit}`, { signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { pages?: PdfPage[]; count?: number | null; capped?: boolean; shown?: number } | null) => {
        if (signal?.aborted || hrefRef.current !== target) return;
        const pages = Array.isArray(data?.pages) ? data.pages : [];
        setState((before) => {
          const byPage = before.href === target ? new Map(before.byPage) : new Map<number, PdfPage>();
          for (const page of pages) byPage.set(page.page, page);
          // A refusal or an error on the first window leaves page 1 (the preview the page already has).
          const shown = before.href === target ? before.shown : typeof data?.shown === "number" ? data.shown : pages.length;
          return {
            href: target,
            byPage,
            shown,
            count: before.href === target ? before.count : (data?.count ?? null),
            capped: before.href === target ? before.capped : data?.capped === true,
          };
        });
      })
      .catch(() => {
        asked.current.delete(key);
        if (!signal?.aborted && hrefRef.current === target) {
          setState((before) => (before.href === target ? before : { href: target, byPage: new Map(), shown: 0, count: null, capped: false }));
        }
      });
  }, []);
  useEffect(() => {
    hrefRef.current = href;
    if (!href) return;
    const ac = new AbortController();
    asked.current = new Set();
    load(href, 1, ac.signal);
    return () => ac.abort();
  }, [href, load]);
  const need = useCallback(
    (page: number) => {
      if (!href || state.href !== href || page < 1 || page > state.shown || state.byPage.has(page)) return;
      load(href, page);
    },
    [href, load, state],
  );
  if (state.href !== href) return { pages: [], count: null, capped: false, loaded: false, need };
  // Every page offered, in order; pages whose window has not come yet have no pictures.
  const pages = Array.from({ length: state.shown }, (_, index) => state.byPage.get(index + 1) ?? { page: index + 1, detail: "", full: "" });
  return { pages, count: state.count, capped: state.capped, loaded: true, need };
}

/** Previous / Next and a page picker, floating over the bottom of the PDF preview. */
function PdfPager({
  page,
  total,
  capped,
  count,
  onPage,
}: {
  page: number;
  total: number;
  capped: boolean;
  count: number | null;
  onPage: (page: number) => void;
}) {
  return (
    <div
      className="pdf-pager absolute bottom-3 left-1/2 z-10 flex -translate-x-1/2 items-center gap-1 rounded-full border border-border bg-surface/95 px-1.5 py-1 text-sm text-ink shadow-pop backdrop-blur"
      role="group"
      aria-label="PDF pages"
    >
      <button
        type="button"
        className="btn btn-ghost btn-sm btn-icon"
        disabled={page <= 1}
        aria-label="Previous page"
        onClick={() => onPage(page - 1)}
      >
        <ChevronLeft aria-hidden />
      </button>
      <label className="flex items-center gap-1.5 px-1">
        <span>Page</span>
        <select
          className="field h-7 py-0 pr-7 pl-2 text-sm"
          value={page}
          aria-label="Page"
          onChange={(event) => onPage(Number(event.target.value))}
        >
          {Array.from({ length: total }, (_, index) => (
            <option key={index + 1} value={index + 1}>
              {index + 1}
            </option>
          ))}
        </select>
        <span className="whitespace-nowrap text-ink-muted">
          of {total}
          {capped && count ? ` (first ${total} of ${count})` : ""}
        </span>
      </label>
      <button
        type="button"
        className="btn btn-ghost btn-sm btn-icon"
        disabled={page >= total}
        aria-label="Next page"
        onClick={() => onPage(page + 1)}
      >
        <ChevronRight aria-hidden />
      </button>
    </div>
  );
}

export function AssetPreview({
  version,
  source,
  viewAssetId,
  hero = false,
  heroAspect = null,
  placeholder = null,
  pdfPagesHref = null,
}: {
  version: { media: MediaUrls; mime_type: string; filename: string };
  /** File page: the picture's shape, so the box hugs it (lib/asset-page-rules.ts `heroAspect`). */
  heroAspect?: number | null;
  source?: string;
  /** When set, opening the fullscreen popup increments this asset's view_count. */
  viewAssetId?: string;
  /** File page: the picture fills the width and can grow to most of the screen. */
  hero?: boolean;
  /** Card thumbnail to show at once while the large preview loads. */
  placeholder?: ThumbPlaceholderSource | null;
  /** A PDF's pages route (GET /api/assets/[id]/pdf-pages): every page can be shown (item 10). */
  pdfPagesHref?: string | null;
}) {
  const [open, setOpen] = useState(false);
  // The full-size copy is only for the zoom view: fetch it once the preview is in, or on hover.
  const [warmFull, setWarmFull] = useState(false);
  const mounted = useSyncExternalStore(emptySubscribe, () => true, () => false);
  const mime = version.mime_type;
  const raster = needsBrowserRaster(mime, version.filename);
  const paged = Boolean(pdfPagesHref) && isPagedPdf(mime, version.filename);
  // Ask for the other pages once the first is in (or on hover), so page 1 is never slower.
  const pdf = usePdfPages(paged && warmFull ? pdfPagesHref : null);
  const [page, setPage] = useState(1);
  // A video source this browser refused (an original type it cannot play): show the still or card.
  const [refusedVideo, setRefusedVideo] = useState<string | null>(null);
  const total = pdf.pages.length;
  const shownPage = Math.min(Math.max(1, page), Math.max(1, total));
  const current = shownPage > 1 ? pdf.pages[shownPage - 1] : null;

  useEffect(() => {
    if (!open || !viewAssetId) return;
    void fetch(`/api/assets/${viewAssetId}/view`, { method: "POST" });
  }, [open, viewAssetId]);

  // The next page's picture is fetched ahead, so Next shows it at once; its address too, when it
  // is in the next window of pages.
  const upcoming = total > shownPage ? pdf.pages[shownPage]?.detail : null;
  if (upcoming) preload(upcoming, { as: "image", fetchPriority: "low" });
  const needPage = pdf.need;
  useEffect(() => {
    if (total > 0) {
      needPage(shownPage);
      needPage(shownPage + 1);
    }
  }, [needPage, shownPage, total]);

  if ((mime.startsWith("image/") || raster) && version.media.detail) {
    // A page whose address is still on its way (a later window) shows the loading box meanwhile.
    const waiting = current != null && !current.detail;
    const detailSrc = current?.detail || version.media.detail;
    const fullSrc = current?.full || version.media.full;
    // The PDF viewer picks each page's size by its zoom, so only other files warm the full-size copy.
    if (!paged && (open || warmFull)) preload(fullSrc, { as: "image", fetchPriority: open ? "high" : "low" });
    const goTo = (next: number) => setPage(Math.min(Math.max(1, next), Math.max(1, total)));
    return (
      <>
        <div className="relative w-full">
          <button
            type="button"
            onClick={() => {
              setWarmFull(true);
              setOpen(true);
            }}
            onPointerEnter={() => setWarmFull(true)}
            className="block w-full cursor-zoom-in"
            aria-label={
              paged
                ? `Open ${version.filename} in the PDF viewer`
                : total > 1
                  ? `View page ${shownPage} of ${version.filename} full size`
                  : `View ${version.filename} full size`
            }
          >
            {waiting ? (
              <span
                className={`asset-skeleton block ${hero ? (heroAspect ? HERO_FITTED_CLASS : HERO_BOX_CLASS) : "h-[22rem] w-full rounded-lg sm:h-[32rem]"}`}
                aria-label={`${version.filename}, page ${shownPage} is loading`}
              />
            ) : (
            <AssetImage
              key={detailSrc}
              src={detailSrc}
              alt={total > 1 ? `${version.filename}, page ${shownPage}` : version.filename}
              objectFit="contain"
              matte={raster || hasAlpha(mime, version.filename) ? "white" : "canvas"}
              className={hero ? (heroAspect ? HERO_FITTED_CLASS : HERO_BOX_CLASS) : "h-[22rem] w-full rounded-lg sm:h-[32rem]"}
              placeholder={shownPage === 1 ? placeholder : null}
              priority={hero}
              onReady={() => setWarmFull(true)}
            />
            )}
          </button>
          {total > 1 ? <PdfPager page={shownPage} total={total} capped={pdf.capped} count={pdf.count} onPage={goTo} /> : null}
        </div>
        {open && mounted && paged ? (
          <PdfViewer
            filename={version.filename}
            // Only the signed page pictures from the pdf-pages route (or this preview's own page 1
            // until they arrive), never the PDF itself, so a watermarked file stays watermarked.
            pages={pdf.pages.length > 0 ? pdf.pages : [{ page: 1, detail: version.media.detail, full: version.media.full }]}
            count={pdf.count}
            capped={pdf.capped}
            loading={!pdf.loaded}
            onNeed={pdf.need}
            startPage={shownPage}
            onClose={(read) => {
              setOpen(false);
              if (pdf.pages.length > 0) goTo(read);
            }}
          />
        ) : null}
        {open && mounted && !paged ? (
          <AssetViewer
            src={fullSrc}
            mime={mime}
            filename={version.filename}
            source={source}
            onClose={() => setOpen(false)}
          />
        ) : null}
      </>
    );
  }
  if (mime.startsWith("video/") && version.media.original && refusedVideo !== version.media.original) {
    const playing = version.media.original;
    return (
      <VideoPlayer
        key={playing}
        src={playing}
        // The still (the grid's poster frame, at preview size) shows at once instead of an empty
        // player, and only the video's first bytes load until someone presses play (item 5).
        poster={version.media.detail || version.media.grid || undefined}
        // The file page's video sits on the soft stage (redesign mix: never a solid black stage).
        className={hero ? "max-h-[var(--hero-max-h)] min-h-[14rem] w-full bg-stage" : "max-h-[32rem] w-full rounded-lg bg-scrim"}
        label={version.filename}
        onRefused={() => setRefusedVideo(playing)}
      />
    );
  }
  if (mime.startsWith("video/")) {
    // No playable source yet (the preview is still being made and this type does not play as it is).
    return (
      <div className="flex min-h-56 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border-strong bg-surface p-6 text-center">
        {version.media.detail ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={version.media.detail} alt={version.filename} className="max-h-[24rem] max-w-full rounded-md object-contain" />
        ) : (
          <FileVideo className="h-10 w-10 text-ink-muted" aria-hidden />
        )}
        <p className="font-medium text-ink">{version.filename}</p>
        <p className="text-sm text-ink-muted">No playable preview of this video yet. Download the original to watch it.</p>
      </div>
    );
  }
  return (
    <div className="flex min-h-56 flex-col items-center justify-center gap-2 rounded-lg border border-dashed border-border-strong bg-surface p-6 text-center">
      <FileText className="h-10 w-10 text-ink-muted" aria-hidden />
      <p className="font-medium text-ink">{version.filename}</p>
      <p className="text-sm text-ink-muted">{version.media.grid ? mime : "No preview for this type of file. Download it to open it."}</p>
    </div>
  );
}
