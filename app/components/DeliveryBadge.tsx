import { InfoTip } from "@/app/components/ui/InfoTip";
import { type DeliveryNote } from "@/lib/core-layout";

function CheckerSquare() {
  return (
    <span className="inline-grid h-3.5 w-3.5 shrink-0 grid-cols-2 overflow-hidden rounded-[2px] border border-border" aria-hidden>
      <span className="bg-neutral-300" />
      <span className="bg-white" />
      <span className="bg-white" />
      <span className="bg-neutral-300" />
    </span>
  );
}

/** How the file will look around the logo: transparent, white, or a print file. */
export function DeliveryBadge({ note }: { note: DeliveryNote }) {
  return (
    <span className="inline-flex items-center gap-1 rounded-full border border-border bg-surface px-2 py-0.5 text-xs font-medium text-ink">
      {note.kind === "transparent" ? <CheckerSquare /> : null}
      {note.label}
      {note.kind === "transparent" ? (
        <InfoTip id="core-transparent-background" label="About transparent background" />
      ) : null}
    </span>
  );
}
