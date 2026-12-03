"use client";

import { useId, useState } from "react";
import { ACCESS_EXPIRY_CHOICES, ACCESS_EXPIRY_LABEL, accessExpiryLabel, type AccessExpiryChoice } from "@/lib/access-expiry-rules";

export type AccessExpiryValue = { choice: AccessExpiryChoice; date: string };

export const NEVER_EXPIRES: AccessExpiryValue = { choice: "never", date: "" };

/**
 * The `expires` field the server takes (lib/access-expiry-rules.ts parseAccessExpiry), or null when
 * a date is still missing. A date means through the end of that day here (the browser's time zone).
 */
export function expiresField(value: AccessExpiryValue): string | null {
  if (value.choice !== "date") return value.choice;
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.date);
  if (!match) return null;
  return new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + 1).toISOString();
}

/** Today in the browser, as YYYY-MM-DD, for the date field's minimum. */
function todayValue(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/**
 * How long access lasts (Oct 29, 2026, item 5): Never (default), 1 day, 1 week, 1 month, or a date
 * (the last day of access). Used when approving a guest's access request and in the Share dialog.
 */
export function AccessExpiryPicker({
  value,
  onChange,
  label = "Access lasts",
  disabled = false,
  compact = false,
}: {
  value: AccessExpiryValue;
  onChange: (value: AccessExpiryValue) => void;
  label?: string;
  disabled?: boolean;
  /** Smaller fields, no visible label (the label stays for screen readers). */
  compact?: boolean;
}) {
  const id = useId();
  const field = compact ? "field h-8 py-0 text-xs" : "field";
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={`${id}-choice`} className={compact ? "sr-only" : "text-sm font-medium text-ink"}>
        {label}
      </label>
      <select
        id={`${id}-choice`}
        className={field}
        value={value.choice}
        disabled={disabled}
        onChange={(event) => onChange({ choice: event.target.value as AccessExpiryChoice, date: value.date })}
      >
        {ACCESS_EXPIRY_CHOICES.map((choice) => (
          <option key={choice} value={choice}>
            {ACCESS_EXPIRY_LABEL[choice]}
          </option>
        ))}
      </select>
      {value.choice === "date" ? (
        <>
          <label htmlFor={`${id}-date`} className="sr-only">
            Last day of access
          </label>
          <input
            id={`${id}-date`}
            type="date"
            className={field}
            min={todayValue()}
            value={value.date}
            disabled={disabled}
            onChange={(event) => onChange({ choice: "date", date: event.target.value })}
          />
        </>
      ) : null}
    </div>
  );
}

/**
 * "Until Oct 30, 2026, 3:15 PM" in the reader's own time zone ("Never expires" with no end). The
 * server renders it in UTC, so the text may change once the page is in the browser.
 */
export function AccessEnds({ expiresAt, lower = false }: { expiresAt: string | null; lower?: boolean }) {
  const label = accessExpiryLabel(expiresAt);
  const text = lower ? label.charAt(0).toLowerCase() + label.slice(1) : label;
  return expiresAt ? (
    <time dateTime={expiresAt} suppressHydrationWarning>
      {text}
    </time>
  ) : (
    <span>{text}</span>
  );
}

/**
 * The end date of an existing grant, with Change: shows "Until …" (or "Never expires") and opens the
 * picker with Save and Cancel. `onSave` gets the `expires` field and resolves true once saved.
 */
export function AccessExpiryEditor({
  expiresAt,
  onSave,
  disabled = false,
  what,
}: {
  expiresAt: string | null;
  onSave: (expires: string) => Promise<boolean>;
  disabled?: boolean;
  /** Whose access, for the button's accessible name ("Change when access ends for Jane"). */
  what: string;
}) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState<AccessExpiryValue>(NEVER_EXPIRES);
  if (!editing) {
    return (
      <span className="inline-flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
        <AccessEnds expiresAt={expiresAt} />
        <button
          type="button"
          className="font-medium text-primary-strong underline-offset-2 hover:underline disabled:opacity-50"
          disabled={disabled}
          aria-label={`Change when access ends for ${what}`}
          onClick={() => {
            setValue(expiresAt ? { choice: "date", date: localDateBefore(expiresAt) } : NEVER_EXPIRES);
            setEditing(true);
          }}
        >
          Change
        </button>
      </span>
    );
  }
  const field = expiresField(value);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <AccessExpiryPicker value={value} onChange={setValue} label={`Access for ${what} lasts`} disabled={disabled} compact />
      <button
        type="button"
        className="btn btn-primary btn-xs"
        disabled={disabled || !field}
        onClick={async () => {
          if (field && (await onSave(field))) setEditing(false);
        }}
      >
        Save
      </button>
      <button type="button" className="btn btn-secondary btn-xs" disabled={disabled} onClick={() => setEditing(false)}>
        Cancel
      </button>
    </span>
  );
}

/** The last day of access in the browser's time zone (the day before the end instant), YYYY-MM-DD. */
function localDateBefore(expiresAt: string): string {
  const at = new Date(Date.parse(expiresAt) - 1);
  if (Number.isNaN(at.getTime())) return "";
  return `${at.getFullYear()}-${String(at.getMonth() + 1).padStart(2, "0")}-${String(at.getDate()).padStart(2, "0")}`;
}
