"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
  type RefObject,
} from "react";
import Link from "next/link";
import { ArrowRight, Check, ChevronsLeft, ChevronsRight, RotateCcw, X } from "lucide-react";
import type { DuplicateChoice } from "@/app/components/DuplicateDialog";
import { FileTile } from "@/app/components/UploadFileTile";
import { LevelContext, RailFill, useEasedPercentRef, useLevelAnimator, useRailLevel, useReducedMotion } from "@/app/components/UploadRailFill";
import { formatRemainingTime } from "@/lib/upload-time-estimate";
import { stripSlots } from "@/lib/upload-rail";
import {
  filePercent,
  fileStatusText,
  overallPercent,
  sentBytes,
  uploadHeadline,
  type ProgressSlice,
} from "@/lib/upload-progress-text";

export type PanelRow = ProgressSlice & {
  id: string;
  name: string;
  error?: string;
  onRetry?: () => void;
  /** The picked file, only for the small icon or thumbnail in the strip and the list. */
  file?: File;
  /** This file matches something already in the library; the person picks what happens. */
  duplicate?: {
    filename: string;
    status: string;
    sameFile: boolean;
    onChoose: (choice: DuplicateChoice) => void;
  };
};

export const VISIBLE_ROWS = 5;
const MIN_SPEED_MS = 3000;
const MIN_SPEED_BYTES = 256 * 1024;

export type RailPanel = {
  id: string;
  rows: PanelRow[];
  phase: "uploading" | "done" | "failed";
  onDismiss?: () => void;
  /** Shown once at least one file is in (staff uploads: "Go to Review" for people with the queue). */
  link?: { href: string; label: string };
};

type RailStore = {
  publish: (id: string, entry: Omit<RailPanel, "id"> | null) => void;
  subscribe: (listener: () => void) => () => void;
  getEntries: () => RailPanel[];
};

const RailContext = createContext<RailStore | null>(null);

function signature(entry: Omit<RailPanel, "id"> | null): string {
  if (!entry) return "";
  return JSON.stringify([
    entry.phase,
    entry.rows.map((row) => [
      row.id,
      row.name,
      row.loaded,
      row.size,
      row.state,
      row.note ?? "",
      row.error ?? "",
      Boolean(row.onRetry),
      row.duplicate ? `${row.duplicate.filename}|${row.duplicate.status}|${row.duplicate.sameFile}` : "",
    ]),
  ]);
}

function createRailStore(): RailStore {
  const entries = new Map<string, RailPanel>();
  const listeners = new Set<() => void>();
  return {
    publish(id, entry) {
      if (entry) entries.set(id, { id, ...entry });
      else entries.delete(id);
      listeners.forEach((listener) => listener());
    },
    subscribe(listener) {
      listeners.add(listener);
      listener();
      return () => listeners.delete(listener);
    },
    getEntries() {
      return [...entries.values()];
    },
  };
}

/** One sidebar for the whole app. Progress ticks update the rail only, not the rest of the page. */
export function UploadRailProvider({ children }: { children: React.ReactNode }) {
  const [store] = useState(createRailStore);
  return <RailContext.Provider value={store}>{children}</RailContext.Provider>;
}

export function useRailEntries(): RailPanel[] {
  const store = useContext(RailContext);
  const [entries, setEntries] = useState<RailPanel[]>([]);
  useEffect(() => {
    if (!store) return;
    return store.subscribe(() => setEntries(store.getEntries()));
  }, [store]);
  return entries;
}

/** Register an in-page upload (outside upload links, hashing before a batch starts) on the shared sidebar. */
export function useRailPanel(id: string, entry: Omit<RailPanel, "id"> | null) {
  const store = useContext(RailContext);
  const latest = useRef(entry);
  const sig = signature(entry);
  useEffect(() => {
    latest.current = entry;
  });
  useEffect(() => {
    if (!store) return;
    store.publish(id, latest.current);
  }, [store, id, sig]);
  useEffect(() => {
    if (!store) return;
    return () => store.publish(id, null);
  }, [store, id]);
}

