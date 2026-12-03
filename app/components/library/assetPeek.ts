"use client";

import { useCallback, useEffect, useRef, useState, type FocusEvent, type PointerEvent } from "react";
import { preload } from "react-dom";
import type { MediaUrls } from "@/lib/media";
import type { AssetStatus } from "@/lib/assets";
import type { EmbeddedMetadata } from "@/lib/embedded-metadata";
import type { FactsAsset } from "@/app/components/AssetPageParts";

/**
 * What a Library card already knows about a file, handed to the file page so it can show the
 * card's picture (already in the browser cache) the moment the card is clicked, before the server
 * answers and while the large preview downloads. Memory only, per tab; a hard load starts empty.
 */
export type AssetPeek = {
  id: string;
  filename: string;
  /** Signed card thumbnail (`media.grid`). Empty when the file has no picture. */
  thumb: string;
  width: number | null;
  height: number | null;
  alpha: boolean;
  /** From a Library card or row: enough to draw the header and details while the page loads. */
  card: AssetPeekCard | null;
};

/** What the card's own buttons say this person can do with the file. */
export type PeekAbilities = {
  /** The card offers Download. */
  download: boolean;
  /** Signed in as viewer or above (guests get no More actions). */
  staff: boolean;
  /** Approver or above (Edit labels, the Review back link). */
  approver: boolean;
  /** Admin: the Approved pill and row (batch 10-29b, item 13). Missing reads as not an Admin. */
  admin?: boolean;
  /** Asset expiry is on, so an expired file reads "Expired". */
  expiryEnabled: boolean;
  /** The Library address to go back to (`safeLibraryReturnHref`). */
  returnHref: string;
};

export type AssetPeekCard = PeekAbilities & {
  status: AssetStatus;
  restrictionReason: string | null;
  facts: FactsAsset;
};

/** A Library row as the card has it. Fields are optional so smaller cards (More like this) still warm. */
type WarmSource = {
  id: string;
  filename: string;
  width?: number | null;
  height?: number | null;
  media: Pick<MediaUrls, "grid" | "detail">;
  status?: AssetStatus;
  restriction_reason?: string | null;
  mime_type?: string;
  file_size_bytes?: number;
  created_at?: string;
  facilities?: readonly { id: string; name: string }[];
  tags?: readonly string[];
  uploaded_by?: string | null;
  embedded_metadata?: EmbeddedMetadata | null;
};

function peekCard(asset: WarmSource, can: PeekAbilities | undefined): AssetPeekCard | null {
  if (!can || !asset.status || !asset.mime_type || asset.file_size_bytes == null || !asset.created_at) return null;
  return {
    ...can,
    status: asset.status,
    restrictionReason: asset.restriction_reason ?? null,
    facts: {
      facilities: asset.facilities ?? [],
      tags: asset.tags ?? [],
      mime_type: asset.mime_type,
      file_size_bytes: asset.file_size_bytes,
      width: asset.width ?? null,
      height: asset.height ?? null,
      uploaded_by: asset.uploaded_by ?? null,
      created_at: asset.created_at,
      embedded_metadata: asset.embedded_metadata ?? null,
    },
  };
}

const MAX_PEEKS = 60;
const peeks = new Map<string, AssetPeek>();

export function rememberAssetPeek(peek: AssetPeek): void {
  peeks.delete(peek.id);
  peeks.set(peek.id, peek);
  while (peeks.size > MAX_PEEKS) {
    const oldest = peeks.keys().next().value;
    if (oldest === undefined) break;
    peeks.delete(oldest);
  }
}

export function readAssetPeek(id: string): AssetPeek | null {
  return peeks.get(id) ?? null;
}

/**
 * The visitor is about to open this file (hover, focus, or press): remember the card and start
 * downloading the file page's large preview so it is usually cached by the time the page draws it.
 * `can` comes from a Library card or row; without it the loading view shows only the name and picture.
 */
export function warmAssetPage(asset: WarmSource, alpha: boolean, can?: PeekAbilities): void {
  rememberAssetPeek({
    id: asset.id,
    filename: asset.filename,
    thumb: asset.media.grid,
    width: asset.width ?? null,
    height: asset.height ?? null,
    alpha,
    card: peekCard(asset, can),
  });
  if (asset.media.detail) preload(asset.media.detail, { as: "image" });
}

/** How long the pointer rests on a link before it counts as interest (sweeping across the grid does not). */
const HOVER_INTENT_MS = 120;

/**
 * Link props that prefetch the whole page once someone shows interest: the pointer rests on it or it
 * gets keyboard focus. `warm` runs then, and also on press and click (for example `warmAssetPage`).
 * Before that the link does not prefetch at all: a grid of cards would otherwise queue dozens of
 * requests ahead of the nav links (Next runs only a few prefetches at a time).
 */
export function useOpenIntent(warm?: () => void) {
  const [intent, setIntent] = useState(false);
  const timer = useRef<number | null>(null);
  const warmRef = useRef(warm);
  useEffect(() => {
    warmRef.current = warm;
  });
  useEffect(
    () => () => {
      if (timer.current != null) window.clearTimeout(timer.current);
    },
    [],
  );
  const cancel = useCallback(() => {
    if (timer.current != null) window.clearTimeout(timer.current);
    timer.current = null;
  }, []);
  const show = useCallback(() => {
    cancel();
    warmRef.current?.();
    setIntent(true);
  }, [cancel]);
  return {
    prefetch: intent,
    onPointerEnter: (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || timer.current != null) return;
      timer.current = window.setTimeout(show, HOVER_INTENT_MS);
    },
    onPointerLeave: cancel,
    // A press is followed by the click's own navigation; prefetching then would render the page twice.
    onPointerDown: () => {
      cancel();
      warmRef.current?.();
    },
    // Keyboard focus only: a mouse press focuses the link too.
    onFocus: (event: FocusEvent<HTMLElement>) => {
      if (event.target === event.currentTarget && event.currentTarget.matches(":focus-visible")) show();
    },
    /** Call from the link's own onClick (keyboard Enter does not press the pointer). */
    warmNow: () => warmRef.current?.(),
  };
}
