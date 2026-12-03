"use client";

import { useEffect, useRef, useState, type MouseEvent } from "react";
import { Lock } from "lucide-react";
import { ChoicePill } from "@/app/components/ui/ChoicePill";
import { Tooltip } from "@/app/components/ui/Tooltip";
import {
  exportSize,
  exportSizeWords,
  linkedCustomSize,
  type ExportAsk,
  type ExportSize,
  type PixelBox,
} from "@/lib/brand-studio-rules";
import {
  CORE_SMALLER_THAN_SIZE,
  CORE_PRINT_QUALITIES,
  CORE_SIZE_UNITS,
  encodeCustomSize,
  isVectorDownload,
  LONG_EDGE_CORE_SIZES,
  measureToPixels,
  parseMeasureAmount,
  type CoreDpi,
  type CoreSizeUnit,
  type DownloadFormat,
  type LogoSharedSize,
  type LongEdgeCoreSize,
} from "@/lib/core-download";

type SizeMode = "preset" | "shared" | "custom";
type PresetId = LongEdgeCoreSize | "original";

const PRESETS: readonly PresetId[] = [...LONG_EDGE_CORE_SIZES, "original"];
const LOCK_HINT = "Keeps the logo's proportions";

function presetLabel(id: PresetId): string {
  return id === "original" ? "Original" : `${id} px`;
}

/**
 * The lock between Width and Height (Nov 8, 2026, item 13): the two boxes stay in the logo's shape.
 * Hover or keyboard focus shows the tooltip; a tap (or Enter / Space) shows the same words in a small
 * bubble for a few seconds, since touch has no hover.
 */
function ProportionLock() {
  const [hint, setHint] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  function onClick(event: MouseEvent<HTMLButtonElement>) {
    const type = (event.nativeEvent as PointerEvent).pointerType;
    if (type === "mouse" || type === "pen") return;
    setHint(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setHint(false), 2500);
  }
  return (
    <span className="relative mb-1.5 inline-flex shrink-0">
      <Tooltip label={LOCK_HINT}>
        <button
          type="button"
          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-ink-muted hover:bg-subtle hover:text-ink"
          onClick={onClick}
          onBlur={() => setHint(false)}
        >
          <Lock className="h-3.5 w-3.5" aria-hidden />
        </button>
      </Tooltip>
      {hint ? (
        <span
          role="status"
          className="absolute bottom-full left-1/2 z-30 mb-1 -translate-x-1/2 whitespace-nowrap rounded-md bg-ink px-2 py-1 text-xs font-medium leading-4 text-surface shadow-pop"
        >
          {LOCK_HINT}
        </span>
      ) : null}
    </span>
  );
}

/** "Exports at 3840 × 2160 px" (item 12): shown under Size for every raster choice. */
function ExportLine({ size, note }: { size: ExportSize | null; note: string | null }) {
  return (
    <p className="mt-1.5 text-xs text-ink-muted" aria-live="polite">
      {size?.kind === "unknown" ? (
        <span className="font-semibold text-ink">{exportSizeWords(size)}</span>
      ) : size ? (
        <>
          Exports at <span className="font-semibold text-ink tabular-nums">{exportSizeWords(size)}</span>
        </>
      ) : (
        "Enter a width or a height."
      )}
      {note ? <span className="text-ink-faint"> · {note}</span> : null}
    </p>
  );
}

