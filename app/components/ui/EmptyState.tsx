import Link from "next/link";
import type { LucideIcon } from "lucide-react";

export function EmptyState({
  icon: Icon,
  title,
  description,
  action,
}: {
  icon?: LucideIcon;
  title: string;
  description?: React.ReactNode;
  action?: { href: string; label: string };
}) {
  return (
    <div className="empty-state">
      {Icon ? (
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-subtle text-ink-muted">
          <Icon className="h-5 w-5" aria-hidden />
        </span>
      ) : null}
      <div className="space-y-1">
        <p className="text-sm font-semibold text-ink">{title}</p>
        {description ? <p className="max-w-sm text-sm text-ink-muted">{description}</p> : null}
      </div>
      {action ? (
        <Link href={action.href} className="btn btn-primary btn-sm mt-1">
          {action.label}
        </Link>
      ) : null}
    </div>
  );
}
