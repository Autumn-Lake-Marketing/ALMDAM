"use client";

import { Download, ShoppingBag, X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { Tooltip } from "@/app/components/ui/Tooltip";
import { displaySizeLabel, formatLabel, type DownloadFormat } from "@/lib/core-download";
import { RecolorPreview } from "@/app/components/RecolorPreview";
import { AssetImage } from "@/app/components/AssetPreview";
import { DeliveryBadge } from "@/app/components/DeliveryBadge";
import { deliveryForFormat, previewTileMatte } from "@/lib/core-layout";

const STORAGE_KEY = "alm-core-download-tray";

export type CoreTrayItem = {
  id: string;
  kitId: string;
  kitName: string;
  variantKey: string;
  colorLabel: string;
  sizeParam: string;
  sizeLabel: string;
  format: DownloadFormat;
  /** Server-signed Core thumbnail (`media.core`). */
  thumbSrc: string | null;
  thumbMime: string | null;
  thumbFilename: string | null;
  thumbHex: string | null;
  thumbSvg: string | null;
};

type TrayContextValue = {
  tray: CoreTrayItem[];
  /** The tray panel is showing (Oct 27, 2026, item 1: hidden until something is added). */
  open: boolean;
  /** `focus`: move focus into the panel (opened from the Download tray button). */
  openTray: (options?: { focus?: boolean }) => void;
  closeTray: () => void;
  /** Bumped each time the panel is opened with `focus`. */
  focusRequest: number;
  /** Adds the item and opens the panel. */
  addItem: (item: Omit<CoreTrayItem, "id">) => void;
  removeItem: (id: string) => void;
  clearTray: () => void;
  error: string | null;
  downloading: boolean;
  download: () => Promise<void>;
};

const TrayContext = createContext<TrayContextValue | null>(null);

function isFormat(v: unknown): v is DownloadFormat {
  return v === "png" || v === "jpeg" || v === "svg" || v === "pdf";
}

function parseStored(raw: string | null): CoreTrayItem[] {
  if (!raw) return [];
  try {
    const data = JSON.parse(raw) as unknown;
    const rows = Array.isArray(data)
      ? data
      : data && typeof data === "object" && Array.isArray((data as { items?: unknown }).items)
        ? (data as { items: unknown[] }).items
        : [];
    const out: CoreTrayItem[] = [];
    for (const row of rows) {
      if (!row || typeof row !== "object") continue;
      const r = row as Record<string, unknown>;
      if (typeof r.kitId !== "string" || typeof r.variantKey !== "string") continue;
      if (typeof r.sizeParam !== "string" || !isFormat(r.format)) continue;
      out.push({
        id: typeof r.id === "string" ? r.id : crypto.randomUUID(),
        kitId: r.kitId,
        kitName: typeof r.kitName === "string" ? r.kitName : "Kit",
        variantKey: r.variantKey,
        colorLabel: typeof r.colorLabel === "string" ? r.colorLabel : "Color",
        sizeParam: r.sizeParam,
        sizeLabel: typeof r.sizeLabel === "string" ? r.sizeLabel : r.sizeParam,
        format: r.format,
        thumbSrc: typeof r.thumbSrc === "string" ? r.thumbSrc : null,
        thumbMime: typeof r.thumbMime === "string" ? r.thumbMime : null,
        thumbFilename: typeof r.thumbFilename === "string" ? r.thumbFilename : null,
        thumbHex: typeof r.thumbHex === "string" ? r.thumbHex : null,
        thumbSvg: typeof r.thumbSvg === "string" ? r.thumbSvg : null,
      });
    }
    return out.slice(0, 40);
  } catch {
    return [];
  }
}

function filenameFromDisposition(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (star?.[1]) return decodeURIComponent(star[1]);
  const quoted = /filename="([^"]+)"/i.exec(header);
  if (quoted?.[1]) return quoted[1];
  return fallback;
}

function saveBlob(blob: Blob, filename: string) {
  const href = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = href;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(href);
}

function itemCaption(item: CoreTrayItem): string {
  return `${item.colorLabel} · ${displaySizeLabel(item.sizeLabel)} · ${formatLabel(item.format)}`;
}

const trayListeners = new Set<() => void>();
let traySnapshot: CoreTrayItem[] = [];
let trayHydrated = false;

function emitTray() {
  trayListeners.forEach((fn) => fn());
}

function readTrayClient(): CoreTrayItem[] {
  if (!trayHydrated) {
    try {
      traySnapshot = parseStored(localStorage.getItem(STORAGE_KEY));
    } catch {
      traySnapshot = [];
    }
    trayHydrated = true;
  }
  return traySnapshot;
}

function subscribeTray(onStoreChange: () => void) {
  trayListeners.add(onStoreChange);
  return () => {
    trayListeners.delete(onStoreChange);
  };
}

function writeTray(next: CoreTrayItem[]) {
  traySnapshot = next;
  trayHydrated = true;
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ v: 1, items: next }));
  } catch {
    /* quota / private mode */
  }
  emitTray();
}

