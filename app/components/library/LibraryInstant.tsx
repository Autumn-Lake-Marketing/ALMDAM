"use client";

import type { ComponentProps } from "react";
import { LibraryHome } from "@/app/components/LibraryHome";
import { readLibrary } from "@/app/components/library/snapshot";
import { KeepPreviousPage } from "@/app/components/ui/KeepPreviousPage";
import { RouteSkeleton } from "@/app/components/ui/RouteSkeleton";

/**
 * Shown while the Library page is still streaming. Repeats the grid the visitor just left; with
 * no grid in memory yet, the page the visitor is on stays put (a skeleton only on a full load).
 */
export function LibraryInstant() {
  const snap = readLibrary();
  if (!snap) return <KeepPreviousPage fallback={<RouteSkeleton variant="grid" />} />;
  const props = snap.props as ComponentProps<typeof LibraryHome>;
  return <LibraryHome {...props} holdFacets provisional />;
}
