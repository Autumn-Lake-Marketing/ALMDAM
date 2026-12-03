"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
function matches(pathname: string, href: string): boolean {
  if (href === "/") return pathname === "/" || pathname.startsWith("/assets/");
  return pathname === href || pathname.startsWith(`${href}/`);
}

/** The one tab that is the page being viewed: the longest href that matches (/requests/mine over /requests). */
function currentTab(pathname: string, hrefs: string[]): string | null {
  let best: string | null = null;
  for (const href of hrefs) if (matches(pathname, href) && (!best || href.length > best.length)) best = href;
  return best;
}

/**
 * The page tabs under the staff bar: Atrium's text-only pills; the current page is a filled ink pill
 * (`.staff-tab` in app/globals.css). Library, Branding, and Collections, then (for everyone but
 * admins, who have the Work menu beside this row) the work pages the person can open, with counts.
 * The row scrolls sideways on a phone.
 */
export function StaffNav({
  items,
}: {
  items: { href: string; label: string; badge?: number; badgeLabel?: string }[];
}) {
  const pathname = usePathname() ?? "/";
  const current = currentTab(
    pathname,
    items.map((item) => item.href),
  );
  return (
    <nav aria-label="Main" className="staff-tabs">
      {items.map((item) => {
        const active = item.href === current;
        return (
          <Link
            key={item.href}
            href={item.href}
            prefetch={true}
            aria-current={active ? "page" : undefined}
            className="staff-tab"
          >
            {item.label}
            {item.badge ? (
              <span className="badge py-0 tabular-nums" aria-label={`${item.badge} ${item.badgeLabel ?? "new"}`}>
                {item.badge}
              </span>
            ) : null}
          </Link>
        );
      })}
    </nav>
  );
}