export function CoreDownloadProvider({ children }: { children: ReactNode }) {
  const tray = useSyncExternalStore(subscribeTray, readTrayClient, (): CoreTrayItem[] => []);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  // Branding pages start with the tray closed; it is not remembered across visits (item 1).
  const [open, setOpen] = useState(false);
  const [focusRequest, setFocusRequest] = useState(0);

  const openTray = useCallback((options?: { focus?: boolean }) => {
    setOpen(true);
    if (options?.focus) setFocusRequest((n) => n + 1);
  }, []);
  const closeTray = useCallback(() => setOpen(false), []);

  const addItem = useCallback((item: Omit<CoreTrayItem, "id">) => {
    // Adding always shows the tray, even when that logo is already in it.
    setOpen(true);
    const cur = readTrayClient();
    if (
      cur.some(
        (i) =>
          i.kitId === item.kitId &&
          i.variantKey === item.variantKey &&
          i.sizeParam === item.sizeParam &&
          i.format === item.format,
      )
    ) {
      return;
    }
    if (cur.length >= 40) return;
    writeTray([...cur, { ...item, id: crypto.randomUUID() }]);
  }, []);

  const removeItem = useCallback((id: string) => {
    writeTray(readTrayClient().filter((t) => t.id !== id));
  }, []);

  const clearTray = useCallback(() => {
    setError(null);
    writeTray([]);
  }, []);

  const download = useCallback(async () => {
    const items = readTrayClient();
    if (items.length === 0) return;
    setError(null);
    setDownloading(true);
    try {
      if (items.length === 1) {
        const item = items[0];
        const res = await fetch(
          `/api/core/${item.kitId}/download?variant=${encodeURIComponent(item.variantKey)}&size=${encodeURIComponent(item.sizeParam)}&format=${item.format}`,
        );
        if (!res.ok) {
          const data = (await res.json().catch(() => ({}))) as { error?: string };
          setError(data.error ?? "Could not download.");
          return;
        }
        const blob = await res.blob();
        saveBlob(
          blob,
          filenameFromDisposition(res.headers.get("Content-Disposition"), `${item.kitName}-download`),
        );
        return;
      }
      const res = await fetch(`/api/core/download`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: items.map((item) => ({
            kitId: item.kitId,
            variant: item.variantKey,
            size: item.sizeParam,
            format: item.format,
          })),
        }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(data.error ?? "Could not download.");
        return;
      }
      const blob = await res.blob();
      saveBlob(blob, filenameFromDisposition(res.headers.get("Content-Disposition"), "core-download.zip"));
    } catch {
      setError("Could not download.");
    } finally {
      setDownloading(false);
    }
  }, []);

  const value = useMemo(
    () => ({ tray, open, openTray, closeTray, focusRequest, addItem, removeItem, clearTray, error, downloading, download }),
    [tray, open, openTray, closeTray, focusRequest, addItem, removeItem, clearTray, error, downloading, download],
  );

  return <TrayContext.Provider value={value}>{children}</TrayContext.Provider>;
}

export function useCoreDownloadTray(): TrayContextValue {
  const ctx = useContext(TrayContext);
  if (!ctx) throw new Error("useCoreDownloadTray must be used under CoreDownloadProvider");
  return ctx;
}

function TrayThumb({ item }: { item: CoreTrayItem }) {
  const tone = previewTileMatte(item.thumbFilename, item.colorLabel);
  const matte = tone === "black" ? "bg-black" : "bg-white";
  if (item.thumbSvg) {
    return (
      <span
        className={`flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded ${matte} [&_svg]:max-h-10 [&_svg]:max-w-10`}
        dangerouslySetInnerHTML={{ __html: item.thumbSvg }}
      />
    );
  }
  if (item.thumbSrc && item.thumbHex) {
    return (
      <span className={`flex h-12 w-12 shrink-0 items-center justify-center overflow-hidden rounded ${matte}`}>
        <RecolorPreview
          src={item.thumbSrc}
          hex={item.thumbHex}
          alt=""
          canvasClassName="max-h-10 max-w-10 object-contain"
        />
      </span>
    );
  }
  if (item.thumbSrc) {
    return (
      <AssetImage
        src={item.thumbSrc}
        alt=""
        objectFit="contain"
        matte={tone}
        className="h-12 w-12 shrink-0 rounded"
      />
    );
  }
  return <span className={`h-12 w-12 shrink-0 rounded border border-border ${matte}`} />;
}

