"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Ellipsis, Layers, MoreHorizontal, Plus } from "lucide-react";
import { useDismiss } from "@/app/components/ui/useDismiss";
import { layoutThumbAspect, layoutThumbWidth, type PixelBox } from "@/lib/brand-studio-rules";
import { AssetImage } from "@/app/components/AssetPreview";
import { CoreKitClient, type CoreKitView } from "@/app/components/CoreKitClient";
import { useCoreDownloadTray } from "@/app/components/CoreDownloadTray";
import { DeliveryBadge } from "@/app/components/DeliveryBadge";
import { LayoutDockGrid } from "@/app/components/LayoutDockGrid";
import { RecolorPreview } from "@/app/components/RecolorPreview";
import { TrimmedLogo } from "@/app/components/TrimmedLogo";
import { mayHaveClearMargins } from "@/lib/alpha-trim";
import type { MediaVariant } from "@/lib/media";
import { useCoreDownloadSize } from "@/app/components/CoreSizePicker";
import { onRadioGroupKeyDown, radioTabIndex } from "@/app/components/ui/radioGroupKeys";
import {
  DOWNLOAD_FORMATS,
  formatLabel,
  isSvgMime,
  type DownloadFormat,
  type LogoSharedSize,
} from "@/lib/core-download";
import { isPrintVector } from "@/lib/core-cover";
import {
  deliveryForFile,
  deliveryForFormat,
  digitalAssetLabel,
  isLightStageChoice,
  previewTileMatte,
  type BrandLayoutGroup,
  type BrandVariantSource,
} from "@/lib/core-layout";
import { studioColorChoices, studioColorLabel, type StudioColorChoice } from "@/lib/core-recolor";
import { BRAND_SWATCHES, svgAspect, svgNominalSize, tintSvg } from "@/lib/svg-tint";

const FULL_ORANGE = BRAND_SWATCHES.find((s) => s.id === "orange")?.hex ?? "#ff6800";
const FULL_MAROON = BRAND_SWATCHES.find((s) => s.id === "maroon")?.hex ?? "#751c1b";

const STAGES = ["white", "checker", "black", "maroon"] as const;
type StageBg = (typeof STAGES)[number];
const STAGE_LABEL: Record<StageBg, string> = {
  white: "White",
  checker: "Checkerboard",
  black: "Black",
  maroon: "Maroon",
};
const STAGE_CLASS: Record<StageBg, string> = {
  white: "alm-matte-white",
  checker: "alm-checker",
  black: "alm-matte-black",
  maroon: "alm-matte-maroon",
};
const CHECKER_TIP = "Shows the transparent area. It won't be in your file.";

type StudioKit = CoreKitView & { masterSvgText: string | null };

function colorHasSvg(choice: StudioColorChoice): boolean {
  return Boolean(choice.svg || choice.svgVariantKey);
}

function trayVariantKey(choice: StudioColorChoice, format: DownloadFormat): string {
  if (format === "pdf" && choice.pdfVariantKey) return choice.pdfVariantKey;
  if (format === "svg" && choice.svgVariantKey) return choice.svgVariantKey;
  return choice.variantKey;
}

function choicesFor(layout: BrandLayoutGroup, kit: StudioKit | undefined): StudioColorChoice[] {
  if (layout.layout === "Digital") {
    const files = layout.variants.filter((variant) => !isPrintVector(variant.mime_type, variant.filename));
    const shown = files.length > 0 ? files : layout.variants;
    return shown.map((variant) => ({
      id: "original",
      label: digitalAssetLabel(variant.filename, variant.label),
      hex: null,
      variantKey: `uploaded:${variant.id}`,
      svg: isSvgMime(variant.mime_type, variant.filename),
      kind: "uploaded",
      media: variant.media,
      mime: variant.mime_type,
      filename: variant.filename,
    }));
  }
  return studioColorChoices(layout.variants, {
    tintable: Boolean(kit?.tintable),
    masterSvgAssetId: kit?.master_svg_asset_id ?? null,
  });
}

function variantOf(layout: BrandLayoutGroup, choice: StudioColorChoice | undefined): BrandVariantSource | undefined {
  const id = choice?.variantKey.startsWith("uploaded:") ? choice.variantKey.slice("uploaded:".length) : "";
  return layout.variants.find((variant) => variant.id === id);
}

