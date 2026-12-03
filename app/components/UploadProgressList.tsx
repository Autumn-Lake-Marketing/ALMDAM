"use client";

import { useId, useState } from "react";
import type { FileProgress } from "@/app/components/r2Upload";
import { InlineUploadProgress, useRailPanel, type PanelRow, type RailPanel } from "@/app/components/UploadStatusPanel";

export type ProgressRow = { name: string; progress: FileProgress };

function toPanel(rows: ProgressRow[]): { rows: PanelRow[]; phase: RailPanel["phase"] } {
  const panelRows: PanelRow[] = rows.map((row, index) => ({
    id: `${row.name}-${index}`,
    name: row.name,
    loaded: row.progress.loaded,
    size: row.progress.total,
    state:
      row.progress.phase === "done"
        ? "done"
        : row.progress.phase === "failed"
          ? "failed"
          : row.progress.phase === "waiting"
            ? "waiting"
            : "uploading",
    note: row.progress.note,
    error: row.progress.phase === "failed" ? row.progress.note : undefined,
  }));
  const active = panelRows.some((row) => row.state === "waiting" || row.state === "uploading");
  const phase = active ? "uploading" : panelRows.some((row) => row.state === "failed") ? "failed" : "done";
  return { rows: panelRows, phase };
}

/**
 * Per-file progress for a page that runs the upload itself.
 * `rail` (outside upload links) joins the shared right-edge sidebar.
 * `inline` stays in the dialog, which already covers the page.
 */
export function UploadProgressList({ rows, variant = "rail" }: { rows: ProgressRow[]; variant?: "rail" | "inline" }) {
  const [dismissed, setDismissed] = useState(false);
  const id = useId();
  const panel = toPanel(rows);
  const active = panel.phase === "uploading";
  if (active && dismissed) setDismissed(false);
  const hidden = rows.length === 0 || (dismissed && !active);

  useRailPanel(
    id,
    variant === "rail" && !hidden ? { rows: panel.rows, phase: panel.phase, onDismiss: () => setDismissed(true) } : null,
  );

  if (variant !== "inline" || hidden) return null;
  return <InlineUploadProgress rows={panel.rows} phase={panel.phase} onDismiss={() => setDismissed(true)} />;
}