/** The tray's contents: count, items with Remove, Clear all, and Download. Shared by the side panel and the drawer. */
function TrayContents({ headingId }: { headingId: string }) {
  const { tray, removeItem, clearTray, closeTray, error, downloading, download } = useCoreDownloadTray();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 py-2 pr-2 pl-4">
        <h2 id={headingId} className="flex items-center gap-2">
          <ShoppingBag className="h-4 w-4 text-ink-muted" aria-hidden />
          <span className="eyebrow">Download tray</span>
          <span className="badge tabular-nums" aria-live="polite" aria-label={`${tray.length} ${tray.length === 1 ? "item" : "items"} in the tray`}>
            {tray.length}
          </span>
        </h2>
        <Tooltip label="Close the download tray">
          <button type="button" onClick={closeTray} className="btn btn-ghost btn-sm btn-icon" data-tray-close>
            <X aria-hidden />
          </button>
        </Tooltip>
      </div>
      {error ? (
        <p role="alert" className="alert alert-danger mx-4 mb-2">
          {error}
        </p>
      ) : null}
      {tray.length === 0 ? (
        <p className="px-4 pb-4 text-sm text-ink-muted">Pick a logo, color, size, and format, then add it here. Download them all at once.</p>
      ) : (
        <ul className="min-h-0 flex-1 space-y-2 overflow-y-auto px-4 pb-2" aria-labelledby={headingId}>
          {tray.map((item) => (
            <li key={item.id} className="flex items-center gap-2 rounded-lg border border-border bg-subtle py-1.5 pl-1.5 pr-1">
              <TrayThumb item={item} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs font-medium">{item.kitName}</span>
                <span className="block truncate text-xs text-ink-muted">{itemCaption(item)}</span>
                <span className="mt-1 block">
                  <DeliveryBadge note={deliveryForFormat(item.format)} />
                </span>
              </span>
              <Tooltip label="Remove" ariaLabel={`Remove ${item.kitName} ${itemCaption(item)}`}>
                <button
                  type="button"
                  onClick={() => removeItem(item.id)}
                  className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-ink-muted hover:bg-surface hover:text-ink"
                >
                  <X className="h-3.5 w-3.5" aria-hidden />
                </button>
              </Tooltip>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-auto flex flex-wrap items-center gap-2 border-t border-border px-4 py-3">
        <button
          type="button"
          disabled={tray.length === 0 || downloading}
          onClick={() => void download()}
          className="btn btn-primary flex-1"
        >
          <Download aria-hidden />
          {downloading ? "Preparing…" : tray.length > 1 ? `Download ZIP (${tray.length})` : "Download"}
        </button>
        {tray.length > 0 ? (
          <button type="button" className="btn btn-ghost btn-sm" disabled={downloading} onClick={clearTray}>
            Clear all
          </button>
        ) : null}
      </div>
    </div>
  );
}

/**
 * The Branding download tray, like a shopping cart (Oct 26, 2026, item 12; Oct 27, 2026, item 1).
 * Hidden until something is added: "Add to download" slides it in from the right, with the same
 * motion as the upload rail. On wide screens it takes a column on the right of the Branding page
 * (the page narrows while it shows, sticky under the staff bar, its list scrolling on its own); on
 * narrower screens it slides over the page. It shows the count, each picked logo with Remove,
 * Clear all, and Download (a ZIP for two or more), and closes with its X or Escape. Closed with
 * logos in it, a "Download tray" button with the count opens it again. What is in the tray stays
 * in this browser (localStorage); whether it is open does not.
 */
export function CoreDownloadTray() {
  const { tray, open, openTray, closeTray, focusRequest } = useCoreDownloadTray();
  const panelRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const wasOpen = useRef(open);

  // Opened from the Download tray button: focus goes into the panel. Closing puts it back on the
  // button that opened the panel, when that button still shows.
  useEffect(() => {
    if (focusRequest === 0) return;
    panelRef.current?.querySelector<HTMLElement>("[data-tray-close]")?.focus();
  }, [focusRequest]);
  useEffect(() => {
    if (wasOpen.current && !open && panelRef.current?.contains(document.activeElement)) {
      triggerRef.current?.focus();
    }
    wasOpen.current = open;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    function onKey(event: KeyboardEvent) {
      if (event.key !== "Escape") return;
      // Escape closes the tray when focus is in it, or when it covers the page (narrow screens).
      const covering = window.matchMedia("(max-width: 63.98rem)").matches;
      if (covering || panelRef.current?.contains(document.activeElement)) closeTray();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, closeTray]);

  return (
    <>
      {open ? (
        <button
          type="button"
          className="branding-tray-scrim lg:hidden"
          aria-label="Close the download tray"
          tabIndex={-1}
          onClick={closeTray}
        />
      ) : null}
      <aside
        ref={panelRef}
        aria-label="Download tray"
        aria-hidden={!open}
        inert={!open}
        data-open={open ? "true" : "false"}
        className="branding-tray card flex flex-col overflow-hidden"
      >
        <TrayContents headingId="branding-tray-panel" />
      </aside>
      {!open && tray.length > 0 ? (
        <button
          ref={triggerRef}
          type="button"
          className="branding-tray-fab btn btn-primary shadow-pop"
          aria-expanded={false}
          onClick={() => openTray({ focus: true })}
        >
          <ShoppingBag aria-hidden />
          Download tray
          <span className="badge border-on-primary/40 py-0 tabular-nums">{tray.length}</span>
        </button>
      ) : null}
    </>
  );
}

/** The Branding pages and the tray beside them; the column on the right exists only while it is open. */
export function BrandingShell({ children }: { children: ReactNode }) {
  const { open } = useCoreDownloadTray();
  return (
    <div className="branding-shell" data-tray-open={open ? "true" : "false"}>
      <div className="min-w-0">{children}</div>
      <CoreDownloadTray />
    </div>
  );
}
