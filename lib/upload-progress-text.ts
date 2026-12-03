import { formatBytesShort } from "@/lib/originals-config";

export type ProgressSlice = {
  loaded: number;
  size: number;
  state: "waiting" | "checking" | "duplicate" | "uploading" | "done" | "failed";
  note?: string;
};

/** Bytes that count toward upload progress. Checking a file is not sending it. */
export function sentBytes(row: ProgressSlice): number {
  if (row.state === "done") return row.size;
  if (row.state === "uploading" || row.state === "failed") return Math.min(Math.max(row.loaded, 0), row.size);
  return 0;
}

/** Bytes sent / total bytes. Capped at 99 until every file is done, so a stuck file never reads as finished. */
export function overallPercent(rows: ProgressSlice[]): number {
  const total = rows.reduce((sum, row) => sum + row.size, 0);
  if (total <= 0) return 0;
  const sent = rows.reduce((sum, row) => sum + sentBytes(row), 0);
  const allDone = rows.length > 0 && rows.every((row) => row.state === "done");
  const pct = Math.floor((sent / total) * 100);
  return allDone ? 100 : Math.min(99, Math.max(0, pct));
}

export function filePercent(row: ProgressSlice): number {
  if (row.state === "done") return 100;
  if (!(row.size > 0)) return 0;
  return Math.max(0, Math.min(99, Math.floor((row.loaded / row.size) * 100)));
}

/** Plain-language status for one file. A note such as "Making a preview…" replaces the byte line. */
export function fileStatusText(row: ProgressSlice): string {
  if (row.state === "done") return "Done";
  if (row.state === "failed") return "Failed";
  if (row.state === "waiting") return "Waiting";
  if (row.state === "duplicate") return "Waiting for your choice";
  if (row.state === "checking") return row.note ?? "Checking the file…";
  if (row.note) return row.note;
  const loaded = Math.min(Math.max(row.loaded, 0), Math.max(row.size, 0));
  return `Uploading ${formatBytesShort(loaded)} of ${formatBytesShort(row.size)}`;
}

export function uploadHeadline(
  phase: "uploading" | "done" | "failed",
  doneCount: number,
  total: number,
  failedCount: number,
): string {
  if (phase === "done") {
    const noun = doneCount === 1 ? "file" : "files";
    return `Upload finished — ${doneCount} ${noun} sent to Review`;
  }
  if (phase === "failed") {
    const noun = failedCount === 1 ? "file" : "files";
    return `Upload failed — ${failedCount} ${noun} had errors`;
  }
  const noun = total === 1 ? "file" : "files";
  return `Uploading ${doneCount}/${total} ${noun}`;
}
