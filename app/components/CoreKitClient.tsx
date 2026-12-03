"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown, Plus } from "lucide-react";
import { AssetImage } from "@/app/components/AssetPreview";
import { AssetPicker } from "@/app/components/AssetPicker";
import { RecolorPreview } from "@/app/components/RecolorPreview";
import { useCoreDownloadTray } from "@/app/components/CoreDownloadTray";
import { useCoreDownloadSize } from "@/app/components/CoreSizePicker";
import type { MediaUrls } from "@/lib/media";
import {
  DOWNLOAD_FORMATS,
  formatLabel,
  guessVariantLabel,
  isSvgMime,
  VARIANT_ROLE_PRESETS,
  type DownloadFormat,
} from "@/lib/core-download";
import { studioColorChoices, studioColorLabel, type StudioColorChoice } from "@/lib/core-recolor";
import { coreKitDisplayName } from "@/lib/core-sections";
import { BRAND_SWATCHES, svgAspect, tintSvg } from "@/lib/svg-tint";

const FULL_ORANGE = BRAND_SWATCHES.find((s) => s.id === "orange")?.hex ?? "#ff6800";
const FULL_MAROON = BRAND_SWATCHES.find((s) => s.id === "maroon")?.hex ?? "#751c1b";

const field = "field mt-1 w-full";

export type CoreKitView = {
  id: string;
  name: string;
  description: string | null;
  cover_asset_id: string | null;
  tintable: boolean;
  master_svg_asset_id: string | null;
  variants: {
    id: string;
    filename: string;
    mime_type: string;
    cloudinary_url: string;
    media: MediaUrls;
    label: string;
  }[];
};

function colorHasSvg(choice: StudioColorChoice): boolean {
  return Boolean(choice.svg || choice.svgVariantKey);
}

function trayVariantKey(choice: StudioColorChoice, format: DownloadFormat): string {
  if (format === "pdf" && choice.pdfVariantKey) return choice.pdfVariantKey;
  if (format === "svg" && choice.svgVariantKey) return choice.svgVariantKey;
  return choice.variantKey;
}