/**
 * The size a raster download of this choice starts from (items 12 and 14): the file's stored size;
 * for a colour made from the kit's mono file, that file's size; for a colour made from the master
 * SVG, the SVG's own size. The route never enlarges past it (`c_limit`). Null when not known.
 */
function choiceSource(
  layout: BrandLayoutGroup,
  choice: StudioColorChoice | undefined,
  masterSvg: string | null,
): PixelBox | null {
  if (!choice) return null;
  const file =
    choice.kind === "uploaded"
      ? variantOf(layout, choice)
      : choice.filename
        ? layout.variants.find((variant) => variant.filename === choice.filename && variant.mime_type === choice.mime)
        : undefined;
  if (file?.width && file.height && file.width > 0 && file.height > 0) return { width: file.width, height: file.height };
  if (choice.kind === "swatch" && !choice.media && masterSvg) return svgNominalSize(masterSvg);
  return null;
}

function choiceAspect(
  layout: BrandLayoutGroup,
  choice: StudioColorChoice | undefined,
  masterSvg: string | null,
): number | null {
  const variant = variantOf(layout, choice);
  if (variant?.width && variant.height && variant.width > 0 && variant.height > 0) {
    return variant.width / variant.height;
  }
  if (masterSvg) return svgAspect(masterSvg);
  return null;
}

/**
 * The colour behind the logo in the preview only (batch 10-29b, item 14): a dropdown. It starts on
 * the contrast the logo needs (black for light art, else white) until the person picks one, and
 * never changes the downloaded file.
 */
function BackgroundControl({ stage, onChange }: { stage: StageBg; onChange: (stage: StageBg) => void }) {
  return (
    <label className="flex flex-wrap items-center gap-2">
      <span className="text-sm font-medium text-ink">Preview background</span>
      <select
        value={stage}
        onChange={(event) => {
          const next = STAGES.find((item) => item === event.target.value);
          if (next) onChange(next);
        }}
        className="field h-8 min-h-8 py-0"
        aria-describedby={stage === "checker" ? "brand-stage-tip" : undefined}
      >
        {STAGES.map((item) => (
          <option key={item} value={item}>
            {STAGE_LABEL[item]}
          </option>
        ))}
      </select>
      {stage === "checker" ? (
        <span id="brand-stage-tip" className="text-xs text-ink-muted">
          {CHECKER_TIP}
        </span>
      ) : null}
    </label>
  );
}

/**
 * "Add all colors to download" lives behind this 3-dot menu next to Add to download (batch 10-29b,
 * item 19; named plainly on Nov 8, 2026, item 18), so the one visible button is Add to download.
 */
