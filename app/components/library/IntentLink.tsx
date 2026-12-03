"use client";

import Link from "next/link";
import type { ComponentProps } from "react";
import { useOpenIntent } from "@/app/components/library/assetPeek";

/**
 * A Link that prefetches its whole page once the visitor shows interest (pointer rests on it,
 * keyboard focus, or press) and runs `warm` at that moment. See `useOpenIntent`. Pointer and
 * focus handlers passed in (for example by a Tooltip) run as well.
 */
export function IntentLink({
  warm,
  onClick,
  onPointerEnter,
  onPointerLeave,
  onPointerDown,
  onFocus,
  ...props
}: Omit<ComponentProps<typeof Link>, "prefetch"> & { warm?: () => void }) {
  const { warmNow, ...intent } = useOpenIntent(warm);
  return (
    <Link
      {...props}
      prefetch={intent.prefetch}
      onPointerEnter={(event) => {
        intent.onPointerEnter(event);
        onPointerEnter?.(event);
      }}
      onPointerLeave={(event) => {
        intent.onPointerLeave();
        onPointerLeave?.(event);
      }}
      onPointerDown={(event) => {
        intent.onPointerDown();
        onPointerDown?.(event);
      }}
      onFocus={(event) => {
        intent.onFocus(event);
        onFocus?.(event);
      }}
      onClick={(event) => {
        warmNow();
        onClick?.(event);
      }}
    />
  );
}
