"use client";

import Link from "next/link";
import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { ChevronDown, LogOut, Moon, UserRound } from "lucide-react";
import { signOut } from "@/app/login/actions";
import { setThemeChoice, useReapplyTheme, useTheme } from "@/app/components/ui/ThemeToggle";
import { useDismiss } from "@/app/components/ui/useDismiss";
import { nameInitials } from "@/lib/account-name";

const itemClass =
  "flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-ink hover:bg-subtle focus-visible:bg-subtle focus-visible:outline-none";

function menuItems(menu: HTMLElement | null): HTMLElement[] {
  return menu ? [...menu.querySelectorAll<HTMLElement>("[role^='menuitem']")] : [];
}

/**
 * The user section of the staff header: avatar and username (never the full email). Opens a menu
 * with Account, the dark mode switch, and Sign out.
 */
export function AccountMenu({ username, email, role }: { username: string; email: string; role: string }) {
  const [open, setOpen] = useState(false);
  const theme = useTheme();
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const focusFirst = useRef(false);
  const menuId = useId();

  useReapplyTheme();

  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);
  useDismiss(rootRef, open, close);

  useEffect(() => {
    if (!open || !focusFirst.current) return;
    focusFirst.current = false;
    menuItems(menuRef.current)[0]?.focus();
  }, [open]);

  function onTriggerKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      focusFirst.current = true;
      if (open) menuItems(menuRef.current)[0]?.focus();
      else setOpen(true);
    }
  }

  function onMenuKey(event: KeyboardEvent<HTMLDivElement>) {
    const items = menuItems(menuRef.current);
    const index = items.indexOf(document.activeElement as HTMLElement);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      items[(index + step + items.length) % items.length]?.focus();
    } else if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      items[event.key === "Home" ? 0 : items.length - 1]?.focus();
    } else if (event.key === "Tab") {
      setOpen(false);
    }
  }

  const dark = theme === "dark";
  return (
    <div ref={rootRef} className="relative">
      <button
        ref={triggerRef}
        type="button"
        className="flex items-center gap-2 rounded-full py-1 pr-2 pl-1 text-ink hover:bg-subtle"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((value) => !value)}
        onKeyDown={onTriggerKey}
      >
        <span
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-secondary-tint text-xs font-bold text-ink"
          aria-hidden
        >
          {nameInitials(username)}
        </span>
        <span className="hidden max-w-[12rem] truncate text-sm font-medium sm:block">{username}</span>
        <span className="sr-only sm:hidden">{username}</span>
        <ChevronDown className="hidden h-4 w-4 text-ink-faint sm:block" aria-hidden />
      </button>
      {open ? (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label="Account"
          className="menu-pop card absolute right-0 z-40 mt-2 w-64 max-w-[calc(100vw-2rem)] p-1 shadow-pop"
          onKeyDown={onMenuKey}
        >
          <div className="px-2.5 pb-2 pt-1.5">
            <p className="truncate text-sm font-medium text-ink">{username}</p>
            <p className="truncate text-xs text-ink-muted">{email}</p>
            <p className="text-xs capitalize text-ink-muted">{role}</p>
          </div>
          <div className="border-t border-border pt-1">
            <Link href="/account" prefetch={true} role="menuitem" className={itemClass} onClick={() => setOpen(false)}>
              <UserRound className="h-4 w-4 text-ink-muted" aria-hidden />
              Account
            </Link>
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={dark}
              className={itemClass}
              onClick={() => setThemeChoice(dark ? "light" : "dark")}
            >
              <Moon className="h-4 w-4 text-ink-muted" aria-hidden />
              <span className="flex-1">Dark mode</span>
              <span
                aria-hidden
                className={`relative h-5 w-9 shrink-0 rounded-full transition-colors ${dark ? "bg-ink" : "bg-border-strong"}`}
              >
                <span
                  className={`absolute top-0.5 h-4 w-4 rounded-full bg-surface shadow-card transition-[left] ${dark ? "left-[1.125rem]" : "left-0.5"}`}
                />
              </span>
            </button>
          </div>
          <form action={signOut} data-leave-guard className="mt-1 border-t border-border pt-1">
            <button type="submit" role="menuitem" className={itemClass}>
              <LogOut className="h-4 w-4 text-ink-muted" aria-hidden />
              Sign out
            </button>
          </form>
        </div>
      ) : null}
    </div>
  );
}
