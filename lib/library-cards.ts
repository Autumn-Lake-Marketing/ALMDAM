import "server-only";

import type { AppRole } from "./auth-rules";
import type { Collection } from "./collections";
import { coreAssetBrandHref, coreAssetTitle, previewTileMatte } from "./core-layout";
import type { CoreAssetMatch } from "./core-assets";
import { plural, type LibraryCard } from "./library-card-types";
import { mayHaveClearMargins } from "./alpha-trim";
import { presentForClient, type MediaDelivery } from "./media-server";

/**
 * A Branding card: one main logo layout of the facility the words matched (lib/branding-card-rules.ts),
 * in full color, opening the facility's brand page (/branding/brand/<kit id>, or
 * /branding/brand/corporate) with that layout picked. A PNG logo is drawn from the larger preview
 * without its empty clear margins, so it fills the tile.
 */
export function brandingCardForClient(role: AppRole, card: CoreAssetMatch, media: MediaDelivery): LibraryCard {
  const cover = card.cover ? presentForClient(role, card.cover, media) : null;
  const trim = Boolean(cover && card.cover && mayHaveClearMargins(card.cover.mime_type, card.cover.filename));
  return {
    kind: "branding",
    id: card.id,
    title: coreAssetTitle(card),
    detail: plural(card.versions, "version", "versions"),
    href: coreAssetBrandHref(card),
    image: cover ? (trim ? cover.media.detail || cover.media.core : cover.media.core || cover.media.grid) || null : null,
    fit: "contain",
    matte: previewTileMatte(card.cover?.filename, card.cover?.label),
    trim,
  };
}

/** A collection card (S10): opens the collection. */
export function collectionCardForClient(role: AppRole, collection: Collection, media: MediaDelivery): LibraryCard {
  const cover = collection.cover ? presentForClient(role, collection.cover, media) : null;
  return {
    kind: "collection",
    id: collection.id,
    title: collection.name,
    detail: plural(collection.asset_count, "file", "files"),
    href: `/collections/${collection.id}`,
    image: cover ? cover.media.grid || null : null,
    fit: "cover",
    matte: "white",
  };
}
