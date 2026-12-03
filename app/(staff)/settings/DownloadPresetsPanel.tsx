"use client";

import { useEffect, useState } from "react";
import { Download } from "lucide-react";
import { InfoTip } from "@/app/components/ui/InfoTip";
import { NoticeForm, SubmitButton } from "@/app/components/ui/SubmitButton";
import { DOWNLOAD_FORMATS, slugFromName, type DownloadFormat, type DownloadPresetRow } from "@/lib/download-presets";
import type { FormNotice } from "@/lib/form-notice";
import {
  createDownloadPreset,
  moveDownloadPresetAction,
  setDownloadPresetActiveAction,
  updateDownloadPresetAction,
} from "./preset-actions";

function PresetFields({
  preset,
  action,
  submitLabel,
  pendingLabel,
}: {
  preset?: DownloadPresetRow;
  action: (prev: FormNotice | null, formData: FormData) => Promise<FormNotice>;
  submitLabel: string;
  pendingLabel?: string;
}) {
  const [name, setName] = useState(preset?.name ?? "");
  const [slug, setSlug] = useState(preset?.slug ?? "");
  const [slugTouched, setSlugTouched] = useState(Boolean(preset));
  const [format, setFormat] = useState<DownloadFormat>(preset?.format ?? "jpg");
  const original = format === "original";

  return (
    <NoticeForm action={action} className="grid gap-3 sm:grid-cols-2">
      {preset ? <input type="hidden" name="id" value={preset.id} /> : null}
      <label className="block text-sm">
        <span className="field-label">Name</span>
        <input
          name="name"
          required
          maxLength={80}
          value={name}
          onChange={(event) => {
            const next = event.target.value;
            setName(next);
            if (!slugTouched) setSlug(slugFromName(next));
          }}
          className="field mt-1 w-full"
        />
      </label>
      <label className="block text-sm">
        <span className="field-label">Short name</span>
        <input
          name="slug"
          required
          maxLength={60}
          value={slug}
          onChange={(event) => {
            setSlugTouched(true);
            setSlug(event.target.value);
          }}
          className="field mt-1 w-full"
          spellCheck={false}
        />
      </label>
      <label className="block text-sm">
        <span className="field-label">Format</span>
        <select
          name="format"
          value={format}
          onChange={(event) => setFormat(event.target.value as DownloadFormat)}
          className="field mt-1 w-full"
        >
          {DOWNLOAD_FORMATS.map((item) => (
            <option key={item} value={item}>
              {item === "original" ? "Original" : item.toUpperCase()}
            </option>
          ))}
        </select>
      </label>
      <label className="block text-sm">
        <span className="field-label">Shape</span>
        <input
          name="crop_aspect"
          defaultValue={preset?.crop_aspect ?? ""}
          placeholder="1:1"
          disabled={original}
          className="field mt-1 w-full"
        />
      </label>
      <label className="block text-sm">
        <span className="field-label">Max width</span>
        <input
          name="max_width"
          inputMode="numeric"
          defaultValue={preset?.max_width ?? ""}
          disabled={original}
          className="field mt-1 w-full"
        />
      </label>
      <label className="block text-sm">
        <span className="field-label">Max height</span>
        <input
          name="max_height"
          inputMode="numeric"
          defaultValue={preset?.max_height ?? ""}
          disabled={original}
          className="field mt-1 w-full"
        />
      </label>
      <label className="block text-sm">
        <span className="field-label">Quality (1 to 100)</span>
        <input
          name="quality"
          inputMode="numeric"
          defaultValue={preset?.quality ?? ""}
          disabled={original}
          className="field mt-1 w-full"
        />
      </label>
      <label className="flex items-end gap-2 pb-2 text-sm text-ink">
        <input type="checkbox" name="active" value="true" defaultChecked={preset?.active ?? true} />
        Active
      </label>
      <div className="sm:col-span-2 flex flex-wrap items-center gap-3">
        <SubmitButton idle={submitLabel} pending={pendingLabel ?? "Saving…"} className="btn btn-primary btn-sm" />
        {original ? (
          <p className="field-hint">Original delivers the stored file. Size, quality, and shape are not applied.</p>
        ) : (
          <p className="field-hint">Leave shape blank for no crop. Width and height never enlarge the file.</p>
        )}
      </div>
    </NoticeForm>
  );
}

