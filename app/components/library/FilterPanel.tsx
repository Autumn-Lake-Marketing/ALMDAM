"use client";

import { useEffect, useId, useState } from "react";
import { ChevronRight, Search } from "lucide-react";
import type { LibraryQuery } from "@/lib/library-query";
import type { Facility } from "@/lib/assets";
import type { FacetCounts } from "./facetCounts";
import { creatorKeyLabel } from "@/lib/creator-label-rules";
import { showUsableFilter } from "@/lib/guest-access-request-rules";

export const UNASSIGNED_LABEL = "Unassigned";

/** Long lists show this many rows until "Show all". */
const LIST_PREVIEW = 8;
/** A long list gets a find box from this many options. */
const FIND_FROM = 9;

export type FilterGroupId = "facility" | "creator" | "status";

const OPEN_KEY = "alm-library-filter-groups";

function readOpenGroups(): FilterGroupId[] {
  try {
    const raw = sessionStorage.getItem(OPEN_KEY);
    const parsed = raw ? (JSON.parse(raw) as unknown) : [];
    return Array.isArray(parsed) ? parsed.filter((id): id is FilterGroupId => id === "facility" || id === "creator" || id === "status") : [];
  } catch {
    return [];
  }
}

function writeOpenGroups(ids: FilterGroupId[]) {
  try {
    sessionStorage.setItem(OPEN_KEY, JSON.stringify(ids));
  } catch {
    /* private mode */
  }
}

function Count({ value, dim = false }: { value: number | null | undefined; dim?: boolean }) {
  if (value == null) return <span className="asset-skeleton inline-block h-3 w-5 rounded" aria-hidden />;
  return <span className={`tabular-nums text-xs ${dim ? "text-ink-faint" : "text-ink-muted"}`}>{value.toLocaleString()}</span>;
}

/**
 * One filter group (F1): the header with its arrow is always visible; the options open and close
 * on the shared layout curve (X3). The header shows how many options inside are active.
 */