function subscribeNarrow(onChange: () => void) {
  const query = window.matchMedia("(max-width: 767px)");
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

/** Below the md breakpoint the open list is an overlay instead of a wider column. */
function useNarrowScreen(): boolean {
  return useSyncExternalStore(
    subscribeNarrow,
    () => window.matchMedia("(max-width: 767px)").matches,
    () => false,
  );
}

function becameTerminal(previous: string, next: string): boolean {
  const read = (value: string) =>
    new Map(
      value
        .split("|")
        .filter(Boolean)
        .map((part) => {
          const splitAt = part.lastIndexOf(":");
          return [part.slice(0, splitAt), part.slice(splitAt + 1)] as const;
        }),
    );
  const prevMap = read(previous);
  for (const [id, phase] of read(next)) {
    if (phase !== "uploading" && prevMap.get(id) === "uploading") return true;
  }
  return false;
}

function useAutoDismiss(phase: RailPanel["phase"], onDismiss?: () => void) {
  const dismissRef = useRef(onDismiss);
  useEffect(() => {
    dismissRef.current = onDismiss;
  });
  useEffect(() => {
    if (phase !== "done") return;
    const timer = setTimeout(() => dismissRef.current?.(), 8000);
    return () => clearTimeout(timer);
  }, [phase]);
}

/** Thin bar for one file (and the overall bar in a dialog). Moves with a transform, not width. */
function Meter({ percent, state, label }: { percent: number; state: "active" | "failed"; label: string }) {
  const value = state === "active" ? percent : 100;
  return (
    <span
      className="upl-meter block"
      data-state={state}
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={value}
      aria-label={label}
    >
      <span style={{ transform: `scaleX(${value / 100})` }} />
    </span>
  );
}

/** The big number (or done / failed mark) at the top of a group. Eased with the fill when there is one. */
function GroupReadout({ phase, percent, eased }: { phase: RailPanel["phase"]; percent: number; eased: boolean }) {
  const animator = useLevelAnimator();
  const easedRef = useEasedPercentRef();
  if (phase === "done") {
    return (
      <span className="flex h-9 w-9 items-center justify-center rounded-full bg-[#16a34a] text-white shadow-[0_0_0_4px_rgb(22_163_74/0.14)]">
        <Check className="h-5 w-5" strokeWidth={3} aria-hidden />
      </span>
    );
  }
  if (phase === "failed") {
    return (
      <span className="flex h-9 w-9 items-center justify-center rounded-full bg-danger-solid text-base font-bold text-white shadow-[0_0_0_4px_rgb(185_28_28/0.12)]">
        !
      </span>
    );
  }
  return (
    <span
      className="flex items-baseline gap-0.5 leading-none text-ink"
      role="progressbar"
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      aria-label={`Overall upload ${percent}%`}
    >
      {eased && animator ? (
        <span ref={easedRef} className="text-[2rem] font-semibold tracking-[-0.03em] tabular-nums" />
      ) : (
        <span className="text-[2rem] font-semibold tracking-[-0.03em] tabular-nums">{percent}</span>
      )}
      <span className="text-base font-semibold text-ink-muted">%</span>
    </span>
  );
}

function UploadGroup({
  panel,
  onHide,
  hideButtonRef,
  variant,
  autoDismiss = true,
  eased = false,
}: {
  panel: RailPanel;
  onHide?: () => void;
  hideButtonRef?: RefObject<HTMLButtonElement | null>;
  /** `rail`: white cards over the fill. `inline`: a plain bordered list inside a dialog. */
  variant: "rail" | "inline";
  /** The rail runs its own timer so a finished upload clears even while collapsed. */
  autoDismiss?: boolean;
  /** The headline number follows the eased fill (only when this is the rail's only group). */
  eased?: boolean;
}) {
  const [showAll, setShowAll] = useState(false);
  const [firstBytesAt, setFirstBytesAt] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const headingId = useId();
  useAutoDismiss(panel.phase, autoDismiss ? panel.onDismiss : undefined);

  const total = panel.rows.reduce((sum, row) => sum + row.size, 0);
  const sent = panel.rows.reduce((sum, row) => sum + sentBytes(row), 0);
  const sentRef = useRef(0);
  useEffect(() => {
    sentRef.current = sent;
  });

  useEffect(() => {
    if (panel.phase !== "uploading") return;
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      if (sentRef.current > 0) setFirstBytesAt((first) => first ?? at);
    }, 500);
    return () => clearInterval(timer);
  }, [panel.phase]);

  const percent = overallPercent(panel.rows);
  const doneCount = panel.rows.filter((row) => row.state === "done").length;
  const failedCount = panel.rows.filter((row) => row.state === "failed").length;
  const elapsed = firstBytesAt !== null && now > firstBytesAt ? now - firstBytesAt : 0;
  const reliable = sent >= MIN_SPEED_BYTES && elapsed >= MIN_SPEED_MS;
  const timeLeft = reliable ? formatRemainingTime((total - sent) / (sent / elapsed)) : "Working out time left…";
  const headline = uploadHeadline(panel.phase, doneCount, panel.rows.length, failedCount);
  const shown = showAll ? panel.rows : panel.rows.slice(0, VISIBLE_ROWS);
  const canRetry = panel.rows.some((row) => row.state === "failed" && row.onRetry);
  const subline =
    panel.phase === "uploading"
      ? timeLeft
      : panel.phase === "done"
        ? panel.onDismiss
          ? "This closes by itself in a few seconds."
          : ""
        : canRetry
          ? "Select Retry on a file to try again."
          : "";

  const controls = (
    <div className="flex shrink-0 items-center gap-0.5">
      {panel.phase !== "uploading" && panel.onDismiss ? (
        <button
          type="button"
          onClick={panel.onDismiss}
          className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-ink-muted hover:bg-subtle hover:text-ink"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
          Close
        </button>
      ) : null}
      {onHide ? (
        <button
          ref={hideButtonRef}
          type="button"
          onClick={onHide}
          aria-label="Collapse upload details"
          className="inline-flex h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-ink-muted hover:bg-subtle hover:text-ink"
        >
          Collapse
          <ChevronsRight className="h-3.5 w-3.5" aria-hidden />
        </button>
      ) : null}
    </div>
  );

  // Approvers go on to Review from here (or the bell); the page they uploaded from stays where it was.
  const followUp =
    panel.link && panel.phase !== "uploading" && doneCount > 0 ? (
      <Link href={panel.link.href} className="mt-2 inline-flex items-center gap-1 text-sm font-semibold text-primary-strong hover:underline">
        {panel.link.label}
        <ArrowRight className="h-3.5 w-3.5" aria-hidden />
      </Link>
    ) : null;

  const showMore =
    panel.rows.length > VISIBLE_ROWS ? (
      <button
        type="button"
        onClick={() => setShowAll((value) => !value)}
        className={
          variant === "rail"
            ? "upl-card w-full px-4 py-2.5 text-left text-sm font-medium text-primary-strong hover:underline"
            : "text-sm font-medium text-primary-strong hover:underline"
        }
      >
        {showAll ? "Show fewer" : `Show all ${panel.rows.length} files`}
      </button>
    ) : null;

  if (variant === "rail") {
    return (
      <section className="flex flex-col gap-2" aria-labelledby={headingId}>
        <div className="upl-card px-4 pb-3.5 pt-3">
          <div className="flex min-h-9 items-center justify-between gap-2">
            <GroupReadout phase={panel.phase} percent={percent} eased={eased} />
            {controls}
          </div>
          <h2 id={headingId} className="mt-2 text-sm font-semibold leading-5 text-ink">
            {headline}
          </h2>
          {subline ? <p className="mt-0.5 text-xs leading-4 text-ink-muted">{subline}</p> : null}
          {followUp}
        </div>
        <ul className="flex flex-col gap-2">
          {shown.map((row) => (
            <FileRow key={row.id} row={row} variant="rail" />
          ))}
        </ul>
        {showMore}
      </section>
    );
  }

  return (
    <section className="flex flex-col" aria-labelledby={headingId}>
      <div className="shrink-0 border-b border-border px-4 py-3">
        <div className="flex items-start justify-between gap-2">
          <h2 id={headingId} className="min-w-0 text-sm font-semibold text-ink">
            {headline}
          </h2>
          {controls}
        </div>
        {followUp}
        {panel.phase === "uploading" ? (
          <>
            <p className="mt-1 text-xs text-ink-muted">
              {timeLeft}
              <span className="mx-1.5 text-border-strong" aria-hidden>
                ·
              </span>
              <span className="font-semibold text-ink">{percent}%</span>
            </p>
            <div className="mt-2">
              <Meter percent={percent} state="active" label={`Overall upload ${percent}%`} />
            </div>
          </>
        ) : null}
      </div>
      <div className="max-h-80 overflow-y-auto">
        <ul>
          {shown.map((row) => (
            <FileRow key={row.id} row={row} variant="inline" />
          ))}
        </ul>
        {showMore ? <div className="sticky bottom-0 border-t border-border bg-surface px-4 py-2.5">{showMore}</div> : null}
      </div>
    </section>
  );
}