const GROUP_ORDER = ["original", "social", "web", "print", "logo"] as const;

const GROUP_LABEL: Record<string, string> = {
  original: "Original",
  social: "Social",
  web: "Web",
  print: "Print",
  logo: "Logos",
};

function sizeChip(preset: DownloadPresetRow): string {
  if (preset.format === "original") return "Original file";
  const bits = [preset.format === "jpg" ? "JPG" : preset.format.toUpperCase()];
  if (preset.crop_aspect) bits.push(preset.crop_aspect);
  if (preset.max_width != null && preset.max_height != null) bits.push(`${preset.max_width} × ${preset.max_height}`);
  else if (preset.max_width != null) bits.push(`${preset.max_width} px wide`);
  else if (preset.max_height != null) bits.push(`${preset.max_height} px tall`);
  return bits.join(" · ");
}

function groupPresets(presets: DownloadPresetRow[]): { id: string; label: string; items: DownloadPresetRow[] }[] {
  const buckets = new Map<string, DownloadPresetRow[]>();
  for (const preset of presets) {
    const id = preset.menu_group && GROUP_LABEL[preset.menu_group] ? preset.menu_group : "other";
    const list = buckets.get(id) ?? [];
    list.push(preset);
    buckets.set(id, list);
  }
  const order = [...GROUP_ORDER.filter((id) => buckets.has(id)), ...[...buckets.keys()].filter((id) => !GROUP_ORDER.includes(id as (typeof GROUP_ORDER)[number]))];
  return order.map((id) => ({ id, label: GROUP_LABEL[id] ?? "Other", items: buckets.get(id) ?? [] }));
}

