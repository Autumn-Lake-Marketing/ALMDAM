"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Maximize, X, ZoomIn, ZoomOut } from "lucide-react";
import { AssetName } from "@/app/components/AssetPreview";
import { Tooltip } from "@/app/components/ui/Tooltip";
import { useClosing } from "@/app/components/ui/useClosing";
import {
  clampZoom,
  currentPageFromScroll,
  openingZoom,
  pageIndicator,
  pageWidth,
  pickPageSource,
  placeholderAspect,
  stepZoom,
  viewerKeyAction,
  zoomLabel,
} from "@/lib/pdf-viewer-rules";

/** One page from GET /api/assets/[id]/pdf-pages: signed on the server, clean or marked for this person. */
export type PdfViewerPage = { page: number; detail: string; full: string };

const FOCUSABLE = 'button:not([disabled]), select:not([disabled]), [href], input:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * Full-screen reader for a PDF on the file page (Oct 27, 2026, batch b, item 1): every page the
 * pdf-pages route offers, stacked and scrollable, with zoom, fit to width, and "Page N of M". It
 * draws only the page pictures that route returned (lib/pdf-viewer-rules.ts pickPageSource), never
 * the PDF itself or a download, so people who see the file watermarked see every page watermarked.
 * Closes with the X, Esc, or a click outside the pages.
 */
