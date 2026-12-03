import { BRAND_SWATCHES } from "@/lib/svg-tint";

/** The four fixed Branding swatches, shown as an accent next to Core headings. */
export function CoreSwatchStrip({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1 ${className}`} aria-label="Branding swatches: Black, White, Orange, Maroon">
      {BRAND_SWATCHES.map((s) => (
        <span
          key={s.id}
          title={`${s.label} ${s.hex}`}
          className="h-3.5 w-3.5 rounded-full border border-border-strong"
          style={{ backgroundColor: s.hex }}
          aria-hidden
        />
      ))}
    </span>
  );
}
