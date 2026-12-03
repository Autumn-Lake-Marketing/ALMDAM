"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { uploadHrefFrom } from "@/lib/upload-return-rules";

/**
 * A link to Upload that remembers the page it was pressed on, query string included (batch 10-28,
 * item 1): `/upload?from=<this page>`. The upload page checks that address on the server and goes
 * back there once the files are on their way. New-tab and modified clicks open plain `/upload`,
 * which returns to the Library.
 */
export function UploadLink({ href = "/upload", className, children }: { href?: string; className?: string; children: ReactNode }) {
  const router = useRouter();
  return (
    <Link
      href={href}
      prefetch={true}
      className={className}
      onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        router.push(uploadHrefFrom(window.location));
      }}
    >
      {children}
    </Link>
  );
}
