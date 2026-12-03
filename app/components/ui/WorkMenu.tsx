"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, LayoutGrid } from "lucide-react";
import { useDismiss } from "@/app/components/ui/useDismiss";
import { WORK_ICONS } from "@/app/components/ui/workIcons";
import { hasWorkItems, workMenuActive, workMenuBadge, type WorkGroup } from "@/lib/work-menu-shared";

/** The one link that is the page being viewed: the longest href that matches (so /admin/access is People & access, not Admin). */
function currentHref(pathname: string, groups: WorkGroup[]): string | null {
  let best: string | null = null;
  for (const link of groups.flatMap((group) => group.links)) {
    if ((pathname === link.href || pathname.startsWith(`${link.href}/`)) && (!best || link.href.length > best.length)) best = link.href;
  }
  return best;
}

/**
 * The header's Work button (Bento's mega-menu, in Atrium colours): Queues (Review, Requests,
 * Releases), Insights, and Admin destinations the person can open (lib/work-menu-rules.ts). Since
 * Nov 10, 2026 the Review, Requests, Releases, and Admin tabs live only here. Someone with none of
 * them gets their own requests and Help, with a line saying why. A disclosure, not an ARIA menu: the
 * panel holds ordinary links in labelled lists, so Tab and screen readers treat them as links.
 * Escape or a press outside closes it and returns focus to the button; following a link closes it.
 */
export function WorkMenu({ groups }: { groups: WorkGroup[] }) {
  const pathname = usePathname() ?? "/";
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  const badge = workMenuBadge(groups);
  const active = workMenuActive(pathname, groups);
  const current = currentHref(pathname, groups);
  const onlyYours = !hasWorkItems(groups);

  const close = useCallback(() => {
    setOpen(false);
    buttonRef.current?.focus();
  }, []);
  useDismiss(rootRef, open, close);

  // A link was followed (the address changed): the panel goes away on its own.
  const [shownFor, setShownFor] = useState(pathname);
  if (shownFor !== pathname) {
    setShownFor(pathname);
    if (open) setOpen(false);
  }

  useEffect(() => {
    if (!open) return;
    rootRef.current?.querySelector<HTMLElement>(".work-menu-link")?.focus();
  }, [open]);

  function onPanelKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
    const links = [...(rootRef.current?.querySelectorAll<HTMLElement>(".work-menu-link") ?? [])];
    const index = links.indexOf(document.activeElement as HTMLElement);
    event.preventDefault();
    const step = event.key === "ArrowDown" ? 1 : -1;
    links[(index + step + links.length) % links.length]?.focus();
  }

  if (groups.length === 0) return null;
  return (
    <div
      ref={rootRef}
      className="relative shrink-0"
      onBlur={(event) => {
        if (open && rootRef.current && !rootRef.current.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="work-menu-button"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        data-active={active ? "true" : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <LayoutGrid className="h-4 w-4 text-ink-muted" aria-hidden />
        {/* Phones show the icon and the count; the word stays for screen readers. */}
        <span className="sr-only sm:not-sr-only">Work</span>
        {badge > 0 ? (
          <span className="badge py-0 tabular-nums" aria-label={`${badge} waiting`}>
            {badge}
          </span>
        ) : null}
        <ChevronDown className={`hidden h-4 w-4 text-ink-muted transition-transform sm:block ${open ? "rotate-180" : ""}`} aria-hidden />
      </button>
      {open ? (
        <div
          id={panelId}
          className="work-menu-panel"
          style={{ "--work-cols": groups.length } as React.CSSProperties}
          onKeyDown={onPanelKey}
        >
          {onlyYours ? (
            <p className="work-menu-note">Review, Requests, and Admin show here for the people who use them.</p>
          ) : null}
          {groups.map((group) => (
            <div key={group.id}>
              <p id={`${panelId}-${group.id}`} className="work-menu-heading">
                {group.label}
              </p>
              <ul aria-labelledby={`${panelId}-${group.id}`} className="space-y-0.5">
                {group.links.map((link) => {
                  const Icon = WORK_ICONS[link.icon];
                  return (
                    <li key={link.href}>
                      <Link
                        href={link.href}
                        prefetch={true}
                        className="work-menu-link"
                        aria-current={current === link.href ? "page" : undefined}
                        onClick={() => setOpen(false)}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <Icon className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
                          <span className="truncate">{link.label}</span>
                        </span>
                        {link.badge ? (
                          <b className="work-menu-count" aria-label={`${link.badge} ${link.badgeLabel ?? "new"}`}>
                            {link.badge}
                          </b>
                        ) : null}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