function FileRow({ row, variant }: { row: PanelRow; variant: "rail" | "inline" }) {
  const percent = filePercent(row);
  const failed = row.state === "failed";
  const asking = row.state === "duplicate" && row.duplicate;
  const status = fileStatusText(row);
  const sending = row.state === "uploading" && !row.note;
  return (
    <li className={variant === "rail" ? "upl-card p-3" : "border-b border-border px-4 py-3"}>
      <div className="flex items-start gap-3">
        <FileTile row={row} size={variant === "rail" ? 40 : 36} />
        <div className="min-w-0 flex-1">
          <div className="flex items-baseline gap-2">
            <p className="min-w-0 flex-1 truncate text-sm font-medium text-ink" title={row.name}>
              {row.name}
            </p>
            {sending ? <span className="shrink-0 text-xs font-semibold tabular-nums text-ink-muted">{percent}%</span> : null}
          </div>
          <p className={`mt-0.5 text-xs ${failed ? "text-danger" : row.state === "done" ? "text-success" : "text-ink-muted"}`}>
            {status}
          </p>
          {asking || row.state === "done" ? null : (
            <div className="mt-2">
              <Meter
                percent={percent}
                state={failed ? "failed" : "active"}
                label={`${row.name}, ${status}`}
              />
            </div>
          )}
        </div>
      </div>
      {asking ? (
        <div className="mt-3 rounded-lg bg-primary-tint px-3 py-2.5" role="group" aria-label={`${row.name} matches an existing file`}>
          <p className="break-words text-xs leading-5 text-ink">
            {asking.sameFile ? "Same file already in the library: " : "Same name as a file already in the library: "}
            <span className="font-medium">{asking.filename}</span> ({asking.status}).
          </p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            <button type="button" className="btn btn-primary btn-sm" onClick={() => asking.onChoose("continue")}>
              Upload anyway
            </button>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => asking.onChoose("version")}>
              Add as new version
            </button>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => asking.onChoose("skip")}>
              Skip this file
            </button>
          </div>
        </div>
      ) : null}
      {failed && row.error ? (
        <p className="mt-2 break-words text-xs text-danger" role="alert">
          {row.error}
        </p>
      ) : null}
      {failed && row.onRetry ? (
        <button type="button" onClick={row.onRetry} className="btn btn-secondary btn-sm mt-2">
          <RotateCcw className="h-4 w-4" aria-hidden />
          Retry
        </button>
      ) : null}
    </li>
  );
}

