"use client";

import { useId, useRef, useState } from "react";

export type FacilityOption = { id: string; name: string };

/**
 * Searchable multi-select. Corporate stays first because callers pass
 * listFacilities() which already pins it. `id === "null"` is Unassigned
 * (no join rows). `id === ""` clears the selection (filter "All facilities").
 */
export function FacilityMultiSelect({
  facilities,
  value,
  onChange,
  placeholder = "Select facilities",
  inputClass = "",
}: {
  facilities: FacilityOption[];
  value: string[];
  onChange: (ids: string[]) => void;
  placeholder?: string;
  inputClass?: string;
}) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  const selected = value
    .map((id) => facilities.find((o) => o.id === id))
    .filter((o): o is FacilityOption => o != null && o.id !== "");

  const listId = useId();
  const q = query.toLowerCase();
  const filtered = facilities.filter((o) => {
    if (o.id !== "" && o.id !== "null" && value.includes(o.id)) return false;
    if (q && !o.name.toLowerCase().includes(q)) return false;
    return true;
  });

  function choose(opt: FacilityOption) {
    if (opt.id === "") {
      onChange([]);
    } else if (opt.id === "null") {
      onChange(value.includes("null") ? value.filter((id) => id !== "null") : [...value, "null"]);
    } else {
      onChange(value.includes(opt.id) ? value : [...value, opt.id]);
    }
    setQuery("");
    setOpen(false);
  }

  function remove(id: string) {
    onChange(value.filter((v) => v !== id));
  }

  return (
    <div ref={containerRef} className="relative mt-1">
      <div
        className={`flex min-h-[2.25rem] flex-wrap items-center gap-1 rounded-md border border-border-strong bg-surface px-2 py-1 hover:border-ink-faint focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-focus ${inputClass}`}
      >
        {selected.map((opt) => (
          <span
            key={opt.id}
            className={`inline-flex items-center gap-1 rounded-full border border-border bg-subtle py-0.5 pl-2 pr-1 text-xs font-medium text-ink ${
              opt.id === "null" ? "italic text-ink-muted" : ""
            }`}
          >
            {opt.name}
            <button
              type="button"
              aria-label={`Remove ${opt.name}`}
              onClick={() => remove(opt.id)}
              className="flex h-4 w-4 items-center justify-center rounded-full text-ink-muted hover:bg-border hover:text-ink"
            >
              ×
            </button>
          </span>
        ))}
        <input
          type="text"
          value={query}
          placeholder={selected.length === 0 ? placeholder : "Add another"}
          autoComplete="off"
          className="min-w-[8rem] flex-1 bg-transparent py-0.5 text-sm outline-none focus-visible:outline-none!"
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setTimeout(() => setOpen(false), 150)}
          onKeyDown={(e) => {
            if (e.key === "Escape" && open) {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
            } else if (e.key === "Enter") {
              e.preventDefault();
              const first = filtered.find((o) => o.id !== "");
              if (first) choose(first);
            }
          }}
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          role="combobox"
        />
      </div>

      {open && (
        <ul
          id={listId}
          role="listbox"
          className="absolute z-20 mt-1 max-h-64 w-full overflow-auto rounded-lg border border-border bg-surface py-1 text-sm shadow-pop"
        >
          {filtered.length === 0 ? (
            <li className="px-3 py-2 text-ink-muted">No match</li>
          ) : (
            filtered.map((opt) => (
              <li
                key={opt.id || "all"}
                role="option"
                aria-selected={opt.id !== "" && value.includes(opt.id)}
                onMouseDown={() => choose(opt)}
                className={`cursor-pointer px-3 py-1.5 hover:bg-subtle ${
                  opt.id === "null" ? "italic text-ink-muted" : ""
                }`}
              >
                {opt.name}
              </li>
            ))
          )}
        </ul>
      )}
    </div>
  );
}

/**
 * Library filter: multi-select with hidden `facility` inputs for the GET form.
 * Empty selection = all facilities. `null` = unassigned.
 */
export function FacilityPicker({
  facilities,
  defaultValue = [],
  value,
  onChange,
  inputClass = "",
}: {
  facilities: FacilityOption[];
  defaultValue?: string[];
  value?: string[];
  onChange?: (ids: string[]) => void;
  inputClass?: string;
}) {
  const options: FacilityOption[] = [
    { id: "", name: "All facilities" },
    { id: "null", name: "Unassigned (no facility)" },
    ...facilities,
  ];
  const [uncontrolled, setUncontrolled] = useState(defaultValue);
  const selectedId = value ?? uncontrolled;
  const setSelectedId = onChange ?? setUncontrolled;

  return (
    <div className={inputClass ? "" : undefined}>
      {onChange
        ? null
        : selectedId.map((id) => <input key={id} type="hidden" name="facility" value={id} />)}
      <FacilityMultiSelect
        facilities={options}
        value={selectedId}
        onChange={setSelectedId}
        placeholder="All facilities"
        inputClass={inputClass}
      />
    </div>
  );
}

/**
 * Regions (Settings → Library → Regions) use the same chip picker as facilities. Shown only where
 * there is at least one region; the list is the admin's own.
 */
export function RegionMultiSelect({
  regions,
  value,
  onChange,
  placeholder = "No region",
  inputClass,
}: {
  regions: FacilityOption[];
  value: string[];
  onChange: (ids: string[]) => void;
  placeholder?: string;
  inputClass?: string;
}) {
  return (
    <FacilityMultiSelect
      facilities={regions.filter((r) => r.id !== "" && r.id !== "null")}
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      inputClass={inputClass}
    />
  );
}
