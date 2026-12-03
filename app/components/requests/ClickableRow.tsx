"use client";

import { useRouter } from "next/navigation";
import type { ReactNode } from "react";

/** Whole row opens `href`. Inner links stop the click so they are not nested anchors. */
export function ClickableRow({ href, label, children }: { href: string; label: string; children: ReactNode }) {
  const router = useRouter();
  return (
    <tr
      tabIndex={0}
      className="cursor-pointer"
      aria-label={label}
      onClick={() => router.push(href)}
      onKeyDown={(event) => {
        if (event.target !== event.currentTarget) return;
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          router.push(href);
        }
      }}
    >
      {children}
    </tr>
  );
}