function FilterGroup({
  title,
  active,
  open,
  animate,
  onToggle,
  children,
}: {
  title: string;
  active: number;
  open: boolean;
  /** False until the remembered groups are restored, so they do not animate open on load. */
  animate: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  const id = useId();
  return (
    <section className="border-b border-border last:border-b-0">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={onToggle}
          className="flex w-full items-center gap-1.5 rounded-md px-1 py-2 text-left text-sm font-medium text-ink hover:bg-subtle"
        >
          <ChevronRight className={`facet-chevron h-3.5 w-3.5 shrink-0 text-ink-muted ${open ? "rotate-90" : ""}`} aria-hidden />
          <span className="flex-1">{title}</span>
          {active > 0 ? (
            <span className="badge py-0 text-primary-strong" aria-label={`${active} active`}>
              {active}
            </span>
          ) : null}
        </button>
      </h3>
      <div
        id={id}
        className="layout-reveal"
        data-open={open ? "true" : "false"}
        data-instant={animate ? undefined : "true"}
        inert={!open}
      >
        <div>
          <div className="pb-2.5 pt-0.5">{children}</div>
        </div>
      </div>
    </section>
  );
}

type Option = { id: string; name: string; n: number | null; italic?: boolean };

/**
 * A long checkbox list (Facility, Creator). Options that would return nothing for the current
 * search are hidden (F9), except ones already picked. A find box shows on long lists.
 */
function CheckList({
  label,
  options,
  selected,
  onToggle,
  findLabel,
}: {
  label: string;
  options: Option[];
  selected: readonly string[];
  onToggle: (id: string) => void;
  findLabel: string;
}) {
  const [find, setFind] = useState("");
  const [showAll, setShowAll] = useState(false);
  const needle = find.trim().toLowerCase();
  const usable = options.filter((option) => selected.includes(option.id) || option.n == null || option.n > 0);
  const matching = usable.filter((option) => !needle || option.name.toLowerCase().includes(needle));
  const listed = needle || showAll ? matching : matching.slice(0, LIST_PREVIEW);
  const hidden = matching.length - listed.length;
  return (
    <>
      {usable.length >= FIND_FROM ? (
        <label className="relative mb-1 block">
          <span className="sr-only">{findLabel}</span>
          <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-ink-faint" aria-hidden />
          <input
            type="search"
            value={find}
            onChange={(event) => setFind(event.target.value)}
            placeholder={findLabel}
            className="field w-full py-1 pl-7 text-xs"
          />
        </label>
      ) : null}
      <ul className="max-h-72 space-y-px overflow-y-auto" aria-label={label}>
        {listed.map((option) => {
          const checked = selected.includes(option.id);
          return (
            <li key={option.id}>
              <label
                className={`flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[0.8125rem] hover:bg-subtle ${
                  checked ? "font-semibold text-ink" : "text-ink-muted"
                }`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => onToggle(option.id)}
                  className="h-3.5 w-3.5 shrink-0 rounded border-border-strong"
                />
                <span className={`min-w-0 flex-1 truncate ${option.italic ? "italic" : ""}`}>{option.name}</span>
                <Count value={option.n} />
              </label>
            </li>
          );
        })}
        {listed.length === 0 ? (
          <li className="px-1.5 py-1 text-xs text-ink-muted">{needle ? "Nothing matches." : "None for this search."}</li>
        ) : null}
      </ul>
      {!needle && (hidden > 0 || showAll) ? (
        <button
          type="button"
          onClick={() => setShowAll((value) => !value)}
          className="mt-0.5 rounded-md px-1.5 py-1 text-xs font-medium text-ink-muted hover:bg-subtle hover:text-ink"
        >
          {showAll ? "Show fewer" : `Show all ${matching.length}`}
        </button>
      ) : null}
    </>
  );
}

/**
 * The Library's filter panel (F1): Facility (F3), Creator (F5), and Status, in that fixed order
 * (F9: groups never move). Type lives in the row above the search bar (F2); Source is no longer a
 * filter (F4). Groups start collapsed; this tab remembers which ones were opened. While any filter
 * is on, the top of the panel says "Filters on: N" on the orange tint, with Clear all.
 */
export function FilterPanel({
  query,
  facilities,
  counts,
  creatorNames,
  apply,
  activeCount,
  onClearAll,
}: {
  query: LibraryQuery;
  facilities: Facility[];
  counts: FacetCounts;
  /**
   * Every Creator display name the Library has learned (URL keys, earlier counts, and the server's
   * names for picked keys), so a picked creator keeps its name when a search matches none of their
   * files, and never shows its key (an email).
   */
  creatorNames: Readonly<Record<string, string>>;
  apply: (patch: Partial<LibraryQuery>) => void;
  /** Filters on now (the chips above the results, Type included). The header shows only above 0. */
  activeCount: number;
  /** Clear all: every filter, Type included; the words stay. */
  onClearAll: () => void;
}) {
  // Collapsed on the server and on the first paint; groups opened earlier in this tab come back
  // right after, without the opening animation.
  const [open, setOpen] = useState<FilterGroupId[]>([]);
  const [animate, setAnimate] = useState(false);
  useEffect(() => {
    const remembered = readOpenGroups();
    // eslint-disable-next-line react-hooks/set-state-in-effect -- restoring a per-tab preference after hydration
    if (remembered.length > 0) setOpen(remembered);
    const frame = requestAnimationFrame(() => setAnimate(true));
    return () => cancelAnimationFrame(frame);
  }, []);
  const toggleGroup = (id: FilterGroupId) =>
    setOpen((current) => {
      const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id];
      writeOpenGroups(next);
      return next;
    });
  const core = query.type === "core";

  const facilityOptions: Option[] = [{ id: "null", name: UNASSIGNED_LABEL, italic: true }, ...facilities].map((facility) => ({
    id: facility.id,
    name: facility.name,
    italic: facility.id === "null",
    n: counts.facility == null ? null : (counts.facility[facility.id] ?? 0),
  }));

  const creatorOptions: Option[] = (counts.creator ?? []).map((row) => ({ id: row.key, name: row.name, n: row.n }));
  for (const key of query.creatorKeys) {
    if (!creatorOptions.some((option) => option.id === key)) {
      creatorOptions.unshift({ id: key, name: creatorKeyLabel(key, creatorNames), n: counts.creator == null ? null : 0 });
    }
  }

  const toggleIn = (list: readonly string[], id: string) => (list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const restrictedCount = counts.restricted;
  const restrictedOn = query.includeRestricted;

  return (
    <div className="text-sm" data-filters-on={activeCount > 0 ? "true" : undefined}>
      {activeCount > 0 ? (
        <div className="filters-on">
          <p className="text-[0.8125rem] font-semibold">Filters on: {activeCount}</p>
          <button
            type="button"
            onClick={onClearAll}
            className="rounded-md px-1.5 py-0.5 text-xs font-semibold underline underline-offset-2 hover:bg-surface"
          >
            Clear all
          </button>
        </div>
      ) : null}
      {showUsableFilter({ limited: counts.limited, on: query.usableOnly }) ? (
        // Always in view (not in a closed group): it is the one filter about what this person may do
        // with the files (batch 10-28, item 3).
        <label className="mb-1 flex cursor-pointer items-start gap-2 rounded-md border-b border-border px-1.5 pb-2.5 pt-1 text-[0.8125rem] text-ink hover:bg-subtle">
          <input
            type="checkbox"
            checked={query.usableOnly}
            onChange={(event) => apply({ usableOnly: event.target.checked })}
            className="mt-0.5 h-3.5 w-3.5 shrink-0"
          />
          <span className="flex-1">
            <span className="block font-medium">Only files I can fully use</span>
            <span className="block text-xs text-ink-muted">Hides watermarked files and files you can&apos;t download.</span>
          </span>
          <Count value={counts.usable} />
        </label>
      ) : null}
      <FilterGroup title="Facility" active={query.facilityIds.length} open={open.includes("facility")} animate={animate} onToggle={() => toggleGroup("facility")}>
        {core ? (
          <p className="px-1.5 text-xs text-ink-muted">Branding kits are not filtered by facility.</p>
        ) : (
          <CheckList
            label="Facilities (any of)"
            findLabel="Find a facility"
            options={facilityOptions}
            selected={query.facilityIds}
            onToggle={(id) => apply({ facilityIds: toggleIn(query.facilityIds, id) })}
          />
        )}
      </FilterGroup>

      <FilterGroup title="Creator" active={query.creatorKeys.length} open={open.includes("creator")} animate={animate} onToggle={() => toggleGroup("creator")}>
        {core ? (
          <p className="px-1.5 text-xs text-ink-muted">Branding kits are not filtered by creator.</p>
        ) : counts.creator != null && creatorOptions.length === 0 ? (
          <p className="px-1.5 text-xs text-ink-muted">No creators for this search.</p>
        ) : (
          <CheckList
            label="Creators (any of)"
            findLabel="Find a creator"
            options={creatorOptions}
            selected={query.creatorKeys}
            onToggle={(id) => apply({ creatorKeys: toggleIn(query.creatorKeys, id) })}
          />
        )}
      </FilterGroup>

      <FilterGroup title="Status" active={restrictedOn ? 1 : 0} open={open.includes("status")} animate={animate} onToggle={() => toggleGroup("status")}>
        <label
          className={`flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 text-[0.8125rem] hover:bg-subtle ${
            restrictedCount === 0 && !restrictedOn ? "text-ink-faint" : "text-ink-muted"
          }`}
        >
          <input
            type="checkbox"
            checked={restrictedOn}
            onChange={(event) => apply({ includeRestricted: event.target.checked })}
            className="h-3.5 w-3.5 shrink-0"
          />
          <span className="flex-1">Also show Restricted</span>
          <Count value={restrictedCount} dim={restrictedCount === 0} />
        </label>
      </FilterGroup>
    </div>
  );
}
