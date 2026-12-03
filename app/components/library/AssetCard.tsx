"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Download,
  Ellipsis,
  ExternalLink,
  FolderPlus,
  Layers,
  Lock,
  LoaderCircle,
} from "lucide-react";
import { AssetImage, hasAlpha } from "@/app/components/AssetPreview";
import { useTileSizes } from "@/app/components/library/density";
import { tileSrcSet } from "@/lib/tile-size";
import { StatusPill } from "@/app/components/ui/StatusPill";
import { useDismiss } from "@/app/components/ui/useDismiss";
import { Tooltip } from "@/app/components/ui/Tooltip";
import type { MediaUrls } from "@/lib/media";
import { libraryItemHref, libraryItemHrefWithReturn, safeLibraryReturnHref } from "@/lib/library-query";
import { cardDownloadAllowed } from "@/lib/card-download";
import { cardMenuItems } from "@/lib/card-menu-rules";
import { showToast } from "@/app/components/ui/ToastHost";
import { saveLibraryScroll } from "@/app/components/library/scroll";
import { warmAssetPage, type PeekAbilities } from "@/app/components/library/assetPeek";
import { IntentLink } from "@/app/components/library/IntentLink";
import type { Asset } from "@/lib/assets";
import { shiftFromChange } from "@/lib/bulk";
import { ExpiryBadges } from "@/app/components/AssetExpiryCard";

export type CardAsset = Pick<
  Asset,
  | "id"
  | "cloudinary_url"
  | "filename"
  | "mime_type"
  | "file_size_bytes"
  | "status"
  | "facilities"
  | "tags"
  | "created_at"
  | "core_kit_id"
  | "restriction_reason"
  | "expires_at"
  | "expired_at"
  | "phi_open"
  | "smart_match"
  | "width"
  | "height"
  | "has_alpha"
  | "cloudinary_public_id"
> & {
  media: MediaUrls;
  /** Set by the server only for a Guest's file shared with Full access (lib/guest-share-rules.ts). */
  guest_download?: boolean;
};

type CollectionOption = { id: string; name: string; asset_count: number };

let collectionsRequest: Promise<CollectionOption[]> | null = null;

function loadCollections(): Promise<CollectionOption[]> {
  // Only the collections this person may add files to (the route checks again on add).
  collectionsRequest ??= fetch("/api/collections?can=add")
    .then((res) => (res.ok ? res.json() : Promise.reject(new Error("load"))))
    .then((data: { collections?: CollectionOption[] }) => data.collections ?? [])
    .catch((err: unknown) => {
      collectionsRequest = null;
      throw err;
    });
  return collectionsRequest;
}

export function fileExtension(filename: string): string | null {
  const dot = filename.lastIndexOf(".");
  return dot > 0 && dot < filename.length - 1 ? filename.slice(dot + 1).toUpperCase() : null;
}

/** The card's one round button: sized with the tile (`.tile-control` in app/globals.css). */
const menuBtn = "tile-control tile-menu-button";

const menuItemClass =
  "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-sm text-ink hover:bg-subtle focus-visible:bg-subtle disabled:cursor-default";

