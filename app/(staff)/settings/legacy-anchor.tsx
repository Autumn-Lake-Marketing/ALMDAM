"use client";

import { useEffect } from "react";
import { usePathname, useRouter } from "next/navigation";
import { legacySettingsTarget } from "@/lib/settings-registry";

/** Sends old /settings#… hashes to the section that now owns them. */
export function LegacyAnchorRedirect() {
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    const hash = window.location.hash;
    if (!hash) return;
    const target = legacySettingsTarget(hash);
    if (!target) return;
    const url = new URL(target, window.location.origin);
    const here = url.pathname === pathname;
    const el = document.getElementById(url.hash.replace(/^#/, ""));
    if (here && (el || url.hash === hash)) return;
    const search = url.search || window.location.search;
    router.replace(`${url.pathname}${search}${url.hash}`);
  }, [pathname, router]);

  return null;
}
