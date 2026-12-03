import Link from "next/link";
import type { ReactNode } from "react";
import type { AppRole } from "@/lib/auth-rules";
import type { FeatureFlags } from "@/lib/feature-flags";
import {
  isSectionControl,
  sectionById,
  sectionEntries,
  settingAnchor,
  settingById,
  type SettingEntry,
  type SettingsSectionId,
} from "@/lib/settings-registry";
import { SaveActions, SettingControl, SettingsDraft } from "./settings-draft";

export function SectionHeading({ section, actions }: { section: SettingsSectionId; actions?: ReactNode }) {
  const meta = sectionById(section);
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <div className="min-w-0 flex-1 basis-64">
        <h2 className="text-lg font-semibold text-ink">{meta.label}</h2>
        <p className="mt-1 text-sm text-ink-muted">{meta.blurb}</p>
      </div>
      {actions ? <div className="shrink-0">{actions}</div> : null}
    </div>
  );
}

export type StatusView = { state: string; href: string; detail?: string | null; linkLabel?: string };

function linkVisible(entry: SettingEntry, flags: FeatureFlags): boolean {
  if (!entry.href) return false;
  if (entry.id === "releases-expiring" && entry.parent) {
    return flags[entry.parent as keyof FeatureFlags] !== false;
  }
  return true;
}

function entryVisible(
  entry: SettingEntry,
  flags: FeatureFlags,
  slots?: Record<string, ReactNode>,
  statusViews?: Record<string, StatusView>,
): boolean {
  if (entry.kind === "panel") return Boolean(slots?.[entry.id]);
  if (entry.kind === "status") return Boolean(statusViews?.[entry.id]);
  if (entry.kind === "link") return linkVisible(entry, flags);
  return isSectionControl(entry);
}

function EntryView({
  entry,
  entries,
  flags,
  slots,
  statusViews,
  linkBadges,
  notes,
  visible,
}: {
  entry: SettingEntry;
  entries: readonly SettingEntry[];
  flags: FeatureFlags;
  slots?: Record<string, ReactNode>;
  statusViews?: Record<string, StatusView>;
  linkBadges?: Record<string, number>;
  notes?: Record<string, string>;
  visible: (entry: SettingEntry) => boolean;
}) {
  const parent = entry.parent ? settingById(entry.parent) : undefined;
  const kids =
    entry.kind === "panel" || entry.kind === "status"
      ? []
      : entries.filter((child) => child.parent === entry.id && visible(child));
  const anchor = settingAnchor(entry);

  let body: ReactNode = null;
  if (entry.kind === "panel") {
    body = <div className="px-5 py-4">{slots?.[entry.id]}</div>;
  } else if (entry.kind === "link" && entry.href) {
    const badge = linkBadges?.[entry.id];
    body = (
      <div className="flex flex-wrap items-center gap-2 px-5 py-3">
        <Link href={entry.href} className="link text-sm">
          {entry.label}
        </Link>
        {typeof badge === "number" ? <span className="badge tabular-nums">{badge}</span> : null}
      </div>
    );
  } else if (entry.kind === "status") {
    const view = statusViews?.[entry.id];
    body = view ? (
      <div className="px-5 py-4">
        <p className="font-medium text-ink">{entry.label}</p>
        <p className="mt-0.5 text-sm text-ink-muted">{view.state}</p>
        {view.detail ? <p className="field-hint mt-1">{view.detail}</p> : null}
        <Link href={view.href} className="link mt-2 inline-flex text-sm">
          {view.linkLabel ?? "Open setting"}
        </Link>
      </div>
    ) : null;
  } else if (isSectionControl(entry) && (entry.kind === "flag" || entry.kind === "string" || entry.kind === "boolean")) {
    body = (
      <SettingControl
        id={entry.id}
        kind={entry.kind}
        label={entry.label}
        description={entry.description}
        helpId={entry.helpId ?? entry.id}
        parentFlagId={parent?.kind === "flag" ? parent.id : undefined}
        parentLabel={parent?.label}
        readOnly={entry.readOnly}
        note={notes?.[entry.id]}
      />
    );
  }

  if (!body) return null;
  return (
    <div id={entry.kind === "panel" ? undefined : anchor} className="scroll-mt-[calc(var(--header-h)+0.75rem)]">
      {body}
      {kids.length > 0 ? (
        <div className="ml-2 border-l border-border pl-5">
          {kids.map((child) => (
            <EntryView
              key={child.id}
              entry={child}
              entries={entries}
              flags={flags}
              slots={slots}
              statusViews={statusViews}
              linkBadges={linkBadges}
              notes={notes}
              visible={visible}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}

export function SectionSettings({
  section,
  flags,
  bypass = "approver",
  slots,
  statusViews,
  linkBadges,
  notes,
  intro,
}: {
  section: SettingsSectionId;
  flags: FeatureFlags;
  bypass?: AppRole;
  /** Shown between the section title and its settings (General's read-only feature list). */
  intro?: ReactNode;
  slots?: Record<string, ReactNode>;
  statusViews?: Record<string, StatusView>;
  linkBadges?: Record<string, number>;
  notes?: Record<string, string>;
}) {
  const entries = sectionEntries(section, "admin");
  const visible = (entry: SettingEntry) => entryVisible(entry, flags, slots, statusViews);
  const ids = new Set(entries.map((entry) => entry.id));
  const roots = entries.filter((entry) => (!entry.parent || !ids.has(entry.parent)) && visible(entry));
  const groups: { group: string | null; entries: SettingEntry[] }[] = [];
  for (const entry of roots) {
    const group = entry.group ?? null;
    const last = groups[groups.length - 1];
    if (last && last.group === group) last.entries.push(entry);
    else groups.push({ group, entries: [entry] });
  }
  const hasControls = entries.some(isSectionControl);
  const body = (
    <div className="space-y-6">
      <SectionHeading section={section} actions={hasControls ? <SaveActions placement="top" /> : undefined} />
      {intro}
      {groups.map((group, index) => (
        <section key={`${group.group ?? "settings"}-${index}`} className="card overflow-hidden">
          {group.group ? (
            <div className="card-header">
              <h3 className="eyebrow">{group.group}</h3>
            </div>
          ) : null}
          <div className="divide-y divide-border">
            {group.entries.map((entry) => (
              <EntryView
                key={entry.id}
                entry={entry}
                entries={entries}
                flags={flags}
                slots={slots}
                statusViews={statusViews}
                linkBadges={linkBadges}
                notes={notes}
                visible={visible}
              />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
  if (!hasControls) return body;
  return (
    <SettingsDraft key={`${JSON.stringify(flags)}|${bypass}`} section={section} flags={flags} bypass={bypass}>
      {body}
    </SettingsDraft>
  );
}
