import Link from "next/link";
import { WORK_ICONS } from "@/app/components/ui/workIcons";
import type { WorkLink } from "@/lib/work-menu-shared";

/**
 * The most used work pages as a row of quiet pills (redesign mix): shown on Admin and Settings so
 * those pages offer quick jumps too. Extra chrome only; the full pages stay as they are.
 */
export function WorkShortcuts({ links, label = "Common work" }: { links: WorkLink[]; label?: string }) {
  if (links.length === 0) return null;
  return (
    <nav aria-label={label} className="mb-6">
      <p className="eyebrow mb-2">{label}</p>
      <ul className="work-shortcuts">
        {links.map((link) => {
          const Icon = WORK_ICONS[link.icon];
          return (
            <li key={link.href}>
              <Link href={link.href} prefetch={true} className="work-shortcut">
                <Icon aria-hidden />
                {link.label}
                {link.badge ? (
                  <span className="badge py-0 tabular-nums" aria-label={`${link.badge} ${link.badgeLabel ?? "new"}`}>
                    {link.badge}
                  </span>
                ) : null}
              </Link>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