/** The collections list inside the card menu ("Add to collection"). */
function CollectionsList({ assetId, onBack }: { assetId: string; onBack: () => void }) {
  const [options, setOptions] = useState<CollectionOption[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [added, setAdded] = useState<Set<string>>(() => new Set());

  useEffect(() => {
    let live = true;
    loadCollections().then(
      (list) => {
        if (live) setOptions(list);
      },
      () => {
        if (live) setError("Could not load collections.");
      },
    );
    return () => {
      live = false;
    };
  }, []);

  async function add(c: CollectionOption) {
    setSaving(c.id);
    setError(null);
    const res = await fetch(`/api/collections/${c.id}/assets`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ asset_id: assetId }),
    });
    setSaving(null);
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? "Could not add to collection.");
      return;
    }
    setAdded((cur) => new Set(cur).add(c.id));
  }

  return (
    <>
      <button type="button" role="menuitem" className={menuItemClass} onClick={onBack}>
        <ChevronLeft className="h-4 w-4 text-ink-muted" aria-hidden />
        Add to collection
      </button>
      {error ? <p className="px-2.5 py-2 text-xs text-danger">{error}</p> : null}
      {options == null && !error ? (
        <div className="space-y-1.5 p-2.5" aria-busy="true">
          <div className="asset-skeleton h-4 rounded" />
          <div className="asset-skeleton h-4 w-2/3 rounded" />
        </div>
      ) : null}
      {options && options.length === 0 ? (
        <p className="px-2.5 py-2 text-xs text-ink-muted">No collections you can add files to.</p>
      ) : null}
      {options && options.length > 0 ? (
        <ul className="max-h-64 overflow-y-auto border-t border-border pt-1">
          {options.map((c) => {
            const done = added.has(c.id);
            return (
              <li key={c.id}>
                <button
                  type="button"
                  role="menuitem"
                  disabled={saving === c.id || done}
                  onClick={() => void add(c)}
                  className={menuItemClass}
                >
                  <span className="min-w-0 flex-1 truncate">{c.name}</span>
                  {saving === c.id ? (
                    <LoaderCircle className="h-3.5 w-3.5 animate-spin text-ink-muted" aria-hidden />
                  ) : done ? (
                    <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
                      <Check className="h-3.5 w-3.5" aria-hidden />
                      Added
                    </span>
                  ) : (
                    <span className="text-xs text-ink-faint">{c.asset_count}</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
      <p className="sr-only" aria-live="polite">
        {added.size > 0 ? `Added to ${added.size} ${added.size === 1 ? "collection" : "collections"}.` : ""}
      </p>
    </>
  );
}

/** What the file page's loading view may draw from this card (see `warmAssetPage`). */
export function cardPeekAbilities(
  asset: Pick<CardAsset, "status" | "restriction_reason" | "guest_download">,
  opts: {
    canDownloadFiles: boolean;
    allowExpired: boolean;
    approver: boolean;
    admin?: boolean;
    expiryEnabled: boolean;
    libraryQuery: string;
  },
): PeekAbilities {
  return {
    download: cardDownloadAllowed(asset, opts.canDownloadFiles, opts.allowExpired),
    staff: opts.canDownloadFiles,
    approver: opts.approver,
    admin: opts.admin ?? false,
    expiryEnabled: opts.expiryEnabled,
    returnHref: safeLibraryReturnHref(opts.libraryQuery),
  };
}

/**
 * The card's one 3-dot menu (batch 10-29b, item 7): Download (the original; Other sizes is on the
 * file page, item 8), Add to collection, Request access, Open in new tab, and Copy link, as far as
 * `cardMenuItems` allows. There is no details or full-screen entry: clicking the card opens the file. On a tile it
 * sits top right, sized with the tile, and shows on hover or focus (always on touch screens); in the
 * list view it is always shown.
 */
export function AssetQuickActions({
  asset,
  canCollect,
  placement = "overlay",
  allowExpired = false,
  accessRequests = false,
  canDownloadFiles = true,
}: {
  asset: CardAsset;
  canCollect: boolean;
  placement?: "overlay" | "row";
  allowExpired?: boolean;
  accessRequests?: boolean;
  canDownloadFiles?: boolean;
}) {
  const href = libraryItemHref(asset);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<"menu" | "collections">("menu");
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    setView("menu");
    triggerRef.current?.focus();
  }, []);
  useDismiss(ref, open, close);
  const items = cardMenuItems(asset, { canDownloadFiles, allowExpired, canCollect, accessRequests });

  async function copy() {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/assets/${asset.id}`);
      showToast({ text: "Link copied" });
    } catch {
      /* clipboard blocked */
    }
    close();
  }

  const position =
    placement === "row"
      ? "relative inline-flex"
      : "tile-menu pointer-events-none absolute z-10 opacity-0 transition-opacity duration-150 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100 has-[[aria-expanded=true]]:pointer-events-auto has-[[aria-expanded=true]]:z-30 has-[[aria-expanded=true]]:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100";
  return (
    <div ref={ref} className={position}>
      <Tooltip label="Actions" ariaLabel={`Actions for ${asset.filename}`}>
        <button
          ref={triggerRef}
          type="button"
          className={placement === "row" ? "btn btn-ghost btn-sm btn-icon" : menuBtn}
          aria-haspopup="menu"
          aria-expanded={open}
          onClick={() => {
            setView("menu");
            setOpen((o) => !o);
          }}
        >
          <Ellipsis className="h-4 w-4" aria-hidden />
        </button>
      </Tooltip>
      {open ? (
        <div className="menu-pop card absolute right-0 top-full z-30 mt-1 w-60 overflow-hidden p-1 shadow-pop" role="menu" aria-label={`Actions for ${asset.filename}`}>
          {view === "collections" ? (
            <CollectionsList assetId={asset.id} onBack={() => setView("menu")} />
          ) : (
            items.map((item) => {
              switch (item) {
                case "download":
                  return (
                    <a key={item} href={`/api/assets/${encodeURIComponent(asset.id)}/download?preset=original`} role="menuitem" className={menuItemClass} onClick={() => setOpen(false)}>
                      <Download className="h-4 w-4 text-ink-muted" aria-hidden />
                      Download
                    </a>
                  );
                case "download_kit":
                  return (
                    <Link key={item} href={href} role="menuitem" className={menuItemClass}>
                      <Layers className="h-4 w-4 text-ink-muted" aria-hidden />
                      Download from kit builder
                    </Link>
                  );
                case "add_to_collection":
                  return (
                    <button key={item} type="button" role="menuitem" className={menuItemClass} onClick={() => setView("collections")}>
                      <FolderPlus className="h-4 w-4 text-ink-muted" aria-hidden />
                      <span className="flex-1">Add to collection</span>
                      <ChevronRight className="h-4 w-4 text-ink-faint" aria-hidden />
                    </button>
                  );
                case "request_access":
                  return (
                    <Link key={item} href={`/requests/new?asset=${asset.id}`} role="menuitem" className={menuItemClass}>
                      <Lock className="h-4 w-4 text-ink-muted" aria-hidden />
                      Request access
                    </Link>
                  );
                case "open_new_tab":
                  return (
                    <a key={item} href={href} target="_blank" rel="noopener" role="menuitem" className={menuItemClass} onClick={() => setOpen(false)}>
                      <ExternalLink className="h-4 w-4 text-ink-muted" aria-hidden />
                      Open in new tab
                    </a>
                  );
                case "copy_link":
                  return (
                    <button key={item} type="button" role="menuitem" className={menuItemClass} onClick={() => void copy()}>
                      <Copy className="h-4 w-4 text-ink-muted" aria-hidden />
                      Copy link
                    </button>
                  );
              }
            })
          )}
        </div>
      ) : null}
    </div>
  );
}


function SelectBox({
  filename,
  checked,
  onToggle,
}: {
  filename: string;
  checked: boolean;
  onToggle: (shiftKey: boolean) => void;
}) {
  // The real checkbox covers the whole button (invisible), so a click lands on it directly and
  // keeps its Shift key for range select; the glass circle under it is only the picture.
  return (
    <span className="tile-control tile-select-slot absolute z-20 flex">
      <Tooltip label="Select" ariaLabel={`Select ${filename}`}>
      <input
        type="checkbox"
        checked={checked}
        className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer appearance-none rounded-full opacity-0"
        data-select-asset=""
        // No preventDefault here: cancelling the click of a controlled checkbox makes the browser
        // put the old tick back after React renders, so the tick showed one click late.
        onClick={(event) => event.stopPropagation()}
        onChange={(event) => onToggle(shiftFromChange(event))}
      />
      </Tooltip>
      <span aria-hidden className="tile-select">
        <Check className="h-[60%] w-[60%]" strokeWidth={3} />
      </span>
    </span>
  );
}

/** What kind of file it is, for the Shelves caption under a collection card. */
function shelfKind(mime: string): string {
  if (mime.startsWith("image/")) return "Image";
  if (mime.startsWith("video/")) return "Video";
  if (mime === "application/pdf") return "PDF";
  return "Document";
}

export function AssetCard({
  asset,
  showStatus,
  canCollect,
  selected,
  onToggle,
  selectable = true,
  quickActions = true,
  libraryQuery = "",
  allowExpired = false,
  expiryEnabled = true,
  accessRequests = false,
  canDownloadFiles = true,
  priority = false,
  peekApprover,
  peekAdmin = false,
  caption = false,
}: {
  asset: CardAsset;
  showStatus: boolean;
  canCollect: boolean;
  selected: boolean;
  onToggle: (id: string, shiftKey: boolean) => void;
  selectable?: boolean;
  quickActions?: boolean;
  libraryQuery?: string;
  allowExpired?: boolean;
  expiryEnabled?: boolean;
  accessRequests?: boolean;
  canDownloadFiles?: boolean;
  /** First row of the Library grid: load with the page instead of waiting for lazy. */
  priority?: boolean;
  /** The loading view draws staff look-alike buttons (default: canCollect). */
  peekApprover?: boolean;
  /** The loading view keeps a place for the Approved row (Admins only). */
  peekAdmin?: boolean;
  /**
   * Shelves card (collection pages, redesign mix): the picture on a soft white card with the file
   * name and "facility · kind" under it. Library tiles stay picture-only.
   */
  caption?: boolean;
}) {
  const href = libraryItemHrefWithReturn(asset, libraryQuery);
  const tileSizes = useTileSizes();
  const alpha = hasAlpha(asset.mime_type, asset.filename);
  const statusShown = showStatus && asset.status !== "approved";
  return (
    <li
      data-library-card
      data-selected={selected ? "true" : undefined}
      data-matte={alpha ? "light" : undefined}
      tabIndex={-1}
      className={`asset-tile group relative outline-none${caption ? " shelf-tile" : ""}`}
    >
      <Tooltip label={asset.filename}>
      <IntentLink
        href={href}
        className="block outline-none focus-visible:outline-none"
        warm={
          asset.core_kit_id
            ? undefined
            : () =>
                warmAssetPage(
                  asset,
                  alpha,
                  cardPeekAbilities(asset, { canDownloadFiles, allowExpired, approver: peekApprover ?? canCollect, admin: peekAdmin, expiryEnabled, libraryQuery }),
                )
        }
        onClick={() => saveLibraryScroll(libraryQuery)}
      >
        <span className="relative block overflow-hidden bg-subtle">
          <AssetImage
            src={asset.media.grid}
            // Large tiles get the 800 px copy (item 4); ordinary ones keep the 400 px thumbnail.
            srcSet={tileSrcSet(asset.media)}
            sizes={tileSizes}
            alt={asset.filename}
            matte="white"
            priority={priority}
            objectFit={alpha ? "contain" : "cover"}
            className="asset-tile-image aspect-square w-full"
          />
          {statusShown || (expiryEnabled && (asset.restriction_reason === "asset_expired" || asset.expires_at)) ? (
            <span className="tile-badges absolute flex flex-wrap items-center gap-1" data-after-select={selectable ? "true" : undefined}>
              {statusShown ? (
                <StatusPill
                  status={asset.status}
                  label={expiryEnabled && asset.restriction_reason === "asset_expired" ? "Expired" : undefined}
                  className="shadow-card"
                />
              ) : null}
              {expiryEnabled && (asset.restriction_reason === "asset_expired" || asset.expires_at) ? (
                <ExpiryBadges
                  expiresAt={asset.expires_at}
                  restrictionReason={asset.restriction_reason}
                  status={asset.status}
                  showExpired={asset.status === "approved"}
                />
              ) : null}
            </span>
          ) : null}
          {/* iPhone Photos style: a frosted white wash over the picture while selected. */}
          {selectable ? <span aria-hidden className="select-wash" /> : null}
          <span aria-hidden className="tile-selected-ring" />
        </span>
        {caption ? (
          <span className="shelf-tile-caption">
            <span className="block truncate text-sm font-semibold text-ink">{asset.filename}</span>
            <span className="block truncate text-xs text-ink-faint">
              {asset.facilities.length > 0 ? asset.facilities.map((f) => f.name).join(", ") : "Unassigned"} · {shelfKind(asset.mime_type)}
            </span>
          </span>
        ) : null}
      </IntentLink>
      </Tooltip>
      {selectable ? (
        <SelectBox filename={asset.filename} checked={selected} onToggle={(shiftKey) => onToggle(asset.id, shiftKey)} />
      ) : null}
      {quickActions ? (
        <AssetQuickActions
          asset={asset}
          canCollect={canCollect}
          allowExpired={allowExpired}
          accessRequests={accessRequests}
          canDownloadFiles={canDownloadFiles}
        />
      ) : null}
    </li>
  );
}
