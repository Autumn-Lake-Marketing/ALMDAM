import Link from "next/link";
import { StatusPill } from "@/app/components/ui/StatusPill";
import type { FeatureFlags } from "@/lib/feature-flags";
import { sectionById, settingHref, SETTINGS } from "@/lib/settings-registry";

export type FlagMeta = { updated_at: string | null; updated_by_email: string | null };

function lastChanged(meta: FlagMeta | undefined): string {
  if (!meta?.updated_at) return "Not changed yet";
  const date = new Date(meta.updated_at);
  const label = Number.isNaN(date.getTime())
    ? meta.updated_at
    : date.toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" });
  return meta.updated_by_email ? `Last changed ${label} by ${meta.updated_by_email}` : `Last changed ${label}`;
}

export function AllFeatures({ flags, meta }: { flags: FeatureFlags; meta: Map<string, FlagMeta> }) {
  const modules = SETTINGS.filter((entry) => entry.module && entry.kind === "flag");
  return (
    <section id="all-features" className="card scroll-mt-[calc(var(--header-h)+0.75rem)] overflow-hidden" aria-labelledby="all-features-heading">
      <div className="card-header">
        <h3 id="all-features-heading" className="section-title">
          All features
        </h3>
      </div>
      <p className="card-section pb-0 text-sm text-ink-muted">
        Read-only. Change a module in its own section so there is one save path.
      </p>
      <ul className="mt-3 divide-y divide-border">
        {modules.map((entry) => {
          const on = flags[entry.id as keyof FeatureFlags] === true;
          const section = sectionById(entry.section);
          return (
            <li key={entry.id} className="flex flex-col gap-2 px-5 py-3 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <p className="font-medium text-ink">{entry.label}</p>
                <p className="text-xs text-ink-muted">{lastChanged(meta.get(entry.id))}</p>
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <StatusPill status={on ? "approved" : "neutral"} label={on ? "On" : "Off"} />
                <Link href={settingHref(entry.id)} className="link text-sm">
                  {section.label} ›
                </Link>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
