"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Bell,
  Images,
  Inbox,
  Plug,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Users,
  type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  SlidersHorizontal,
  Users,
  Images,
  Share2,
  Bell,
  Sparkles,
  ShieldCheck,
  Plug,
  Inbox,
};

export function SettingsNav({
  items,
}: {
  items: { id: string; href: string; label: string; icon: string }[];
}) {
  const pathname = usePathname() ?? "/settings";
  return (
    <div className="lg:sticky lg:top-[var(--header-h)] lg:self-start">
      <nav aria-label="Settings">
        <div className="flex gap-1 overflow-x-auto pb-1 lg:hidden">
          {items.map((item) => {
            const active = pathname === item.href;
            const Icon = ICONS[item.icon];
            return (
              <Link
                key={item.id}
                href={item.href}
                prefetch={true}
                aria-current={active ? "page" : undefined}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-3 py-1.5 text-sm font-semibold ${
                  active ? "bg-primary text-on-primary" : "text-ink-muted hover:bg-subtle hover:text-ink"
                }`}
              >
                {Icon ? <Icon className="h-4 w-4" aria-hidden /> : null}
                {item.label}
              </Link>
            );
          })}
        </div>
        <div className="hidden lg:flex lg:flex-col lg:gap-0.5">
          {items.map((item) => {
            const active = pathname === item.href;
            const Icon = ICONS[item.icon];
            return (
              <Link
                key={item.id}
                href={item.href}
                prefetch={true}
                aria-current={active ? "page" : undefined}
                className={`inline-flex items-center gap-2.5 rounded-xl px-3 py-2 text-sm font-medium ${
                  active ? "bg-subtle font-semibold text-ink" : "text-ink-muted hover:bg-subtle hover:text-ink"
                }`}
              >
                {Icon ? <Icon className="h-4 w-4" aria-hidden /> : null}
                {item.label}
              </Link>
            );
          })}
        </div>
      </nav>
      <Link href="/account" prefetch={true} className="mt-3 inline-flex text-sm text-ink-muted hover:text-ink lg:mt-4">
        Your account →
      </Link>
    </div>
  );
}