export function DownloadPresetsPanel({ presets }: { presets: DownloadPresetRow[] }) {
  const [editing, setEditing] = useState<DownloadPresetRow | null>(null);
  const [menuId, setMenuId] = useState<string | null>(null);
  const [fill, setFill] = useState<string | null>(null);
  const [filling, setFilling] = useState(false);
  const active = presets.filter((preset) => preset.active);
  const inactive = presets.filter((preset) => !preset.active);
  const groups = groupPresets(active);

  useEffect(() => {
    if (!editing && !menuId) return;
    function onKey(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setEditing(null);
        setMenuId(null);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [editing, menuId]);

  async function fillMissing() {
    setFilling(true);
    setFill(null);
    const skip: string[] = [];
    let updated = 0;
    try {
      for (;;) {
        const res = await fetch("/api/admin/asset-dimensions", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ skip }),
        });
        const data = (await res.json().catch(() => ({}))) as { updated?: number; remaining?: number; skipped?: string[]; error?: string };
        if (!res.ok) {
          setFill(data.error ?? "Could not fill in image sizes.");
          return;
        }
        updated += data.updated ?? 0;
        for (const id of data.skipped ?? []) skip.push(id);
        const left = data.remaining ?? 0;
        setFill(`Updated ${updated} files, ${left.toLocaleString("en-US")} left`);
        if (left === 0 || ((data.updated ?? 0) === 0 && (data.skipped ?? []).length === 0)) break;
        if (skip.length > 450) break;
      }
    } catch {
      setFill("Could not fill in image sizes.");
    } finally {
      setFilling(false);
    }
  }

  function row(preset: DownloadPresetRow, index: number) {
    return (
      <li key={preset.id} className="flex flex-col gap-2 px-3 py-3 sm:flex-row sm:items-center">
        <button type="button" className="min-w-0 flex-1 text-left" onClick={() => setEditing(preset)}>
          <span className="block text-sm font-medium text-ink">{preset.name}</span>
          {preset.use_line ? <span className="mt-0.5 block text-sm text-ink-muted">{preset.use_line}</span> : null}
        </button>
        <span className="badge shrink-0 self-start sm:self-center">{sizeChip(preset)}</span>
        <div className="relative self-start sm:self-center">
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            aria-label={`Actions for ${preset.name}`}
            aria-expanded={menuId === preset.id}
            onClick={() => setMenuId((current) => (current === preset.id ? null : preset.id))}
          >
            …
          </button>
          {menuId === preset.id ? (
            <div className="absolute right-0 z-20 mt-1 w-40 rounded-lg border border-border bg-surface p-1 shadow-pop">
              <button type="button" className="btn btn-ghost btn-sm w-full justify-start" onClick={() => { setEditing(preset); setMenuId(null); }}>
                Edit
              </button>
              <NoticeForm action={moveDownloadPresetAction}>
                <input type="hidden" name="id" value={preset.id} />
                <input type="hidden" name="direction" value="up" />
                <SubmitButton idle="Move up" pending="Moving…" className="btn btn-ghost btn-sm w-full justify-start" disabled={index === 0} />
              </NoticeForm>
              <NoticeForm action={moveDownloadPresetAction}>
                <input type="hidden" name="id" value={preset.id} />
                <input type="hidden" name="direction" value="down" />
                <SubmitButton idle="Move down" pending="Moving…" className="btn btn-ghost btn-sm w-full justify-start" disabled={index === presets.length - 1} />
              </NoticeForm>
              <NoticeForm action={setDownloadPresetActiveAction}>
                <input type="hidden" name="id" value={preset.id} />
                <input type="hidden" name="active" value={preset.active ? "false" : "true"} />
                <SubmitButton idle={preset.active ? "Turn off" : "Turn on"} pending="Saving…" className="btn btn-ghost btn-sm w-full justify-start" />
              </NoticeForm>
            </div>
          ) : null}
        </div>
      </li>
    );
  }

  return (
    <section className="card scroll-mt-[calc(var(--header-h)+0.75rem)] overflow-hidden" id="download-presets" aria-labelledby="settings-presets">
      <div className="card-header">
        <h2 id="settings-presets" className="section-title flex items-center gap-2">
          <Download className="h-4 w-4 text-ink-muted" aria-hidden />
          Download sizes
          <InfoTip id="download-presets" label="About download sizes" />
        </h2>
        <span className="badge">{presets.length}</span>
      </div>
      <div className="card-section flex flex-wrap items-center justify-between gap-3 pb-0">
        <p className="text-sm text-ink-muted">Shared sizes people pick when they download a file.</p>
        <button type="button" className="btn btn-secondary btn-sm" disabled={filling} onClick={() => void fillMissing()}>
          {filling ? "Filling in sizes…" : "Fill in missing image sizes"}
        </button>
      </div>
      {fill ? <p className="px-5 pt-2 text-sm text-ink-muted">{fill}</p> : null}
      {presets.length === 0 ? <p className="card-section text-sm text-ink-muted">No sizes yet.</p> : null}
      <div className="space-y-4 px-5 py-4">
        {groups.map((group) => (
          <section key={group.id}>
            <h3 className="text-xs font-medium text-ink-muted">{group.label}</h3>
            <ul className="mt-1 divide-y divide-border rounded-lg border border-border">{group.items.map((preset) => row(preset, presets.findIndex((item) => item.id === preset.id)))}</ul>
          </section>
        ))}
        {inactive.length > 0 ? (
          <details className="rounded-lg border border-border">
            <summary className="cursor-pointer px-3 py-2 text-sm font-medium text-ink-muted">Turned off ({inactive.length})</summary>
            <ul className="divide-y divide-border border-t border-border">
              {inactive.map((preset) => row(preset, presets.findIndex((item) => item.id === preset.id)))}
            </ul>
          </details>
        ) : null}
      </div>
      <div className="card-section">
        <h3 className="mb-3 text-sm font-semibold text-ink">Add a size</h3>
        <PresetFields action={createDownloadPreset} submitLabel="Add size" />
      </div>
      {editing ? (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-scrim/40 p-3 sm:items-center" role="presentation" onClick={() => setEditing(null)}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="edit-size-title"
            className="card max-h-[90vh] w-full max-w-2xl overflow-y-auto p-4 shadow-pop"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mb-3 flex items-center justify-between gap-3">
              <h3 id="edit-size-title" className="font-semibold text-ink">
                Edit {editing.name}
              </h3>
              <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditing(null)}>
                Close
              </button>
            </div>
            <PresetFields preset={editing} action={updateDownloadPresetAction} submitLabel="Save size" />
          </div>
        </div>
      ) : null}
    </section>
  );
}
