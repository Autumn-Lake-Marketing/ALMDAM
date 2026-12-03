"use client";

import { useUploadManager, type UploadBatch } from "@/app/components/UploadManager";
import { UploadRail, useRailEntries, type PanelRow, type RailPanel } from "@/app/components/UploadStatusPanel";

function batchPanel(
  batch: UploadBatch,
  retryJob: (batchId: string, jobId: string) => void,
  removeBatch: (id: string) => void,
  decideDuplicate: ReturnType<typeof useUploadManager>["decideDuplicate"],
): RailPanel {
  const rows: PanelRow[] = batch.jobs.map((job) => ({
    id: job.id,
    name: job.file.name,
    file: job.file,
    loaded: job.progress.loaded,
    size: job.file.size,
    state: job.status === "queued" ? "waiting" : job.status,
    note: job.progress.note,
    error: job.error,
    onRetry: job.status === "failed" ? () => retryJob(batch.id, job.id) : undefined,
    duplicate: job.duplicate
      ? {
          filename: job.duplicate.filename,
          status: job.duplicate.status,
          sameFile: job.duplicate.kind === "hash",
          onChoose: (choice) => decideDuplicate(job.id, choice),
        }
      : undefined,
  }));
  const phase = batch.status === "done" ? "done" : batch.status === "failed" ? "failed" : "uploading";
  return { id: batch.id, rows, phase, onDismiss: () => removeBatch(batch.id), link: batch.followUp };
}

/** Background uploads and any in-page upload that registers itself, as one column on the right. */
export function UploadProgressBar() {
  const { batches, removeBatch, retryJob, decideDuplicate } = useUploadManager();
  const inline = useRailEntries();
  const fromBatches = batches.slice(-3).map((batch) => batchPanel(batch, retryJob, removeBatch, decideDuplicate));
  const panels = [...fromBatches, ...inline.filter((entry) => !fromBatches.some((batch) => batch.id === entry.id))];
  return <UploadRail panels={panels} />;
}

/**
 * Page on the left, upload sidebar on the right. The sidebar is a real column, not a fixed layer,
 * so the page shrinks to make room and nothing sits under it. With no uploads it takes no space.
 */
export function UploadShell({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-dvh items-stretch">
      <div className="min-w-0 flex-1">{children}</div>
      <UploadProgressBar />
    </div>
  );
}
