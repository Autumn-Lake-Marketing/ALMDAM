"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { RouteSkeleton } from "@/app/components/ui/RouteSkeleton";
import { legacySettingsTarget } from "@/lib/settings-registry";

/** `/settings` keeps the query string and follows a legacy hash when one is present. */
export function SettingsIndexRedirect({ fallback }: { fallback: string }) {
  const router = useRouter();
  useEffect(() => {
    const target = legacySettingsTarget(window.location.hash);
    if (!target) {
      router.replace(fallback);
      return;
    }
    const url = new URL(target, window.location.origin);
    const search = url.search || window.location.search;
    router.replace(`${url.pathname}${search}${url.hash}`);
  }, [fallback, router]);
  return <RouteSkeleton variant="list" />;
}