function MoreDownloadMenu({ disabled, onAddAll }: { disabled: boolean; onAddAll: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);
  useDismiss(ref, open, close);
  return (
    // Not `relative`: the menu opens above the whole action row, which keeps it inside the choices card.
    <div ref={ref}>
      <button
        ref={triggerRef}
        type="button"
        className="btn btn-secondary btn-icon"
        aria-label="More download choices"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <Ellipsis aria-hidden />
      </button>
      {open ? (
        <div role="menu" className="card absolute right-0 bottom-full left-0 z-30 mb-2 p-1 shadow-pop">
          <button
            type="button"
            role="menuitem"
            disabled={disabled}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm text-ink hover:bg-subtle disabled:cursor-not-allowed disabled:opacity-50"
            onClick={() => {
              onAddAll();
              close();
            }}
          >
            <Layers className="h-4 w-4 shrink-0 text-ink-muted" aria-hidden />
            Add all colors to download
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function CoreBrandStudio({
  title,
  kits,
  layouts,
  initialLayout,
  canEdit,
  sharedSizes,
}: {
  title: string;
  kits: StudioKit[];
  layouts: BrandLayoutGroup[];
  initialLayout: string;
  canEdit: boolean;
  sharedSizes: readonly LogoSharedSize[];
}) {
  const { addItem } = useCoreDownloadTray();
  const [slug, setSlug] = useState(() => layouts.find((layout) => layout.layout === initialLayout)?.slug ?? layouts[0]?.slug ?? "");
  const [variantKey, setVariantKey] = useState("");
  const [format, setFormat] = useState<DownloadFormat>("png");
  const [handStage, setHandStage] = useState<StageBg | null>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // Layout thumbnails' shapes as measured in the browser (trimmed PNG logos), by layout slug.
  const [measured, setMeasured] = useState<Record<string, number>>({});
  const studioRef = useRef<HTMLDivElement>(null);

  // The studio fills the screen below wherever it starts (the page header can wrap), so it is
  // measured on load and resize, never per scroll. `.brand-studio` reads --studio-top from lg up.
  useLayoutEffect(() => {
    const element = studioRef.current;
    if (!element) return;
    function measure() {
      if (!element) return;
      const top = element.getBoundingClientRect().top + window.scrollY;
      element.style.setProperty("--studio-top", `${Math.round(top)}px`);
    }
    measure();
    const frame = window.requestAnimationFrame(measure);
    window.addEventListener("resize", measure);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", measure);
    };
  }, []);

  const layout = layouts.find((item) => item.slug === slug) ?? layouts[0];
  const kit = kits.find((item) => item.id === layout?.kitId) ?? kits[0];
  const colorChoices = useMemo(() => (layout && kit ? choicesFor(layout, kit) : []), [layout, kit]);
  const selected =
    colorChoices.find((choice) => choice.variantKey === variantKey) ??
    colorChoices.find((choice) => choice.id === "full") ??
    colorChoices.find((choice) => choice.id === "black") ??
    colorChoices[0];

  const light = selected ? isLightStageChoice(selected.id, selected.label) : false;
  const stage: StageBg = handStage ?? (light ? "black" : "white");

  const svgAvailable = selected ? colorHasSvg(selected) : false;
  const pdfAvailable = Boolean(selected?.pdfVariantKey) || selected?.mime?.includes("pdf") === true;
  const formatOptions: DownloadFormat[] = pdfAvailable ? [...DOWNLOAD_FORMATS, "pdf"] : [...DOWNLOAD_FORMATS];
  const aspect = layout && selected ? choiceAspect(layout, selected, kit?.masterSvgText ?? null) : null;
  const sizeChoice = useCoreDownloadSize({
    format,
    aspect,
    shared: sharedSizes,
    pdfAvailable,
    radioName: "brand-size",
    compact: true,
    source: layout ? choiceSource(layout, selected, kit?.masterSvgText ?? null) : null,
  });
  const traySizeLabel = sizeChoice.sizeWords;
  const canQueue =
    Boolean(selected) &&
    (format !== "svg" || svgAvailable) &&
    (format !== "pdf" || pdfAvailable) &&
    sizeChoice.valid;

  const masterSvgText = kit?.masterSvgText ?? null;
  const tintedPreview = useMemo(() => {
    if (!masterSvgText || selected?.kind !== "swatch" || !selected.hex || !selected.svg) return null;
    return tintSvg(masterSvgText, selected.hex);
  }, [masterSvgText, selected]);

  function selectLayout(nextSlug: string) {
    setSlug(nextSlug);
    setVariantKey("");
    setNote(null);
    const url = new URL(window.location.href);
    url.searchParams.set("layout", nextSlug);
    // null, never window.history.state: Next skips its own router update when handed its state back.
    window.history.replaceState(null, "", `${url.pathname}${url.search}`);
  }

  useEffect(() => {
    function onPop() {
      const next = new URLSearchParams(window.location.search).get("layout");
      if (next && layouts.some((item) => item.slug === next)) setSlug(next);
    }
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [layouts]);

  function pickColor(choice: StudioColorChoice) {
    setVariantKey(choice.variantKey);
    if (format === "svg" && !colorHasSvg(choice)) setFormat("png");
    if (format === "pdf" && !choice.pdfVariantKey && !choice.mime?.includes("pdf")) setFormat("png");
  }

  function queue(choice: StudioColorChoice, previewSvg: string | null) {
    if (!kit || !layout) return false;
    const svgOk = format !== "svg" || colorHasSvg(choice);
    const pdfOk = format !== "pdf" || Boolean(choice.pdfVariantKey) || choice.mime?.includes("pdf") === true;
    if (!svgOk || !pdfOk || !sizeChoice.sizeParam) return false;
    addItem({
      kitId: kit.id,
      kitName: `${title} · ${layout.layout}`,
      variantKey: trayVariantKey(choice, format),
      colorLabel: choice.label,
      sizeParam: sizeChoice.sizeParam,
      sizeLabel: traySizeLabel,
      format,
      thumbSrc: choice.media?.core ?? null,
      thumbMime: choice.mime,
      thumbFilename: choice.filename,
      thumbHex: choice.kind === "swatch" && choice.hex && !previewSvg ? choice.hex : null,
      thumbSvg: previewSvg,
    });
    return true;
  }

  function addToTray() {
    if (!selected || !canQueue) return;
    queue(selected, tintedPreview);
    setNote("Added to download.");
  }

  function addAllColors() {
    if (!kit) return;
    let added = 0;
    for (const choice of colorChoices) {
      const preview =
        kit.masterSvgText && choice.kind === "swatch" && choice.hex && choice.svg
          ? tintSvg(kit.masterSvgText, choice.hex)
          : null;
      if (queue(choice, preview)) added += 1;
    }
    setNote(added > 0 ? `Added ${added} ${added === 1 ? "file" : "files"} to download.` : "That file type is not available for these colors.");
  }

  if (!layout || !kit) {
    return <p className="text-sm text-ink-muted">This brand has no files yet.</p>;
  }

  const actions = (
    // `relative`: the ⋯ menu opens above this whole row.
    <div className="relative flex flex-wrap items-center gap-2">
      <button type="button" disabled={!canQueue} onClick={addToTray} className="btn btn-primary">
        <Plus aria-hidden />
        Add to download
      </button>
      <MoreDownloadMenu disabled={colorChoices.length === 0} onAddAll={addAllColors} />
      <p className="min-w-0 text-sm font-medium text-ink" role="status" aria-live="polite">
        {note}
      </p>
    </div>
  );

  // One screen (Oct 27, 2026, batch b, item 4): from lg up the preview (left) and the choices
  // (right) share the height left under the page header, so the preview, every choice, and Add to
  // download show together without scrolling the page. The choices scroll inside their card only
  // when they need more room (Custom size); the buttons stay pinned at its foot. Below lg they stack
  // and the buttons stick to the bottom of the screen.
  return (
    <div className="space-y-4">
      <div ref={studioRef} className="brand-studio">
        <section aria-label="Preview" className="brand-studio-preview card flex flex-col overflow-hidden">
          <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
            <BackgroundControl stage={stage} onChange={setHandStage} />
          </div>
          <div className={`brand-studio-stage relative ${STAGE_CLASS[stage]}`}>
            <div className="absolute inset-6 flex items-center justify-center">
              <StageArt
                choice={selected}
                tintedPreview={tintedPreview}
                stage={stage}
                kitId={kit.id}
                variant="detail"
                className="h-full w-full"
              />
            </div>
          </div>
        </section>

        <section aria-label="Choices" className="brand-studio-options card flex flex-col">
          <div className="brand-studio-options-body space-y-3 p-4">
            <div>
              <div className="mb-1 flex min-h-7 items-center justify-between gap-2">
                <p className="eyebrow" id="brand-layout-label">
                  Layout
                </p>
                {canEdit ? (
                  <button
                    type="button"
                    className="btn btn-ghost btn-icon btn-sm relative z-[1]"
                    aria-label="Kit settings"
                    aria-expanded={settingsOpen}
                    onClick={() => setSettingsOpen((open) => !open)}
                  >
                    <MoreHorizontal aria-hidden />
                  </button>
                ) : null}
              </div>
              {/* A compact grid with a slight dock magnification on hover and keyboard focus
                  (LayoutDockGrid; Nov 8, 2026, item 11). */}
              <LayoutDockGrid labelledBy="brand-layout-label" itemsKey={layouts.map((item) => item.slug).join("|")}>
                {layouts.map((item) => {
                  const active = item.slug === layout.slug;
                  const tile = item.thumb ? previewTileMatte(item.thumb.filename, item.thumb.label) : "white";
                  // Each thumbnail has its layout's real shape (batch 10-29b, item 16): the trimmed
                  // logo's box when measured, else the file's size, else a typical shape for the
                  // layout. It fits the tile's picture row, so wide and square layouts read apart.
                  const aspect = layoutThumbAspect({
                    measured: measured[item.slug],
                    width: item.thumb?.width,
                    height: item.thumb?.height,
                    layout: item.layout,
                  });
                  const thumbBox = { width: `min(100%, ${layoutThumbWidth(aspect)}px)`, aspectRatio: String(aspect) };
                  return (
                    <button
                      key={item.slug}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      tabIndex={radioTabIndex(active)}
                      data-dock-tile
                      onClick={() => selectLayout(item.slug)}
                      className={`brand-layout-tile flex min-w-0 flex-col items-stretch gap-1 rounded-lg border bg-surface p-1 ${
                        active ? "border-primary ring-2 ring-primary" : "border-border hover:border-border-strong"
                      }`}
                    >
                      <span className="flex h-8 items-center justify-center">
                        {item.thumb ? (
                          <span
                            className={`block overflow-hidden rounded ${tile === "black" ? "bg-black" : "bg-white"}`}
                            style={thumbBox}
                          >
                            {mayHaveClearMargins(item.thumb.mime_type, item.thumb.filename) ? (
                              <TrimmedLogo
                                src={item.thumb.media.core}
                                alt=""
                                className="h-full w-full"
                                onAspect={(next) =>
                                  setMeasured((current) => (current[item.slug] === next ? current : { ...current, [item.slug]: next }))
                                }
                              />
                            ) : (
                              <AssetImage src={item.thumb.media.core} alt="" filename={item.thumb.filename} objectFit="contain" matte={tile} className="h-full w-full" />
                            )}
                          </span>
                        ) : (
                          <span className="flex h-full w-full items-center justify-center rounded bg-white text-xs text-ink-muted">
                            No preview
                          </span>
                        )}
                      </span>
                      <span className="brand-layout-name font-medium text-ink">{item.layout}</span>
                    </button>
                  );
                })}
              </LayoutDockGrid>
            </div>

            <fieldset>
              <legend className="eyebrow mb-1.5">{layout.layout === "Digital" ? "File" : "Color"}</legend>
              {layout.layout === "Digital" ? (
                <div role="radiogroup" aria-label="Digital file" className="flex flex-wrap gap-2" onKeyDown={onRadioGroupKeyDown}>
                  {colorChoices.map((choice) => {
                    const active = selected?.variantKey === choice.variantKey;
                    const file = variantOf(layout, choice);
                    const noteForFile =
                      choice.mime && choice.filename
                        ? deliveryForFile(choice.mime, choice.filename, file?.has_alpha)
                        : null;
                    return (
                      <button
                        key={choice.variantKey}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        tabIndex={radioTabIndex(active)}
                        onClick={() => pickColor(choice)}
                        className={`rounded-full border px-3 py-1 text-sm ${
                          active ? "border-primary bg-primary-tint" : "border-border-strong bg-canvas"
                        }`}
                      >
                        <span className="inline-flex items-center gap-2">
                          {choice.label}
                          {noteForFile ? <DeliveryBadge note={noteForFile} /> : null}
                        </span>
                      </button>
                    );
                  })}
                </div>
              ) : (
                <div role="radiogroup" aria-label="Color" className="flex flex-wrap items-center gap-2" onKeyDown={onRadioGroupKeyDown}>
                  {colorChoices.some((choice) => choice.id === "full") ? (
                    <button
                      type="button"
                      role="radio"
                      aria-checked={selected?.id === "full"}
                      tabIndex={radioTabIndex(selected?.id === "full")}
                      aria-label="Full color"
                      onClick={() => {
                        const full = colorChoices.find((choice) => choice.id === "full");
                        if (full) pickColor(full);
                      }}
                      className={`flex h-9 items-center gap-2 rounded-full border py-0.5 pl-0.5 pr-2.5 ${
                        selected?.id === "full"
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
                  {BRAND_SWATCHES.map((swatch) => {
                    const choice = colorChoices.find((item) => item.id === swatch.id);
                    const active = selected?.id === swatch.id;
                    const white = swatch.hex.toLowerCase() === "#ffffff";
                    return (
                      <button
                        key={swatch.id}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        tabIndex={radioTabIndex(active)}
                        aria-label={studioColorLabel(swatch.id)}
                        title={choice ? studioColorLabel(swatch.id) : `${studioColorLabel(swatch.id)} unavailable`}
                        disabled={!choice}
                        onClick={() => choice && pickColor(choice)}
                        className={`h-9 w-9 rounded-full disabled:cursor-not-allowed disabled:opacity-30 ${
                          white ? "border border-border-strong" : "border border-transparent"
                        } ${active ? "ring-2 ring-primary ring-offset-2 ring-offset-surface" : ""}`}
                        style={{ backgroundColor: swatch.hex }}
                      />
                    );
                  })}
                </div>
              )}
            </fieldset>

            {sizeChoice.controls}

            {/* One row (item 15): a compact dropdown, like Preview background, with the note beside it. */}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
              <label htmlFor="brand-format" className="eyebrow">
                File type
              </label>
              <select
                id="brand-format"
                value={format}
                onChange={(event) => {
                  const next = formatOptions.find((item) => item === event.target.value);
                  if (next) setFormat(next);
                }}
                className="field h-8 min-h-8 w-auto py-0"
              >
                {formatOptions.map((item) => (
                  // SVG stays listed, disabled, when this color has no SVG file (as the pills did).
                  <option key={item} value={item} disabled={item === "svg" && !svgAvailable}>
                    {formatLabel(item)}
                  </option>
                ))}
              </select>
              <DeliveryBadge note={deliveryForFormat(format)} />
            </div>
          </div>
          <div className="brand-studio-actions border-t border-border bg-surface px-4 py-3">{actions}</div>
        </section>
      </div>

      {settingsOpen && canEdit ? (
        <div className="card p-4">
          <h2 className="mb-3 text-sm font-semibold text-ink">Kit settings · {layout.layout}</h2>
          <CoreKitClient
            key={kit.id}
            kit={kit}
            masterSvgText={kit.masterSvgText}
            canEdit
            settingsOnly
            focusAssetIds={layout.variants.map((variant) => variant.id)}
          />
        </div>
      ) : null}

    </div>
  );
}

function StageArt({
  choice,
  tintedPreview,
  stage,
  kitId,
  variant,
  className,
}: {
  choice: StudioColorChoice | undefined;
  tintedPreview: string | null;
  stage: StageBg;
  kitId: string;
  variant: MediaVariant;
  className: string;
}) {
  const matte = stage === "checker" ? "checker" : stage;
  if (choice?.kind === "swatch" && tintedPreview) {
    return (
      <div
        className={`w-full [&_svg]:mx-auto [&_svg]:h-auto [&_svg]:max-h-full [&_svg]:w-auto [&_svg]:max-w-full ${className}`}
        dangerouslySetInnerHTML={{ __html: tintedPreview }}
      />
    );
  }
  if (choice?.kind === "uploaded" && choice.media && mayHaveClearMargins(choice.mime, choice.filename)) {
    // PNG logos: only the logo's own box is drawn, so it fills the stage (display only).
    return (
      <span className={`flex items-center justify-center ${className}`}>
        <TrimmedLogo src={choice.media[variant]} alt={choice.label} className="h-full w-full" />
      </span>
    );
  }
  if (choice?.kind === "uploaded" && choice.media) {
    return (
      <AssetImage
        src={choice.media[variant]}
        alt={choice.label}
        objectFit="contain"
        matte={matte}
        className={className}
      />
    );
  }
  if (choice?.kind === "swatch" && choice.hex && choice.media) {
    return (
      <span className={`flex items-center justify-center ${STAGE_CLASS[stage]} ${className}`}>
        <RecolorPreview
          src={choice.media[variant]}
          hex={choice.hex}
          alt={choice.label}
          className="h-full w-full"
          canvasClassName="block h-full w-full object-contain"
        />
      </span>
    );
  }
  if (choice?.kind === "swatch") {
    return (
      // eslint-disable-next-line @next/next/no-img-element -- generated tint preview
      <img
        src={`/api/core/${kitId}/download?variant=${encodeURIComponent(choice.variantKey)}&size=web_large&format=png&preview=1`}
        alt={choice.label}
        className="max-h-full max-w-full object-contain"
      />
    );
  }
  return <p className="text-sm text-ink-muted">Pick a color to preview.</p>;
}