export function useCoreDownloadSize({
  format,
  aspect,
  shared,
  pdfAvailable,
  radioName,
  source = null,
  compact = false,
}: {
  format: DownloadFormat;
  aspect: number | null;
  shared: readonly LogoSharedSize[];
  pdfAvailable: boolean;
  radioName: string;
  /** The size a raster copy starts from (the file's stored size, or an SVG's nominal size). */
  source?: PixelBox | null;
  /** One row of pills plus a line about the pick (the Branding studio, which must fit one screen). */
  compact?: boolean;
}) {
  const [mode, setMode] = useState<SizeMode>("preset");
  const [presetId, setPresetId] = useState<PresetId>("original");
  const [sharedSlug, setSharedSlug] = useState<string | null>(shared[0]?.slug ?? null);
  const [axis, setAxis] = useState<"width" | "height">("width");
  const [amount, setAmount] = useState("");
  const [unit, setUnit] = useState<CoreSizeUnit>("px");
  const [dpi, setDpi] = useState<CoreDpi>(300);

  const vector = isVectorDownload(format);
  const amountNumber = parseMeasureAmount(amount);
  const customPx =
    amountNumber == null ? null : measureToPixels(amountNumber, unit, unit === "px" ? 72 : dpi);
  const sharedSize = shared.find((size) => size.slug === sharedSlug) ?? null;

  // What is asked for, in the route's terms (lib/core-download.ts), and what the file will measure.
  let ask: ExportAsk | null = null;
  let sizeParam: string | null = null;
  if (vector) {
    sizeParam = "original";
  } else if (mode === "preset") {
    ask = presetId === "original" ? { kind: "original" } : { kind: "long", edge: presetId };
    sizeParam = presetId === "original" ? "original" : `long:${presetId}`;
  } else if (mode === "shared" && sharedSize) {
    ask = { kind: "limit", maxWidth: sharedSize.maxWidth, maxHeight: sharedSize.maxHeight };
    sizeParam = `shared:${sharedSize.slug}`;
  } else if (mode === "custom" && customPx) {
    sizeParam = encodeCustomSize(axis, customPx, unit === "px" ? null : dpi);
    if (sizeParam) ask = { kind: "scale", side: axis, px: customPx };
  }
  const exported = ask ? exportSize(ask, { aspect, source }) : null;
  const words = exported ? exportSizeWords(exported) : null;

  let sizeWords = "Original";
  if (vector) sizeWords = "Any size";
  else if (mode === "preset") sizeWords = presetId === "original" ? (exported?.kind === "pixels" ? `Original · ${words}` : "Original") : (words ?? "");
  else if (mode === "shared" && sharedSize) sizeWords = words ? `${sharedSize.name} · ${words}` : sharedSize.name;
  else if (mode === "custom" && words) sizeWords = `Custom · ${words}`;

  // What the Width and Height boxes show (lib/brand-studio-rules.ts).
  const linked = linkedCustomSize(axis, amount, aspect, unit);

  const customError =
    mode === "custom" && amount.trim() && customPx == null ? "Enter a size between 1 and 8000 pixels." : null;

  // The muted part of the line: how the size is worked out, or why it is smaller than asked.
  const notEnlarged = exported?.kind === "pixels" && exported.notEnlarged;
  let lineNote: string | null = null;
  if (notEnlarged) lineNote = CORE_SMALLER_THAN_SIZE;
  else if (mode === "preset" && presetId !== "original") lineNote = "longest side, shape kept";
  else if (mode === "preset" && exported?.kind === "pixels") lineNote = "full size as designed";

  const customFields = (
    <>
      {/* Two boxes, Width and Height, like Canva (batch 10-29b, item 20), joined by a lock (item 13):
          the shape stays the logo's, the box typed in last is the one used, the other follows it. */}
      <div className="mt-2 flex flex-wrap items-end gap-x-1.5 gap-y-2">
        {(["width", "height"] as const).map((side) => (
          <div key={side} className="contents">
            {side === "height" ? <ProportionLock /> : null}
            <label className="block">
              <span className="field-label text-xs">{side === "width" ? "Width" : "Height"}</span>
              <input
                type="number"
                inputMode="decimal"
                min={unit === "px" ? 1 : 0.01}
                step={unit === "px" ? 1 : 0.01}
                value={linked[side]}
                placeholder={aspect ? undefined : "Auto"}
                onChange={(event) => {
                  setAxis(side);
                  setAmount(event.target.value);
                  setMode("custom");
                }}
                className={`field mt-1 w-20 ${mode === "custom" && axis !== side ? "text-ink-muted" : ""}`}
              />
            </label>
          </div>
        ))}
        <label className="block">
          <span className="field-label text-xs">Unit</span>
          <select
            value={unit}
            onChange={(event) => {
              const next = event.target.value;
              if (next === "px" || next === "in" || next === "cm" || next === "mm") {
                setUnit(next);
                setMode("custom");
              }
            }}
            className="field mt-1"
          >
            {CORE_SIZE_UNITS.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      {unit === "px" ? null : (
        <label className="mt-2 block max-w-xs text-sm">
          <span className="field-label">Quality</span>
          <select
            value={dpi}
            onChange={(event) => {
              const next = Number(event.target.value);
              if (next === 72 || next === 150 || next === 300) {
                setDpi(next);
                setMode("custom");
              }
            }}
            className="field mt-1 w-full"
          >
            {CORE_PRINT_QUALITIES.map((item) => (
              <option key={item.dpi} value={item.dpi}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      )}
    </>
  );

  const pdfNote =
    pdfAvailable && mode === "preset" && presetId === LONG_EDGE_CORE_SIZES[0] ? (
      <p className="mt-1 text-xs text-ink-muted">For print, a PDF stays sharp. Choose PDF under File type.</p>
    ) : null;

  const line = customError ? (
    <p className="mt-1.5 text-xs text-danger" aria-live="polite">
      {customError}
    </p>
  ) : (
    <ExportLine size={exported} note={lineNote} />
  );

  const compactControls = (
    <fieldset>
      <legend className="eyebrow mb-1.5">Size</legend>
      <div role="radiogroup" aria-label="Size" className="flex flex-wrap gap-1.5">
        {PRESETS.map((id) => (
          <ChoicePill
            key={id}
            name={radioName}
            checked={mode === "preset" && presetId === id}
            onChange={() => {
              setMode("preset");
              setPresetId(id);
            }}
          >
            {presetLabel(id)}
          </ChoicePill>
        ))}
        {shared.length > 0 ? (
          <ChoicePill name={radioName} checked={mode === "shared"} onChange={() => setMode("shared")}>
            More sizes
          </ChoicePill>
        ) : null}
        <ChoicePill name={radioName} checked={mode === "custom"} onChange={() => setMode("custom")}>
          Custom
        </ChoicePill>
      </div>
      {mode === "shared" ? (
        <div className="mt-2">
          <label className="block">
            <span className="sr-only">More sizes</span>
            <select
              value={sharedSlug ?? ""}
              onChange={(event) => setSharedSlug(event.target.value || null)}
              className="field w-full"
            >
              {shared.map((item) => (
                <option key={item.slug} value={item.slug}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          {sharedSize?.use ? <p className="mt-1.5 text-xs text-ink-muted">{sharedSize.use}</p> : null}
        </div>
      ) : null}
      {mode === "custom" ? <div>{customFields}</div> : null}
      {line}
      {pdfNote}
    </fieldset>
  );

  return {
    sizeParam,
    sizeWords,
    valid: sizeParam != null,
    vector,
    controls: vector ? (
      compact ? (
        <fieldset>
          <legend className="eyebrow mb-1.5">Size</legend>
          <p className="text-sm text-ink-muted">Scales to any size without losing quality.</p>
        </fieldset>
      ) : (
        <p className="text-sm text-ink-muted">Scales to any size without losing quality.</p>
      )
    ) : compact ? (
      compactControls
    ) : (
      <fieldset>
        <legend className="eyebrow mb-2">Size</legend>
        <div role="radiogroup" aria-label="Size" className="space-y-3">
          <div className="grid gap-2 sm:grid-cols-2">
            {PRESETS.map((id) => {
              const active = mode === "preset" && presetId === id;
              const result = exportSize(id === "original" ? { kind: "original" } : { kind: "long", edge: id }, { aspect, source });
              return (
                <label
                  key={id}
                  className={`flex cursor-pointer gap-2 rounded-lg border p-3 ${
                    active ? "border-primary bg-primary-tint" : "border-border bg-canvas hover:border-border-strong"
                  }`}
                >
                  <input
                    type="radio"
                    name={radioName}
                    className="mt-1"
                    checked={active}
                    onChange={() => {
                      setMode("preset");
                      setPresetId(id);
                    }}
                  />
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold text-ink">{presetLabel(id)}</span>
                    <span className="block text-xs text-ink-muted">
                      {id === "original" ? "Full size as designed" : "Longest side, shape kept"}
                    </span>
                    <span className="mt-1 block text-xs text-ink-faint tabular-nums">{exportSizeWords(result)}</span>
                  </span>
                </label>
              );
            })}
          </div>

          <details className="mt-3">
            <summary className="cursor-pointer text-sm font-medium text-ink">More sizes</summary>
            {shared.length === 0 ? (
              <p className="mt-2 text-sm text-ink-muted">No other logo sizes are set up.</p>
            ) : (
              <div className="mt-2 grid gap-2">
                {shared.map((item) => {
                  const active = mode === "shared" && sharedSlug === item.slug;
                  const result = exportSize({ kind: "limit", maxWidth: item.maxWidth, maxHeight: item.maxHeight }, { aspect, source });
                  return (
                    <label
                      key={item.slug}
                      className={`flex cursor-pointer gap-2 rounded-lg border p-3 ${
                        active ? "border-primary bg-primary-tint" : "border-border bg-canvas hover:border-border-strong"
                      }`}
                    >
                      <input
                        type="radio"
                        name={radioName}
                        className="mt-1"
                        checked={active}
                        onChange={() => {
                          setMode("shared");
                          setSharedSlug(item.slug);
                        }}
                      />
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold text-ink">{item.name}</span>
                        {item.use ? <span className="block text-xs text-ink-muted">{item.use}</span> : null}
                        <span className="mt-1 block text-xs text-ink-faint tabular-nums">{exportSizeWords(result)}</span>
                      </span>
                    </label>
                  );
                })}
              </div>
            )}
          </details>

          <div className={`mt-3 rounded-lg border p-3 ${mode === "custom" ? "border-primary bg-primary-tint" : "border-border"}`}>
            <label className="flex cursor-pointer items-center gap-2">
              <input type="radio" name={radioName} checked={mode === "custom"} onChange={() => setMode("custom")} />
              <span className="text-sm font-semibold text-ink">Custom size</span>
            </label>
            {customFields}
          </div>
          {line}
          {pdfNote}
        </div>
      </fieldset>
    ),
  };
}
