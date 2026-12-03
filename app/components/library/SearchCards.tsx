"use client";

import Link from "next/link";
import { FolderOpen, Layers } from "lucide-react";
import { AssetImage } from "@/app/components/AssetPreview";
import { TrimmedLogo } from "@/app/components/TrimmedLogo";
import { LIBRARY_CARD_LABEL, type LibraryCard } from "@/lib/library-card-types";
import { saveLibraryScroll } from "./scroll";

/**
 * A Branding card or collection card in the Library grid: the same square tile as a file, framed
 * so it never reads as a file (decisions of Oct 25, 2026, item 4). Branding cards have a gold
 * frame and a "Branding" label and show the logo whole, in full color; collection cards have a
 * blue frame and a "Collection" label over their cover. Each opens the facility's brand page with
 * that layout picked, or the collection.
 */
export function SearchCardTile({ card, libraryQuery }: { card: LibraryCard; libraryQuery: string }) {
  const Icon = card.kind === "branding" ? Layers : FolderOpen;
  const branding = card.kind === "branding";
  return (
    <li data-library-card tabIndex={-1} className="asset-tile search-card group relative outline-none" data-card-kind={card.kind}>
      <Link
        href={card.href}
        className="block outline-none focus-visible:outline-none"
        title={`${LIBRARY_CARD_LABEL[card.kind]}: ${card.title}`}
        onClick={() => saveLibraryScroll(libraryQuery)}
      >
        <span
          className={`relative flex aspect-square flex-col overflow-hidden ${
            card.fit === "contain" ? (card.matte === "black" ? "bg-black" : "bg-white") : "bg-subtle"
          }`}
        >
          {branding ? (
            <span className="flex min-h-0 flex-1 items-center justify-center px-[11%] pb-1 pt-[18%]">
              {card.image && card.trim ? (
                <TrimmedLogo src={card.image} alt="" className="h-full w-full" />
              ) : card.image ? (
                <AssetImage src={card.image} alt="" matte={card.matte} objectFit="contain" className="h-full w-full" />
              ) : (
                <Icon className="h-8 w-8 text-ink-faint" aria-hidden />
              )}
            </span>
          ) : card.image ? (
            <AssetImage src={card.image} alt="" matte={card.matte} objectFit={card.fit} className="absolute inset-0 h-full w-full" />
          ) : (
            <span className="flex flex-1 items-center justify-center text-ink-faint">
              <Icon className="h-8 w-8" aria-hidden />
            </span>
          )}
          <span className="search-card-label absolute left-2 top-2 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[0.6875rem] font-semibold">
            <Icon className="h-3 w-3" aria-hidden />
            {LIBRARY_CARD_LABEL[card.kind]}
          </span>
          {branding ? (
            <span className="search-card-caption relative block shrink-0 px-2.5 pb-2 pt-1">
              <span className="block truncate text-sm font-semibold leading-tight">{card.title}</span>
              <span className="block truncate text-xs opacity-80">{card.detail}</span>
            </span>
          ) : (
            <span className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/70 via-black/40 to-transparent px-2.5 pb-2 pt-6 text-white">
              <span className="block truncate text-sm font-semibold leading-tight">{card.title}</span>
              <span className="block truncate text-xs text-white/85">{card.detail}</span>
            </span>
          )}
          <span aria-hidden className="search-card-frame" />
          <span aria-hidden className="tile-selected-ring" />
        </span>
      </Link>
    </li>
  );
}

/**
 * "See all Branding logos": after the Branding cards when more logos match than are shown. Opens
 * the Branding page with the same words searched (`/branding?q=`).
 */
export function SeeAllBrandingTile({ href }: { href: string }) {
  return (
    <li data-library-card tabIndex={-1} className="asset-tile search-card group relative outline-none" data-card-kind="branding">
      <Link
        href={href}
        prefetch={true}
        className="relative flex aspect-square w-full flex-col items-center justify-center gap-1.5 bg-subtle px-3 text-center text-sm font-medium text-ink hover:bg-border"
      >
        <Layers className="h-6 w-6 text-secondary" aria-hidden />
        <span>See all Branding logos</span>
        <span className="text-xs font-normal text-ink-muted">Opens Branding with this search</span>
        <span aria-hidden className="search-card-frame" />
      </Link>
    </li>
  );
}
