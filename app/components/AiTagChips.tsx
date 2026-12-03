"use client";

import type { AiTag } from "@/lib/assets";
import { AiTagMark } from "@/app/components/TagList";

export function AiTagChips({
  tags,
  onRemove,
  error,
  emptyLabel,
  heading,
  quiet = false,
}: {
  tags: AiTag[];
  onRemove?: (name: string) => void;
  error?: string | null;
  emptyLabel?: string;
  heading?: string;
  quiet?: boolean;
}) {
  if (tags.length === 0 && !emptyLabel && !error) return null;

  const chipClass = quiet
    ? "inline-flex items-center gap-0.5 rounded border border-transparent bg-canvas px-1 py-px text-[10px] leading-4 text-ink-muted"
    : "inline-flex items-center gap-1 rounded border border-border px-1.5 py-0.5 text-xs";

  return (
    <div className={quiet ? "space-y-1" : "space-y-2"}>
      {heading ? (
        <h3 className={quiet ? "text-[10px] font-medium uppercase tracking-wide text-ink-faint" : "text-sm font-medium text-ink-muted"}>
          {heading}
        </h3>
      ) : null}
      {tags.length === 0 ? (
        emptyLabel ? <p className="text-sm text-ink-muted">{emptyLabel}</p> : null
      ) : (
        <ul className="flex flex-wrap gap-1" aria-label="AI tags">
          {tags.map((t) => (
            <li key={t.name} className={chipClass}>
              <AiTagMark />
              {t.name}
              {onRemove ? (
                <button
                  type="button"
                  aria-label={`Remove AI tag ${t.name}`}
                  onClick={() => onRemove(t.name)}
                  className="text-ink-faint hover:text-ink"
                >
                  ×
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}
