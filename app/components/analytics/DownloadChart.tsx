"use client";

import { downloadCountLabel, formatSeriesDay, seriesLabelStep } from "@/lib/analytics-rules";

export function DownloadChart({ points }: { points: { label: string; count: number }[] }) {
  if (points.length === 0) {
    return <p className="text-sm text-ink-muted">No downloads yet in this period.</p>;
  }
  const max = Math.max(1, ...points.map((point) => point.count));
  const mid = Math.round(max / 2);
  const ticks = mid > 0 && mid < max ? [max, mid, 0] : [max, 0];
  const step = seriesLabelStep(points.length);
  const plotWidth = Math.max(points.length * 28, 160);
  const total = points.reduce((sum, point) => sum + point.count, 0);

  return (
    <figure>
      <p className="sr-only">{downloadCountLabel(total)} in this period.</p>
      <div className="flex gap-2">
        <div className="relative h-36 w-8 shrink-0 text-right text-xs tabular-nums text-ink-muted" aria-hidden>
          {ticks.map((tick) => (
            <span key={tick} className="absolute right-0 -translate-y-1/2" style={{ top: `${(1 - (tick / max) * 0.85) * 100}%` }}>
              {tick}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1 overflow-x-auto">
          <div className="relative h-36" style={{ width: plotWidth }}>
            {ticks.map((tick) => {
              const top = `${(1 - (tick / max) * 0.85) * 100}%`;
              return (
                <span
                  key={`grid-${tick}`}
                  aria-hidden
                  className="absolute inset-x-0 border-t border-border"
                  style={{ top }}
                />
              );
            })}
            <div className="absolute inset-0 flex items-end">
              {points.map((point, index) => {
                const height = point.count === 0 ? 0 : Math.max(4, (point.count / max) * 85);
                const day = formatSeriesDay(point.label);
                const tip = `${day}: ${downloadCountLabel(point.count)}`;
                return (
                  <button
                    key={`${point.label}-${index}`}
                    type="button"
                    className="group relative flex h-full w-7 shrink-0 items-end justify-center focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                    aria-label={tip}
                    title={tip}
                  >
                    {point.count > 0 ? (
                      <span className="absolute text-[10px] font-medium tabular-nums text-ink" style={{ bottom: `calc(${height}% + 2px)` }}>
                        {point.count}
                      </span>
                    ) : null}
                    <span className="w-3 rounded-sm bg-ink" style={{ height: `${height}%` }} />
                    <span
                      role="tooltip"
                      className="pointer-events-none absolute bottom-full z-10 mb-1 hidden whitespace-nowrap rounded-md border border-border bg-surface px-2 py-1 text-xs text-ink shadow-pop group-hover:block group-focus-within:block"
                    >
                      {tip}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
          <div className="mt-1 flex text-[10px] text-ink-muted" style={{ width: plotWidth }} aria-hidden>
            {points.map((point, index) => (
              <span key={`label-${point.label}-${index}`} className="w-7 shrink-0 text-center">
                {index % step === 0 ? formatSeriesDay(point.label) : ""}
              </span>
            ))}
          </div>
        </div>
      </div>
      <figcaption className="sr-only">
        {points.map((point) => `${formatSeriesDay(point.label)} ${downloadCountLabel(point.count)}`).join(", ")}
      </figcaption>
    </figure>
  );
}
