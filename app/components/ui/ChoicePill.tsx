"use client";

import type { ReactNode } from "react";

/**
 * A native radio drawn as a small pill. The input stays in the page (visually hidden), so arrow
 * keys move between pills of the same `name` and screen readers hear a radio group.
 */
export function ChoicePill({
  name,
  checked,
  disabled = false,
  onChange,
  children,
}: {
  name: string;
  checked: boolean;
  disabled?: boolean;
  onChange: () => void;
  children: ReactNode;
}) {
  return (
    <label
      className={`inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-medium has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-primary has-[:focus-visible]:ring-offset-1 ${
        disabled
          ? "cursor-not-allowed border-border bg-canvas text-ink-faint opacity-60"
          : checked
            ? "cursor-pointer border-primary bg-primary-tint text-primary-strong"
            : "cursor-pointer border-border-strong bg-canvas text-ink hover:bg-subtle"
      }`}
    >
      <input
        type="radio"
        name={name}
        className="sr-only"
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      {children}
    </label>
  );
}
