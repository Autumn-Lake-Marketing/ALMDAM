/**
 * Accessible on/off switch. The "on" track uses ink. Orange stays on the primary button and focus.
 * A disabled switch still posts its current value so a section save does not flip it.
 */
export function Switch({
  name,
  form,
  checked,
  disabled,
  onChange,
  labelledBy,
  describedBy,
}: {
  name: string;
  form?: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
  labelledBy?: string;
  describedBy?: string;
}) {
  return (
    <span className={`relative inline-flex h-6 w-11 shrink-0 ${disabled ? "opacity-50" : ""}`}>
      <input type="hidden" name="_keys" value={name} form={form} />
      {disabled ? <input type="hidden" name={name} value={checked ? "on" : ""} form={form} /> : null}
      <input
        type="checkbox"
        role="switch"
        name={disabled ? undefined : name}
        value="on"
        form={form}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
        aria-checked={checked}
        aria-labelledby={labelledBy}
        aria-describedby={describedBy}
        className="peer absolute inset-0 z-10 m-0 h-full w-full cursor-pointer appearance-none opacity-0 disabled:cursor-not-allowed"
      />
      <span aria-hidden className="pointer-events-none absolute inset-0 rounded-full bg-border-strong peer-checked:bg-ink" />
      <span
        aria-hidden
        className={`pointer-events-none absolute top-0.5 left-0.5 h-5 w-5 rounded-full bg-surface shadow transition-transform ${checked ? "translate-x-5" : ""}`}
      />
    </span>
  );
}