export function PdfViewer({
  filename,
  pages,
  count,
  capped,
  loading,
  startPage = 1,
  onClose,
  onNeed,
}: {
  filename: string;
  pages: PdfViewerPage[];
  /** The whole document's page count (null when the server could not read it). */
  count: number | null;
  /** True when the PDF has more pages than the route offers. */
  capped: boolean;
  /** The page list is still on its way (page 1 is shown meanwhile). */
  loading: boolean;
  startPage?: number;
  /** Called with the page being read, so the inline preview can follow. */
  onClose: (page: number) => void;
  /**
   * A page near the view has no picture address yet (they come a window at a time, item 6):
   * asks for its window.
   */
  onNeed?: (page: number) => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pageRefs = useRef(new Map<number, HTMLDivElement>());
  const [fitWidth, setFitWidth] = useState(0);
  const [zoom, setZoom] = useState<number | null>(null);
  const [current, setCurrent] = useState(Math.max(1, startPage));
  const [near, setNear] = useState<Set<number>>(() => new Set([1, Math.max(1, startPage)]));
  const [aspects, setAspects] = useState<Map<number, number>>(() => new Map());
  const [dpr, setDpr] = useState(1);
  const anchor = useRef<{ page: number; fraction: number } | null>(null);
  const startedAt = useRef(false);
  const currentRef = useRef(current);
  const closeRef = useRef(onClose);

  const shown = pages.length;
  const zoomValue = zoom ?? openingZoom(fitWidth);
  const width = pageWidth(fitWidth, zoomValue);
  // A short fade out before the reader goes (item 18); the page being read is kept for the preview.
  const fadeOut = useClosing((page: number) => closeRef.current(page));
  const fadeClose = fadeOut.close;
  const close = useCallback(() => fadeClose(currentRef.current), [fadeClose]);
  const zoomRef = useRef(zoomValue);
  // Handlers set up once read the latest values through these.
  useLayoutEffect(() => {
    currentRef.current = current;
    closeRef.current = onClose;
    zoomRef.current = zoomValue;
  });

  // Fit to width follows the viewer's width (phones turning, windows resizing).
  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const measure = () => {
      const style = window.getComputedStyle(scroller);
      const padding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
      setFitWidth(Math.max(120, scroller.clientWidth - padding));
      setDpr(window.devicePixelRatio || 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, []);

  const pageTop = useCallback((page: number): number | null => {
    const scroller = scrollRef.current;
    const element = pageRefs.current.get(page);
    if (!scroller || !element) return null;
    return element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
  }, []);

  const scrollToPage = useCallback(
    (page: number, behavior: ScrollBehavior = "auto") => {
      const top = pageTop(page);
      if (top == null || !scrollRef.current) return;
      scrollRef.current.scrollTo({ top: Math.max(0, top - 12), behavior });
      setCurrent(page);
    },
    [pageTop],
  );

  // Open at the page the inline preview was showing.
  useLayoutEffect(() => {
    if (startedAt.current || fitWidth === 0 || shown === 0) return;
    if (startPage > 1 && startPage > shown) return; // wait for the page list
    startedAt.current = true;
    if (startPage > 1) scrollToPage(startPage);
  }, [fitWidth, shown, startPage, scrollToPage]);

  // After a zoom, keep the same spot of the same page in view.
  useLayoutEffect(() => {
    const kept = anchor.current;
    const scroller = scrollRef.current;
    if (!kept || !scroller) return;
    anchor.current = null;
    const top = pageTop(kept.page);
    const element = pageRefs.current.get(kept.page);
    if (top == null || !element) return;
    scroller.scrollTop = top + kept.fraction * element.offsetHeight;
    scroller.scrollLeft = Math.max(0, (scroller.scrollWidth - scroller.clientWidth) / 2);
  }, [width, pageTop]);

  const changeZoom = useCallback(
    (next: number) => {
      const scroller = scrollRef.current;
      const page = currentRef.current;
      const top = pageTop(page);
      const element = pageRefs.current.get(page);
      if (scroller && top != null && element && element.offsetHeight > 0) {
        anchor.current = { page, fraction: (scroller.scrollTop - top) / element.offsetHeight };
      }
      setZoom(clampZoom(next));
    },
    [pageTop],
  );

  // Which pages are near the view: only those get their picture.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const observer = new IntersectionObserver(
      (entries) => {
        const add = entries.filter((entry) => entry.isIntersecting).map((entry) => Number((entry.target as HTMLElement).dataset.page));
        if (add.length === 0) return;
        setNear((before) => {
          if (add.every((page) => before.has(page))) return before;
          const next = new Set(before);
          for (const page of add) next.add(page);
          return next;
        });
      },
      { root: scroller, rootMargin: "150% 0px" },
    );
    for (const element of pageRefs.current.values()) observer.observe(element);
    return () => observer.disconnect();
  }, [shown]);

  // Pages near the view whose addresses have not come yet: ask for their window.
  useEffect(() => {
    if (!onNeed) return;
    for (const page of near) {
      if (pages[page - 1] && !pages[page - 1].detail) onNeed(page);
    }
  }, [near, pages, onNeed]);

  // "Page N of M" follows the scroll.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        const tops: number[] = [];
        for (let page = 1; page <= Math.max(1, shown); page += 1) {
          const top = pageTop(page);
          if (top == null) break;
          tops.push(top);
        }
        setCurrent(currentPageFromScroll(tops, scroller.scrollTop, scroller.clientHeight));
      });
    };
    scroller.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      scroller.removeEventListener("scroll", onScroll);
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [shown, pageTop]);

  // Ctrl + wheel (and trackpad pinch) zooms instead of zooming the whole site.
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      setZoom((before) => clampZoom((before ?? openingZoom(fitWidth)) * Math.exp(-event.deltaY * 0.01)));
    };
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => scroller.removeEventListener("wheel", onWheel);
  }, [fitWidth]);

  // Keys, focus kept inside the dialog, the page behind locked, focus given back on close.
  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    scrollRef.current?.focus({ preventScroll: true });
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    function onKey(event: KeyboardEvent) {
      if (event.key === "Tab" && dialogRef.current) {
        const items = [...dialogRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
        if (items.length === 0) return;
        const first = items[0];
        const last = items[items.length - 1];
        if (event.shiftKey && document.activeElement === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && document.activeElement === last) {
          event.preventDefault();
          first.focus();
        }
        return;
      }
      if (event.metaKey || event.altKey) return;
      const action = viewerKeyAction(event.key);
      if (!action) return;
      const typing = event.target instanceof HTMLInputElement || event.target instanceof HTMLSelectElement;
      if (action === "close") {
        event.preventDefault();
        close();
        return;
      }
      if (typing) return;
      event.preventDefault();
      if (action === "fit") changeZoom(1);
      else changeZoom(stepZoom(zoomRef.current, action));
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prevOverflow;
      opener?.focus({ preventScroll: true });
    };
  }, [close, changeZoom]);
  const list: PdfViewerPage[] = pages;
  const indicator = pageIndicator(current, shown, count, capped);

  return createPortal(
    <div
      ref={dialogRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="pdf-viewer-title"
      data-closing={fadeOut.closing ? "" : undefined}
      className="pdf-viewer overlay-motion fixed inset-0 z-50 flex flex-col bg-scrim/90 backdrop-blur-sm"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface px-3 py-2 sm:px-4">
        <p id="pdf-viewer-title" className="min-w-0 flex-1 truncate font-semibold text-ink">
          <AssetName filename={filename} />
        </p>
        <label className="flex items-center gap-1.5 text-sm text-ink">
          <span>Page</span>
          <select
            className="field h-8 py-0 pr-7 pl-2 text-sm"
            value={Math.min(current, Math.max(1, shown))}
            aria-label={indicator}
            disabled={shown <= 1}
            onChange={(event) => scrollToPage(Number(event.target.value))}
          >
            {Array.from({ length: Math.max(1, shown) }, (_, index) => (
              <option key={index + 1} value={index + 1}>
                {index + 1}
              </option>
            ))}
          </select>
          <span className="whitespace-nowrap text-ink-muted">
            of {Math.max(1, shown)}
            {loading ? "…" : ""}
          </span>
        </label>
        <div className="flex items-center gap-1" role="group" aria-label="Zoom">
          <Tooltip label="Zoom out (−)">
            <button
              type="button"
              className="btn btn-ghost btn-sm btn-icon"
              aria-label="Zoom out"
              disabled={zoomValue <= 0.2501}
              onClick={() => changeZoom(stepZoom(zoomValue, "out"))}
            >
              <ZoomOut aria-hidden />
            </button>
          </Tooltip>
          <span className="w-12 text-center text-sm tabular-nums text-ink-muted" aria-live="polite">
            {zoomLabel(zoomValue)}
          </span>
          <Tooltip label="Zoom in (+)">
            <button
              type="button"
              className="btn btn-ghost btn-sm btn-icon"
              aria-label="Zoom in"
              disabled={zoomValue >= 3.999}
              onClick={() => changeZoom(stepZoom(zoomValue, "in"))}
            >
              <ZoomIn aria-hidden />
            </button>
          </Tooltip>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => changeZoom(1)} aria-pressed={zoomValue === 1}>
            <Maximize aria-hidden className="hidden sm:inline" />
            Fit width
          </button>
        </div>
        <Tooltip label="Close (Esc)">
          <button type="button" className="btn btn-secondary btn-sm btn-icon" aria-label="Close" onClick={close}>
            <X aria-hidden />
          </button>
        </Tooltip>
      </div>
      <div
        ref={scrollRef}
        tabIndex={0}
        aria-label={`${filename}, ${indicator}`}
        className="min-h-0 flex-1 overflow-auto overscroll-contain px-2 py-4 outline-none sm:px-6"
        onClick={(event) => {
          // A click outside the pages (the dark area or the gaps between pages) closes the viewer.
          if (!(event.target as HTMLElement).closest("[data-pdf-page]")) close();
        }}
      >
        <div className="mx-auto flex w-max min-w-full flex-col items-center gap-4">
          {list.map((page) => {
            const aspect = placeholderAspect(page.page, aspects);
            const show = near.has(page.page) && Boolean(page.detail || page.full);
            return (
              <div
                key={page.page}
                data-pdf-page
                data-page={page.page}
                ref={(element) => {
                  if (element) pageRefs.current.set(page.page, element);
                  else pageRefs.current.delete(page.page);
                }}
                className="relative shrink-0 bg-white shadow-pop"
                style={{ width, aspectRatio: String(aspect) }}
              >
                {show ? (
                  // eslint-disable-next-line @next/next/no-img-element -- signed page picture from the pdf-pages route
                  <img
                    src={pickPageSource(page, width, dpr)}
                    alt={`${filename}, page ${page.page}`}
                    decoding="async"
                    draggable={false}
                    className="absolute inset-0 h-full w-full object-contain"
                    onLoad={(event) => {
                      const image = event.currentTarget;
                      if (image.naturalWidth > 0 && image.naturalHeight > 0) {
                        const ratio = image.naturalWidth / image.naturalHeight;
                        setAspects((before) => {
                          if (Math.abs((before.get(page.page) ?? 0) - ratio) < 0.001) return before;
                          const next = new Map(before);
                          next.set(page.page, ratio);
                          return next;
                        });
                      }
                    }}
                  />
                ) : (
                  <span className="asset-skeleton absolute inset-0" aria-hidden />
                )}
              </div>
            );
          })}
          {capped && count && count > shown ? (
            <p className="rounded-md bg-surface px-3 py-2 text-sm text-ink" data-pdf-page>
              This PDF has {count} pages. Only the first {shown} are shown here.
            </p>
          ) : null}
          {loading && shown <= 1 ? (
            <p className="text-sm text-white" aria-live="polite">
              Loading the other pages…
            </p>
          ) : null}
        </div>
      </div>
    </div>,
    document.body,
  );
}
