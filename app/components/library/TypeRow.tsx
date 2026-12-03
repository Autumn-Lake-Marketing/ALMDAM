"use client";

import { FileText, Image as ImageIcon, LayoutGrid, Video, type LucideIcon } from "lucide-react";
import type { LibraryType } from "@/lib/library-query";
import type { FacetCounts } from "./facetCounts";

export const TYPE_OPTIONS: { key: LibraryType; label: string; icon: LucideIcon }[] = [
  { key: null, label: "All", icon: LayoutGrid },
  { key: "image", label: "Images", icon: ImageIcon },
  { key: "video", label: "Videos", icon: Video },
  { key: "document", label: "Docs", icon: FileText },
];

export function typeLabel(type: LibraryType): string {
  return TYPE_OPTIONS.find((option) => option.key === type)?.label ?? String(type);
}

/**
 * Type (F2): a thin, icon-led row above the search bar. Each choice has a visible label, so no
 * tooltips. No numbers since batch 10-29b (item 3); a type that would return nothing for the
 * current search (F9) is still greyed.
 * Branding is not a type here: a search shows Branding cards, and "See all Branding logos" opens
 * the Branding page with the same words.
 */
export function TypeRow({
  type,
  counts,
  onPick,
}: {
  type: LibraryType;
  counts: FacetCounts;
  onPick: (type: LibraryType) => void;
}) {
  return (
    <div className="type-row" role="group" aria-label="Type">
      {TYPE_OPTIONS.map((option) => {
        const active = option.key == null ? !type || type === "core" : type === option.key;
        const Icon = option.icon;
        const value =
          counts.type == null ? null : option.key == null ? counts.type.all : option.key === "core" ? null : counts.type[option.key];
        return (
          <button
            key={option.label}
            type="button"
            aria-pressed={active}
            data-empty={value === 0 ? "true" : undefined}
            onClick={() => onPick(option.key)}
          >
            <Icon aria-hidden />
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
