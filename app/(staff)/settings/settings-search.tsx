"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { Search } from "lucide-react";
import type { AppRole } from "@/lib/auth-rules";
import { searchSettings } from "@/lib/settings-search";
import { sectionById, settingHref, SETTINGS, type SettingEntry } from "@/lib/settings-registry";
import { confirmLeaveSettings, settingsFormIsDirty } from "./settings-dirty";

export function SettingsSearch({ flags, role }: { flags: Record<string, boolean>; role: AppRole }) {
  const router = useRouter();
  const listId = useId();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const results = useMemo(() => searchSettings(query, SETTINGS, role).slice(0, 8), [query, role]);

  useEffect(() => {
    if (!open) return;
    function onPointer(event: PointerEvent) {
      if (box.current && event.target instanceof Node && !box.current.contains(event.target)) setOpen(false);
    }
    document.addEventListener("pointerdown", onPointer);
    return () => document.removeEventListener("pointerdown", onPointer);
  }, [open]);

  async function go(id: string) {
    const href = settingHref(id);
    const url = new URL(href, window.location.origin);
    if (url.pathname !== window.location.pathname && settingsFormIsDirty() && !(await confirmLeaveSettings())) {
      return;
    }
    setQuery("");
    setOpen(false);
    router.push(href);
    window.setTimeout(() => window.dispatchEvent(new HashChangeEvent("hashchange")), 50);
  }

  const groups: { label: string; items: { entry: SettingEntry; index: number }[] }[] = [];
  for (let index = 0; index < results.length; index += 1) {
    const entry = results[index]!;
    const label = sectionById(entry.section).label;
    const last = groups[groups.length - 1];
    if (last?.label === label) last.items.push({ entry, index });
    else groups.push({ label, items: [{ entry, index }] });
  }

  const trimmed = query.trim();
  const show = open && trimmed.length > 0;

  return (
    <div ref={box} className="relative max-w-xl">
      <label htmlFor="settings-search" className="sr-only">
        Search settings
      </label>
      <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-ink-muted" aria-hidden />
      <input
        id="settings-search"
        role="combobox"
        aria-expanded={show}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={show && results[active] ? `${listId}-${results[active]?.id}` : undefined}
        data-search-input
        value={query}
        placeholder="Search settings"
        className="field w-full pl-9"
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown") {
            event.preventDefault();
            setOpen(true);
            setActive((index) => Math.min(results.length - 1, index + 1));
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            setActive((index) => Math.max(0, index - 1));
          } else if (event.key === "Enter") {
            const hit = results[active];
            if (hit) {
              event.preventDefault();
              void go(hit.id);
            }
          } else if (event.key === "Escape") {
            setQuery("");
            setActive(0);
            setOpen(false);
          }
        }}
      />
      {show ? (
        <div className="absolute z-40 mt-1 w-full overflow-hidden rounded-lg border border-border bg-surface shadow-raised">
          {results.length === 0 ? (
            <p className="px-3 py-2 text-sm text-ink-muted">No settings match &ldquo;{trimmed}&rdquo;</p>
          ) : (
            <ul id={listId} role="listbox" className="max-h-80 overflow-auto py-1">
              {groups.map((group) => (
                <li key={group.label} role="presentation">
                  <p className="px-3 pt-2 pb-1 text-xs font-semibold tracking-wide text-ink-muted uppercase">{group.label}</p>
                  <ul role="group" aria-label={group.label}>
                    {group.items.map(({ entry, index }) => {
                      const crumb = entry.group ? `${group.label} › ${entry.group}` : group.label;
                      const on = entry.kind === "flag" ? flags[entry.id] === true : null;
                      return (
                        <li key={entry.id} role="presentation">
                          <button
                            id={`${listId}-${entry.id}`}
                            type="button"
                            role="option"
                            aria-selected={index === active}
                            className={`flex w-full items-start justify-between gap-3 px-3 py-2 text-left text-sm ${
                              index === active ? "bg-subtle" : "hover:bg-subtle"
                            }`}
                            onMouseEnter={() => setActive(index)}
                            onClick={() => void go(entry.id)}
                          >
                            <span className="min-w-0">
                              <span className="block font-medium text-ink">{entry.label}</span>
                              <span className="block text-xs text-ink-muted">{crumb}</span>
                            </span>
                            {on === null ? null : (
                              <span className="status-pill shrink-0" data-status={on ? "approved" : "neutral"}>
                                {on ? "On" : "Off"}
                              </span>
                            )}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </div>
      ) : null}
    </div>
  );
}