function railPercent(panels: RailPanel[]): number {
  const active = panels.filter((panel) => panel.phase === "uploading");
  const source = active.length > 0 ? active : panels.slice(-1);
  return overallPercent(source.flatMap((panel) => panel.rows));
}

function railPhase(panels: RailPanel[]): RailPanel["phase"] {
  if (panels.some((panel) => panel.phase === "uploading")) return "uploading";
  if (panels.some((panel) => panel.phase === "failed")) return "failed";
  return "done";
}

const TILE = 36;
const TILE_GAP = 8;

function CollapsedStrip({
  rows,
  phase,
  label,
  onOpen,
  stripRef,
  controls,
}: {
  rows: PanelRow[];
  phase: RailPanel["phase"];
  label: string;
  onOpen: () => void;
  stripRef: RefObject<HTMLButtonElement | null>;
  controls: string;
}) {
  const easedRef = useEasedPercentRef();
  const listRef = useRef<HTMLSpanElement>(null);
  const [listHeight, setListHeight] = useState(0);
  useEffect(() => {
    const node = listRef.current;
    if (!node) return;
    const observer = new ResizeObserver((entries) => setListHeight(entries[0]?.contentRect.height ?? 0));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const { shown, hidden } = stripSlots(rows.length, listHeight, TILE, TILE_GAP);

  return (
    <button
      ref={stripRef}
      type="button"
      onClick={onOpen}
      aria-expanded={false}
      aria-controls={controls}
      aria-label={label}
      title={label}
      className="upl-strip"
    >
      <ChevronsLeft className="upl-strip-hint h-4 w-4 shrink-0" aria-hidden />
      <span className="upl-readout mt-1.5 shrink-0" aria-hidden>
        {phase === "done" ? (
          <Check className="h-3.5 w-3.5 text-success" strokeWidth={3} />
        ) : phase === "failed" ? (
          <span className="text-danger">!</span>
        ) : (
          <>
            <span ref={easedRef} />%
          </>
        )}
      </span>
      <span
        ref={listRef}
        aria-hidden
        className="mt-3 flex min-h-0 w-full flex-1 flex-col items-center overflow-hidden pb-3 pt-1"
        style={{ gap: TILE_GAP }}
      >
        {rows.slice(0, shown).map((row) => (
          <FileTile key={row.id} row={row} size={TILE} meter />
        ))}
        {hidden > 0 ? (
          <span className="upl-more" style={{ width: TILE, height: TILE }}>
            +{hidden}
          </span>
        ) : null}
      </span>
    </button>
  );
}

function PanelTimer({ panel }: { panel: RailPanel }) {
  useAutoDismiss(panel.phase, panel.onDismiss);
  return null;
}

function railLabel(phase: RailPanel["phase"], count: number, percent: number): string {
  const noun = count === 1 ? "file" : "files";
  if (phase === "done") return `Upload finished, ${count} ${noun}. Open details`;
  if (phase === "failed") return `Upload had errors, ${count} ${noun}. Open details`;
  return `Uploading ${count} ${noun}, ${percent}%. Open details`;
}

type Motion = "none" | "enter" | "reveal" | "conceal";

const STRIP_WIDTH = { wide: "3.5rem", narrow: "3rem" } as const;
const PANEL_WIDTH = "22rem";

/**
 * The upload sidebar is its own column at the right edge of the page (see UploadShell), so the page,
 * header included, narrows to make room and nothing is covered. Collapsed it is a thin strip of file
 * tiles over a grey track that fills with orange from the bottom as bytes go up. Open it is the file
 * list on white cards, over the same fill at the same level. Under the md breakpoint the open list is
 * an overlay. The column slides in when uploads start and out when they are cleared.
 */
export function UploadRail({ panels }: { panels: RailPanel[] }) {
  const narrow = useNarrowScreen();
  const reduce = useReducedMotion();
  const stripRef = useRef<HTMLButtonElement>(null);
  const collapseRef = useRef<HTMLButtonElement>(null);
  const focusAfter = useRef<"panel" | "strip" | null>(null);
  const panelId = useId();

  // Keep the last panels on screen while the column slides out.
  const [held, setHeld] = useState<RailPanel[]>([]);
  if (panels.length > 0 && held !== panels) setHeld(panels);
  const leaving = panels.length === 0 && held.length > 0;
  const shownPanels = panels.length > 0 ? panels : held;
  const visible = shownPanels.length > 0;

  const [open, setOpen] = useState(false);
  const [motion, setMotion] = useState<Motion>("none");
  const [wasVisible, setWasVisible] = useState(false);
  if (wasVisible !== visible) {
    setWasVisible(visible);
    if (visible) setMotion("enter");
  }
  if (leaving && reduce) {
    setHeld([]);
    setOpen(false);
    setMotion("none");
  }

  const openRail = useCallback(() => {
    setOpen(true);
    setMotion("reveal");
  }, []);

  // Open by itself when something needs a person: a file finished (or failed), or a duplicate needs a choice.
  const phaseKey = panels.map((panel) => `${panel.id}:${panel.phase}`).join("|");
  const asking = panels.some((panel) => panel.rows.some((row) => row.state === "duplicate"));
  const [phaseSeen, setPhaseSeen] = useState(phaseKey);
  const [askingSeen, setAskingSeen] = useState(false);
  if (phaseSeen !== phaseKey) {
    setPhaseSeen(phaseKey);
    if (becameTerminal(phaseSeen, phaseKey) && (!open || motion === "conceal")) openRail();
  }
  if (askingSeen !== asking) {
    setAskingSeen(asking);
    if (asking && (!open || motion === "conceal")) openRail();
  }

  useEffect(() => {
    if (focusAfter.current === "panel") collapseRef.current?.focus();
    else if (focusAfter.current === "strip") stripRef.current?.focus();
    focusAfter.current = null;
  }, [open]);

  const expand = useCallback(() => {
    focusAfter.current = "panel";
    openRail();
  }, [openRail]);

  const finishCollapse = useCallback(() => {
    focusAfter.current = "strip";
    setOpen(false);
    setMotion("none");
  }, []);

  const collapse = useCallback(() => {
    if (reduce) finishCollapse();
    else setMotion("conceal");
  }, [reduce, finishCollapse]);

  const finishLeave = useCallback(() => {
    setHeld([]);
    setOpen(false);
    setMotion("none");
  }, []);

  // Fallbacks in case animationend never arrives (for example a hidden tab).
  useEffect(() => {
    if (motion !== "conceal") return;
    const timer = setTimeout(finishCollapse, 450);
    return () => clearTimeout(timer);
  }, [motion, finishCollapse]);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(finishLeave, 600);
    return () => clearTimeout(timer);
  }, [leaving, finishLeave]);

  // Fixed bars (bulk actions, shortcut help, toasts) stay clear of the column.
  const wide = open && !narrow;
  const reserved = !visible ? "0px" : wide ? PANEL_WIDTH : narrow ? STRIP_WIDTH.narrow : STRIP_WIDTH.wide;
  useEffect(() => {
    document.documentElement.style.setProperty("--upload-rail-w", reserved);
  }, [reserved]);
  useEffect(
    () => () => {
      document.documentElement.style.removeProperty("--upload-rail-w");
    },
    [],
  );

  const rows = shownPanels.flatMap((panel) => panel.rows);
  const percent = railPercent(shownPanels);
  const phase = railPhase(shownPanels);
  // A failed upload is finished too: the column fills (in red) so it never reads as almost done.
  const animator = useRailLevel(phase === "failed" ? 100 : percent, visible);

  if (!visible) return null;

  const overlay = open && narrow;
  const announce =
    phase === "uploading"
      ? ""
      : uploadHeadline(
          phase,
          rows.filter((row) => row.state === "done").length,
          rows.length,
          rows.filter((row) => row.state === "failed").length,
        );

  return (
    <LevelContext.Provider value={animator}>
      {panels.map((panel) => (
        <PanelTimer key={panel.id} panel={panel} />
      ))}
      {overlay ? (
        <>
          <div aria-hidden className="h-dvh shrink-0" style={{ width: STRIP_WIDTH.narrow }} />
          <button
            type="button"
            className="fixed inset-0 z-40 bg-scrim/40"
            aria-label="Collapse upload details"
            tabIndex={-1}
            onClick={collapse}
          />
        </>
      ) : null}
      <div
        className="upl-rail"
        data-size={wide ? "panel" : "strip"}
        data-overlay={overlay ? "" : undefined}
        data-motion={leaving ? "leave" : motion}
        inert={leaving}
        onAnimationEnd={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.animationName === "upl-conceal") finishCollapse();
          else if (event.animationName === "upl-leave") finishLeave();
        }}
      >
        <RailFill animator={animator} tone={phase === "failed" ? "failed" : "normal"} active={phase === "uploading"} />
        <p className="sr-only" role="status">
          {announce}
        </p>
        {open ? (
          <aside
            id={panelId}
            role={narrow ? "dialog" : "region"}
            aria-modal={narrow ? true : undefined}
            aria-label="Upload progress"
            className="upl-panel"
            onKeyDown={(event) => {
              if (event.key !== "Escape") return;
              event.stopPropagation();
              collapse();
            }}
          >
            <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3 [scrollbar-width:thin]">
              <div className="flex flex-col gap-4">
                {shownPanels.map((panel, index) => (
                  <UploadGroup
                    key={panel.id}
                    panel={panel}
                    variant="rail"
                    autoDismiss={false}
                    eased={shownPanels.length === 1}
                    hideButtonRef={index === 0 ? collapseRef : undefined}
                    onHide={index === 0 ? collapse : undefined}
                  />
                ))}
              </div>
            </div>
          </aside>
        ) : (
          <CollapsedStrip
            rows={rows}
            phase={phase}
            label={railLabel(phase, rows.length, percent)}
            onOpen={expand}
            stripRef={stripRef}
            controls={panelId}
          />
        )}
      </div>
    </LevelContext.Provider>
  );
}

/** In-flow file list for a dialog that already covers the page (a new version). */
export function InlineUploadProgress({
  rows,
  phase,
  onDismiss,
}: {
  rows: PanelRow[];
  phase: RailPanel["phase"];
  onDismiss?: () => void;
}) {
  if (rows.length === 0) return null;
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-surface">
      <UploadGroup panel={{ id: "inline", rows, phase, onDismiss }} variant="inline" />
    </div>
  );
}
