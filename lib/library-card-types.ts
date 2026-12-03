/**
 * Extra Library search cards (client-safe shapes). Pictures are finished, signed URLs from the
 * server (lib/library-cards.ts); nothing else about the files behind a card is sent.
 */

export type LibraryCardKind = "branding" | "collection";

export type LibraryCard = {
  kind: LibraryCardKind;
  id: string;
  title: string;
  /** "3 versions", "12 files". */
  detail: string;
  href: string;
  /** Signed picture for the tile, or null for a plain tile. */
  image: string | null;
  /** Logos sit whole on a matte; collection covers fill the tile. */
  fit: "contain" | "cover";
  matte: "white" | "black";
  /** A see-through logo (PNG): drawn without its empty clear margins (display only). */
  trim?: boolean;
};

export const LIBRARY_CARD_LABEL: Record<LibraryCardKind, string> = {
  branding: "Branding",
  collection: "Collection",
};

export function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}