export function CoreKitClient({
  kit,
  masterSvgText = null,
  canEdit = false,
  settingsOnly = false,
  focusAssetIds,
}: {
  kit: CoreKitView;
  masterSvgText?: string | null;
  canEdit?: boolean;
  settingsOnly?: boolean;
  /** When set, the file list shows these files. Saving still keeps every file in the kit. */
  focusAssetIds?: string[];
}) {
  const router = useRouter();
  const { addItem } = useCoreDownloadTray();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [name, setName] = useState(kit.name);
  const [description, setDescription] = useState(kit.description ?? "");
  const [tintable, setTintable] = useState(kit.tintable);
  const [masterId, setMasterId] = useState(kit.master_svg_asset_id ?? "");
  const [labels, setLabels] = useState(() => Object.fromEntries(kit.variants.map((v) => [v.id, v.label])));
  const [attachLabel, setAttachLabel] = useState("multicolor");
  const [picking, setPicking] = useState(false);

  const svgVariants = kit.variants.filter((v) => isSvgMime(v.mime_type, v.filename));
  const colorChoices = useMemo(
    () =>
      studioColorChoices(kit.variants, {
        tintable: kit.tintable,
        masterSvgAssetId: kit.master_svg_asset_id,
      }),
    [kit],
  );

  const [variantKey, setVariantKey] = useState(() => {
    const full = colorChoices.find((c) => c.id === "full");
    const black = colorChoices.find((c) => c.id === "black");
    return (full ?? black ?? colorChoices[0])?.variantKey ?? "";
  });
  const [format, setFormat] = useState<DownloadFormat>("png");

  const selectedChoice = colorChoices.find((c) => c.variantKey === variantKey) ?? colorChoices[0];
  const svgAvailable = selectedChoice ? colorHasSvg(selectedChoice) : false;
  const pdfAvailable = Boolean(selectedChoice?.pdfVariantKey);
  const formatOptions: DownloadFormat[] = pdfAvailable
    ? [...DOWNLOAD_FORMATS, "pdf"]
    : [...DOWNLOAD_FORMATS];
  const sizeChoice = useCoreDownloadSize({
    format,
    aspect: masterSvgText ? svgAspect(masterSvgText) : null,
    shared: [],
    pdfAvailable,
    radioName: "core-size",
  });
  const canQueue =
    Boolean(selectedChoice) &&
    (format !== "svg" || svgAvailable) &&
    (format !== "pdf" || pdfAvailable) &&
    sizeChoice.valid;

  const tintedPreview = useMemo(() => {
    if (!masterSvgText || selectedChoice?.kind !== "swatch" || !selectedChoice.hex || !selectedChoice.svg) {
      return null;
    }
    return tintSvg(masterSvgText, selectedChoice.hex);
  }, [masterSvgText, selectedChoice]);

  const whiteStage = selectedChoice?.id === "white";

  function pickColor(choice: StudioColorChoice) {
    setVariantKey(choice.variantKey);
    if (format === "svg" && !colorHasSvg(choice)) setFormat("png");
    if (format === "pdf" && !choice.pdfVariantKey) setFormat("png");
  }

  function addToTray() {
    if (!selectedChoice || !canQueue || !sizeChoice.sizeParam) return;
    addItem({
      kitId: kit.id,
      kitName: coreKitDisplayName(kit.name),
      variantKey: trayVariantKey(selectedChoice, format),
      colorLabel: selectedChoice.label,
      sizeParam: sizeChoice.sizeParam,
      sizeLabel: sizeChoice.sizeWords,
      format,
      thumbSrc: selectedChoice.media?.core ?? null,
      thumbMime: selectedChoice.mime,
      thumbFilename: selectedChoice.filename,
      thumbHex: selectedChoice.kind === "swatch" && selectedChoice.hex && !tintedPreview ? selectedChoice.hex : null,
      thumbSvg: tintedPreview,
    });
  }

  async function saveMeta() {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/core/${kit.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name,
        description: description.trim() || null,
        tintable,
        master_svg_asset_id: masterId || null,
        variants: kit.variants.map((v) => ({
          asset_id: v.id,
          label: (labels[v.id] ?? v.label).trim() || v.label,
        })),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    if (!res.ok) {
      setError(data.error ?? "Could not save.");
      return;
    }
    startTransition(() => router.refresh());
  }

  async function attach(assetId: string, filename: string) {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/core/${kit.id}/variants`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        asset_id: assetId,
        label: attachLabel.trim() || guessVariantLabel(filename),
      }),
    });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    if (!res.ok) {
      setError(data.error ?? "Could not attach.");
      return;
    }
    setPicking(false);
    startTransition(() => router.refresh());
  }

  async function detach(assetId: string) {
    setBusy(true);
    setError(null);
    const res = await fetch(`/api/core/${kit.id}/variants?asset_id=${assetId}`, { method: "DELETE" });
    const data = (await res.json().catch(() => ({}))) as { error?: string };
    setBusy(false);
    if (!res.ok) {
      setError(data.error ?? "Could not remove.");
      return;
    }
    startTransition(() => router.refresh());
  }

  const listed = focusAssetIds?.length
    ? kit.variants.filter((variant) => focusAssetIds.includes(variant.id))
    : kit.variants;

  return (
    <div className="space-y-6">
      {error ? (
        <p role="alert" className="alert alert-danger">
          {error}
        </p>
      ) : null}

      {settingsOnly ? null : (
      <div className="grid gap-4 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <aside className="card space-y-5 self-start p-4">
          <fieldset>
            <legend className="eyebrow mb-2">Color</legend>
            <div role="radiogroup" aria-label="Color" className="flex flex-wrap items-center gap-2">
              {colorChoices.some((c) => c.id === "full") ? (
                <button
                  type="button"
                  role="radio"
                  aria-checked={selectedChoice?.id === "full"}
                  aria-label="Full color"
                  title="Full color"
                  onClick={() => {
                    const full = colorChoices.find((c) => c.id === "full");
                    if (full) pickColor(full);
                  }}
                  className={`flex h-9 items-center gap-2 rounded-full border py-0.5 pl-0.5 pr-2.5 ${
                    selectedChoice?.id === "full"
                      ? "border-primary bg-primary-tint ring-2 ring-primary ring-offset-2 ring-offset-surface"
                      : "border-border-strong bg-canvas hover:bg-subtle"
                  }`}
                >
                  <span className="flex h-8 w-8 overflow-hidden rounded-full border border-white shadow-sm">
                    <span className="h-full w-1/2" style={{ backgroundColor: FULL_ORANGE }} />
                    <span className="h-full w-1/2" style={{ backgroundColor: FULL_MAROON }} />
                  </span>
                  <span className="pr-0.5 text-xs font-semibold">Full color</span>
                </button>
              ) : null}
              {BRAND_SWATCHES.map((s) => {
                const choice = colorChoices.find((c) => c.id === s.id);
                const active = selectedChoice?.id === s.id;
                const hex = s.hex;
                const white = hex.toLowerCase() === "#ffffff";
                return (
                  <button
                    key={s.id}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    aria-label={studioColorLabel(s.id)}
                    title={choice ? studioColorLabel(s.id) : `${studioColorLabel(s.id)} unavailable`}
                    disabled={!choice}
                    onClick={() => choice && pickColor(choice)}
                    className={`h-9 w-9 rounded-full disabled:cursor-not-allowed disabled:opacity-30 ${
                      white ? "border border-border-strong" : "border border-transparent"
                    } ${active ? "ring-2 ring-primary ring-offset-2 ring-offset-surface" : ""}`}
                    style={{ backgroundColor: hex }}
                  />
                );
              })}
              {colorChoices.some((c) => c.id === "original") ? (
                <button
                  type="button"
                  role="radio"
                  aria-checked={selectedChoice?.id === "original"}
                  onClick={() => {
                    const orig = colorChoices.find((c) => c.id === "original");
                    if (orig) pickColor(orig);
                  }}
                  className={`rounded-full border px-3 py-1 text-xs ${
                    selectedChoice?.id === "original"
                      ? "border-primary bg-primary-tint"
                      : "border-border-strong"
                  }`}
                >
                  Original
                </button>
              ) : null}
            </div>
            <p className="mt-2 text-xs text-ink-muted">
              {selectedChoice
                ? selectedChoice.id === "full"
                  ? `Full color · ${FULL_ORANGE} / ${FULL_MAROON}`
                  : `${selectedChoice.label}${selectedChoice.hex ? ` ${selectedChoice.hex}` : ""}`
                : "No color available"}
            </p>
          </fieldset>

          {sizeChoice.controls}

          <fieldset>
            <legend className="eyebrow mb-2">Format</legend>
            <div className="flex flex-wrap gap-3">
              {formatOptions.map((f) => {
                const disabled = f === "svg" && !svgAvailable;
                return (
                  <label key={f} className={`flex items-center gap-1.5 text-sm ${disabled ? "opacity-50" : ""}`}>
                    <input
                      type="radio"
                      name="core-format"
                      checked={format === f}
                      disabled={disabled}
                      onChange={() => setFormat(f)}
                    />
                    {formatLabel(f)}
                    {f === "svg" && disabled ? " (source is not SVG)" : ""}
                  </label>
                );
              })}
            </div>
          </fieldset>

          <button
            type="button"
            disabled={!canQueue}
            onClick={addToTray}
            className="btn btn-primary w-full"
          >
            <Plus className="h-4 w-4" aria-hidden />
            Add to Download
          </button>
        </aside>

        <div className="card flex min-h-[28rem] flex-col overflow-hidden">
          <div
            className={`flex min-h-[28rem] flex-1 items-center justify-center p-8 [&_svg]:max-h-[24rem] [&_svg]:h-auto [&_svg]:w-full ${
              whiteStage ? "bg-black" : "bg-white"
            }`}
          >
            {selectedChoice?.kind === "swatch" && tintedPreview ? (
              <div className="w-full" dangerouslySetInnerHTML={{ __html: tintedPreview }} />
            ) : selectedChoice?.kind === "uploaded" && selectedChoice.media ? (
              <AssetImage
                src={selectedChoice.media.detail}
                alt={selectedChoice.label}
                objectFit="contain"
                matte={whiteStage ? "black" : "white"}
                className="h-[24rem] w-full"
              />
            ) : selectedChoice?.kind === "swatch" && selectedChoice.hex && selectedChoice.media ? (
              <RecolorPreview
                src={selectedChoice.media.detail}
                hex={selectedChoice.hex}
                alt={selectedChoice.label}
                className="h-[24rem] w-full"
                canvasClassName="block h-full w-full object-contain"
              />
            ) : selectedChoice?.kind === "swatch" ? (
              // eslint-disable-next-line @next/next/no-img-element -- generated tint preview from download route
              <img
                src={`/api/core/${kit.id}/download?variant=${encodeURIComponent(selectedChoice.variantKey)}&size=web_large&format=png&preview=1`}
                alt={selectedChoice.label}
                className="max-h-[24rem] max-w-full object-contain"
              />
            ) : (
              <p className={`text-sm ${whiteStage ? "text-white/70" : "text-ink-muted"}`}>Pick a color to preview.</p>
            )}
          </div>
          <p className="border-t border-border bg-subtle px-4 py-2.5 text-xs font-medium text-ink-muted">
            {selectedChoice ? selectedChoice.label : "—"} · {sizeChoice.sizeWords} · {formatLabel(format)}
          </p>
        </div>
      </div>
      )}

      {canEdit ? (
      <details className={settingsOnly ? "" : "group card p-4"} open={settingsOnly || undefined}>
        <summary className={settingsOnly ? "hidden" : "flex cursor-pointer list-none items-center justify-between gap-2 text-sm font-semibold text-ink"}>
          Kit settings
          <ChevronDown className="h-4 w-4 text-ink-faint transition-transform group-open:rotate-180" aria-hidden />
        </summary>
        <div className="mt-4 space-y-4 border-t border-border pt-4">
          <label className="block text-sm">
            <span className="field-label">Name</span>
            <input value={name} onChange={(e) => setName(e.target.value)} className={field} />
          </label>
          <label className="block text-sm">
            <span className="field-label">Description</span>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              className={field}
            />
          </label>
          {svgVariants.length > 0 ? (
            <>
              <label className="block text-sm">
                <span className="field-label">Master SVG</span>
                <select
                  value={masterId}
                  onChange={(e) => {
                    setMasterId(e.target.value);
                    if (e.target.value) setTintable(true);
                  }}
                  className={field}
                >
                  <option value="">None</option>
                  {svgVariants.map((v) => (
                    <option key={v.id} value={v.id}>
                      {labels[v.id] ?? v.label} · {v.filename}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flex items-center gap-2 text-sm">
                <input
                  type="checkbox"
                  checked={tintable && Boolean(masterId)}
                  disabled={!masterId}
                  onChange={(e) => setTintable(e.target.checked)}
                />
                Tintable (Black / White / Orange / Maroon generates)
              </label>
            </>
          ) : (
            <p className="text-sm text-ink-muted">Attach an SVG to enable tint generates. Black/mono rasters can still recolor the four brand swatches.</p>
          )}
          <ul className="divide-y divide-border text-sm">
            {listed.map((v) => (
              <li key={v.id} className="flex flex-wrap items-center gap-2 py-2">
                <input
                  type="text"
                  list="core-kit-roles"
                  value={labels[v.id] ?? v.label}
                  onChange={(e) => setLabels((cur) => ({ ...cur, [v.id]: e.target.value }))}
                  className="field w-36 px-2 py-1 text-xs"
                  aria-label={`Label for ${v.filename}`}
                />
                <Link href={`/assets/${v.id}`} className="link min-w-0 flex-1 truncate text-xs" title={v.filename}>
                  {v.filename}
                </Link>
                <button
                  type="button"
                  disabled={busy || kit.variants.length <= 1}
                  onClick={() => void detach(v.id)}
                  className="btn btn-ghost btn-xs"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
          <datalist id="core-kit-roles">
            {VARIANT_ROLE_PRESETS.map((r) => (
              <option key={r} value={r} />
            ))}
          </datalist>
          <label className="block max-w-xs text-sm">
            <span className="field-label">Attach from library</span>
            <input
              type="text"
              list="core-kit-roles"
              value={attachLabel}
              onChange={(e) => setAttachLabel(e.target.value)}
              className={field}
            />
          </label>
          {picking ? (
            <AssetPicker
              excludeIds={kit.variants.map((v) => v.id)}
              onPick={(a) => void attach(a.id, a.filename)}
              label="Search library"
            />
          ) : (
            <button
              type="button"
              onClick={() => setPicking(true)}
              className="btn btn-secondary"
            >
              Choose from library
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void saveMeta()}
            className="btn btn-primary"
          >
            {busy || isPending ? "Saving…" : "Save kit"}
          </button>
        </div>
      </details>
      ) : null}
    </div>
  );
}
