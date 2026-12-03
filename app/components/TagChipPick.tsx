"use client";

/** Toggle chips for a fixed tag list (preset tags on links / public drop). */
export function TagChipPick({
  options,
  value,
  onToggle,
}: {
  options: string[];
  value: string[];
  onToggle: (tag: string) => void;
}) {
  if (options.length === 0) return null;
  return (
    <div className="mt-2 flex max-h-40 flex-wrap gap-2 overflow-auto">
      {options.map((tag) => {
        const on = value.some((t) => t.toLowerCase() === tag.toLowerCase());
        return (
          <label
            key={tag}
            className={`cursor-pointer rounded-full border px-2.5 py-1 text-xs font-medium transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-focus ${
              on ? "border-ink bg-ink text-canvas" : "border-border-strong bg-surface text-ink hover:bg-subtle"
            }`}
          >
            <input
              type="checkbox"
              className="sr-only"
              checked={on}
              onChange={() => onToggle(tag)}
            />
            {tag}
          </label>
        );
      })}
    </div>
  );
}
